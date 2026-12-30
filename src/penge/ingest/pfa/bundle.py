"""Parse and validate sanitized Mit PFA JSON bundles (``penge.mit-pfa-bundle.v1``).

See ADR-0073 for the security boundary and non-additive observation rules.
"""

from __future__ import annotations

import hashlib
import json
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Annotated, Final, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from penge.ingest.pfa.constants import EXTERNAL_ID_HASH_LEN, EXTERNAL_ID_PREFIX
from penge.ingest.pfa.models import (
    ParsedPayoutProjection,
    ParsedPensionsoversigt,
    ParsedPolicyBalanceObservation,
    ParsedPolicyContribution,
    ParsedPolicySummary,
    ParsedProduct,
)

MIT_PFA_BUNDLE_SCHEMA: Final[Literal["penge.mit-pfa-bundle.v1"]] = "penge.mit-pfa-bundle.v1"
EXTRACTED_VIA_MIT_PFA_JSON = "mit_pfa_json"

# Keys that must never appear anywhere in an exported Mit PFA bundle.
_FORBIDDEN_KEYS: frozenset[str] = frozenset(
    {
        "authorization",
        "cookie",
        "cookies",
        "cpr",
        "cprnr",
        "employer_name",
        "firmanavn",
        "session",
        "session_id",
        "sessionid",
        "token",
    }
)

type _Kroner = Annotated[Decimal, Field(max_digits=18, decimal_places=2, allow_inf_nan=False)]


class MitPfaBundle(BaseModel):
    """Sanitized Mit PFA JSON export bundle (schema v1)."""

    model_config = ConfigDict(frozen=True, extra="forbid", strict=False, populate_by_name=True)

    schema_version: Literal["penge.mit-pfa-bundle.v1"] = Field(alias="schema")
    exported_at: datetime | None = None
    policy_number: Annotated[str, Field(pattern=r"^[0-9][0-9\-]{4,63}$")]
    as_of: date
    period_from: date | None = None
    products_total_dkk: _Kroner | None = Field(default=None, ge=0)
    products: tuple[ParsedProduct, ...] = ()
    policy_summary: ParsedPolicySummary | None = None
    historical_balances: tuple[ParsedPolicyBalanceObservation, ...] = ()
    contributions: tuple[ParsedPolicyContribution, ...] = ()
    payout_projections: tuple[ParsedPayoutProjection, ...] = ()

    @model_validator(mode="after")
    def validate_bundle(self) -> Self:
        if not any(
            (
                self.products,
                self.policy_summary is not None,
                self.historical_balances,
                self.contributions,
                self.payout_projections,
            )
        ):
            raise ValueError("Mit PFA JSON bundle contains no importable sections")
        if self.policy_summary is not None:
            if self.period_from is None:
                raise ValueError("Mit PFA bundle with policy_summary requires period_from")
            if self.period_from > self.as_of:
                raise ValueError("Mit PFA bundle period_from cannot be after as_of")
        if len({p.scheme_kind for p in self.products}) != len(self.products):
            raise ValueError("Duplicate product scheme_kind in Mit PFA bundle")
        if self.products and self.products_total_dkk is not None:
            total = sum((p.balance_dkk for p in self.products), Decimal("0"))
            if abs(total - self.products_total_dkk) > Decimal("0.01"):
                raise ValueError("Mit PFA product balances do not reconcile to products_total_dkk")
        if len({h.as_of for h in self.historical_balances}) != len(self.historical_balances):
            raise ValueError("Duplicate historical_balances date in Mit PFA bundle")
        if len({p.year for p in self.payout_projections}) != len(self.payout_projections):
            raise ValueError("Duplicate payout_projections year in Mit PFA bundle")
        return self

    def to_parsed_statement(self) -> ParsedPensionsoversigt:
        """Convert this validated bundle to ``ParsedPensionsoversigt`` for the loader."""
        return ParsedPensionsoversigt(
            policy_number=self.policy_number,
            as_of=self.as_of,
            period_from=self.period_from,
            period_to=self.as_of if self.policy_summary is not None else None,
            products=self.products,
            policy_summary=self.policy_summary,
            historical_balances=self.historical_balances,
            policy_contributions=self.contributions,
            payout_projections=self.payout_projections,
            extracted_via=EXTRACTED_VIA_MIT_PFA_JSON,
        )


def _assert_no_forbidden_keys(node: object) -> None:
    """Recursively reject PII/session keys before model validation."""
    if isinstance(node, dict):
        for key, value in node.items():
            if isinstance(key, str) and key.strip().casefold() in _FORBIDDEN_KEYS:
                raise ValueError(
                    f"Mit PFA bundle contains forbidden PII or credential field: {key!r}"
                )
            _assert_no_forbidden_keys(value)
    elif isinstance(node, list):
        for item in node:
            _assert_no_forbidden_keys(item)


def is_mit_pfa_bundle_bytes(head: bytes) -> bool:
    """Return True when leading file bytes identify a Mit PFA JSON bundle."""
    try:
        text = head.decode("utf-8")
    except UnicodeDecodeError:
        return False
    stripped = text.lstrip()
    return stripped.startswith("{") and f'"{MIT_PFA_BUNDLE_SCHEMA}"' in stripped


def parse_mit_pfa_bundle_data(raw: object) -> ParsedPensionsoversigt:
    """Validate an already-decoded JSON object into ``ParsedPensionsoversigt``."""
    _assert_no_forbidden_keys(raw)
    try:
        bundle = MitPfaBundle.model_validate(raw)
    except ValidationError as exc:
        raise ValueError(f"Invalid Mit PFA JSON bundle: {exc}") from exc
    return bundle.to_parsed_statement()


def parse_mit_pfa_bundle(path: str | Path) -> ParsedPensionsoversigt:
    """Load and validate a Mit PFA JSON bundle file."""
    bundle_path = Path(path)
    try:
        raw = json.loads(bundle_path.read_text(encoding="utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"Could not decode Mit PFA JSON bundle {bundle_path.name}: {exc}") from exc
    return parse_mit_pfa_bundle_data(raw)


def synthesize_policy_contribution_id(
    *,
    policy_number: str,
    contribution: ParsedPolicyContribution,
) -> str:
    """Build a deterministic dedup key for a policy-wide Mit PFA contribution."""
    payload = "|".join(
        (
            policy_number.replace("-", ""),
            contribution.payment_date.isoformat(),
            contribution.period_from.isoformat() if contribution.period_from else "",
            contribution.period_to.isoformat() if contribution.period_to else "",
            f"{contribution.amount_dkk:.2f}",
            contribution.source,
        )
    )
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()
    return f"{EXTERNAL_ID_PREFIX}contrib:{digest[:EXTERNAL_ID_HASH_LEN]}"
