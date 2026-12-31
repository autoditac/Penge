"""Parse and validate sanitized Growney JSON bundles (``penge.growney-bundle.v1``).

See ADR-0079 for the security boundary, daily historical valuation handover,
and compatibility with existing Sutor Bank Depotauszug PDF imports.
"""

from __future__ import annotations

import json
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Annotated, Final, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from penge.ingest.growney.models import (
    ParsedDepotauszug,
    ParsedHistoricalValuation,
    ParsedHolding,
    ParsedTransaction,
)

GROWNEY_BUNDLE_SCHEMA: Final[Literal["penge.growney-bundle.v1"]] = "penge.growney-bundle.v1"

# Keys that must never appear anywhere in an exported Growney bundle.
_FORBIDDEN_KEYS: frozenset[str] = frozenset(
    {
        "address",
        "authorization",
        "bic",
        "cookie",
        "cookies",
        "depositbic",
        "depositiban",
        "email",
        "iban",
        "owner",
        "owner_name",
        "password",
        "phone",
        "session",
        "session_id",
        "sessionid",
        "ssn",
        "tax_id",
        "tin",
        "token",
        "username",
    }
)


class BundleHolding(ParsedHolding):
    model_config = ConfigDict(frozen=True, extra="forbid", strict=False)


class BundleTransaction(ParsedTransaction):
    model_config = ConfigDict(frozen=True, extra="forbid", strict=False)


class BundleHistoricalValuation(ParsedHistoricalValuation):
    model_config = ConfigDict(frozen=True, extra="forbid", strict=False)


class GrowneyGoalBundle(BaseModel):
    """Sanitized export for one Growney savings goal (Anlageziel)."""

    model_config = ConfigDict(frozen=True, extra="forbid", strict=False)

    goal_id: Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_\-]{0,63}$")]
    depot_number: Annotated[str, Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_\-]{3,63}$")]
    strategy: str | None = None
    as_of: date
    cash_balance_eur: Decimal = Field(default=Decimal("0"), allow_inf_nan=False)
    holdings: tuple[BundleHolding, ...] = ()
    transactions: tuple[BundleTransaction, ...] = ()
    historical_valuations: tuple[BundleHistoricalValuation, ...] = ()

    @model_validator(mode="after")
    def validate_goal(self) -> Self:
        if not any(
            (
                self.holdings,
                self.transactions,
                self.historical_valuations,
                self.cash_balance_eur != 0,
            )
        ):
            raise ValueError(
                f"Growney goal {self.goal_id!r} contains no holdings, transactions, "
                "historical_valuations, or non-zero cash_balance_eur"
            )
        isins = [h.isin for h in self.holdings]
        if len(isins) != len(set(isins)):
            raise ValueError(f"Duplicate holding ISIN in Growney goal {self.goal_id!r}")
        hist_dates = [hv.as_of for hv in self.historical_valuations]
        if len(hist_dates) != len(set(hist_dates)):
            raise ValueError(
                f"Duplicate historical_valuations date in Growney goal {self.goal_id!r}"
            )
        explicit_ids = [t.external_id for t in self.transactions if t.external_id is not None]
        if len(explicit_ids) != len(set(explicit_ids)):
            raise ValueError(f"Duplicate transaction external_id in Growney goal {self.goal_id!r}")
        return self

    def to_depotauszug(self) -> ParsedDepotauszug:
        """Convert this goal bundle to :class:`ParsedDepotauszug` for the loader."""
        period_from: date | None = None
        period_to: date | None = None
        if self.transactions:
            dates = [t.bookkeeping_date for t in self.transactions]
            period_from = min(dates)
            period_to = max(dates)
        return ParsedDepotauszug(
            depot_number=self.depot_number,
            iban=None,
            strategy=self.strategy,
            as_of=self.as_of,
            period_from=period_from,
            period_to=period_to,
            holdings=tuple(ParsedHolding.model_validate(h.model_dump()) for h in self.holdings),
            transactions=tuple(
                ParsedTransaction.model_validate(t.model_dump()) for t in self.transactions
            ),
            historical_valuations=tuple(
                ParsedHistoricalValuation.model_validate(hv.model_dump())
                for hv in self.historical_valuations
            ),
            cash_balance_eur=self.cash_balance_eur,
            reconcile_holdings=True,
        )


class GrowneyBundle(BaseModel):
    """Sanitized multi-goal Growney JSON export bundle (schema v1)."""

    model_config = ConfigDict(frozen=True, extra="forbid", strict=False, populate_by_name=True)

    schema_version: Literal["penge.growney-bundle.v1"] = Field(alias="schema")
    exported_at: datetime | None = None
    as_of: date
    goals: tuple[GrowneyGoalBundle, ...] = Field(min_length=1)

    @model_validator(mode="after")
    def validate_bundle(self) -> Self:
        depots = [g.depot_number for g in self.goals]
        if len(depots) != len(set(depots)):
            raise ValueError("Duplicate depot_number in Growney JSON bundle")
        goal_ids = [g.goal_id for g in self.goals]
        if len(goal_ids) != len(set(goal_ids)):
            raise ValueError("Duplicate goal_id in Growney JSON bundle")
        return self

    def to_depotauszuege(self) -> tuple[ParsedDepotauszug, ...]:
        """Convert all goals in this bundle to :class:`ParsedDepotauszug` objects."""
        return tuple(goal.to_depotauszug() for goal in self.goals)


def _assert_no_forbidden_keys(node: object) -> None:
    """Recursively reject PII or credential keys before model validation."""
    if isinstance(node, dict):
        for key, value in node.items():
            if isinstance(key, str) and key.strip().casefold() in _FORBIDDEN_KEYS:
                raise ValueError(
                    f"Growney bundle contains forbidden PII or credential field: {key!r}"
                )
            _assert_no_forbidden_keys(value)
    elif isinstance(node, list):
        for item in node:
            _assert_no_forbidden_keys(item)


def is_growney_bundle_bytes(head: bytes) -> bool:
    """Return True when leading file bytes identify a Growney JSON bundle."""
    try:
        text = head.decode("utf-8")
    except UnicodeDecodeError:
        return False
    stripped = text.lstrip()
    return stripped.startswith("{") and f'"{GROWNEY_BUNDLE_SCHEMA}"' in stripped


def parse_growney_bundle_data(raw: object) -> GrowneyBundle:
    """Validate an already-decoded JSON object into :class:`GrowneyBundle`."""
    _assert_no_forbidden_keys(raw)
    try:
        return GrowneyBundle.model_validate(raw)
    except ValidationError as exc:
        raise ValueError(f"Invalid Growney JSON bundle: {exc}") from exc


def parse_growney_bundle(path: str | Path) -> GrowneyBundle:
    """Load and validate a Growney JSON bundle file."""
    bundle_path = Path(path)
    try:
        raw = json.loads(bundle_path.read_text(encoding="utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"Could not decode Growney JSON bundle {bundle_path.name}: {exc}") from exc
    return parse_growney_bundle_data(raw)


__all__ = [
    "GROWNEY_BUNDLE_SCHEMA",
    "BundleHistoricalValuation",
    "BundleHolding",
    "BundleTransaction",
    "GrowneyBundle",
    "GrowneyGoalBundle",
    "is_growney_bundle_bytes",
    "parse_growney_bundle",
    "parse_growney_bundle_data",
]
