"""Parse and validate sanitized Nordnet JSON bundles (``penge.nordnet-bundle.v1``).

See ADR-0074 for the security boundary, ledger cash precedence, and
compatibility with existing UTF-16LE CSV imports.
"""

from __future__ import annotations

import json
from datetime import date, datetime
from pathlib import Path
from typing import Final, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from penge.ingest.nordnet.models import (
    ParsedCashBalance,
    ParsedHoldingsFile,
    ParsedTransaction,
)

NORDNET_BUNDLE_SCHEMA: Final[Literal["penge.nordnet-bundle.v1"]] = "penge.nordnet-bundle.v1"

# Keys that must never appear anywhere in an exported Nordnet bundle.
_FORBIDDEN_KEYS: frozenset[str] = frozenset(
    {
        "address",
        "authorization",
        "cookie",
        "cookies",
        "cpr",
        "cprnr",
        "email",
        "owner",
        "owner_name",
        "password",
        "phone",
        "session",
        "session_id",
        "session_key",
        "sessionid",
        "ssn",
        "token",
        "username",
    }
)


class NordnetBundle(BaseModel):
    """Sanitized multi-account Nordnet JSON export bundle (schema v1)."""

    model_config = ConfigDict(frozen=True, extra="forbid", strict=False, populate_by_name=True)

    schema_version: Literal["penge.nordnet-bundle.v1"] = Field(alias="schema")
    exported_at: datetime | None = None
    as_of: date
    transactions: tuple[ParsedTransaction, ...] = ()
    holdings: tuple[ParsedHoldingsFile, ...] = ()
    cash_balances: tuple[ParsedCashBalance, ...] = ()

    @model_validator(mode="after")
    def validate_bundle(self) -> Self:
        if not any((self.transactions, self.holdings, self.cash_balances)):
            raise ValueError("Nordnet JSON bundle contains no importable sections")
        holding_keys = [(hf.account_number, hf.as_of) for hf in self.holdings]
        if len(holding_keys) != len(set(holding_keys)):
            raise ValueError("Duplicate (account_number, as_of) holdings entry in Nordnet bundle")
        cash_keys = [(c.account_number, c.currency, c.as_of) for c in self.cash_balances]
        if len(cash_keys) != len(set(cash_keys)):
            raise ValueError(
                "Duplicate (account_number, currency, as_of) cash_balance in Nordnet bundle"
            )
        txn_keys = [(t.account_number, t.nordnet_id) for t in self.transactions]
        if len(txn_keys) != len(set(txn_keys)):
            raise ValueError("Duplicate (account_number, nordnet_id) transaction in Nordnet bundle")
        return self


def _assert_no_forbidden_keys(node: object) -> None:
    """Recursively reject PII or credential keys before model validation."""
    if isinstance(node, dict):
        for key, value in node.items():
            if isinstance(key, str) and key.strip().casefold() in _FORBIDDEN_KEYS:
                raise ValueError(
                    f"Nordnet bundle contains forbidden PII or credential field: {key!r}"
                )
            _assert_no_forbidden_keys(value)
    elif isinstance(node, list):
        for item in node:
            _assert_no_forbidden_keys(item)


def is_nordnet_bundle_bytes(head: bytes) -> bool:
    """Return True when leading file bytes identify a Nordnet JSON bundle."""
    try:
        text = head.decode("utf-8")
    except UnicodeDecodeError:
        return False
    stripped = text.lstrip()
    return stripped.startswith("{") and f'"{NORDNET_BUNDLE_SCHEMA}"' in stripped


def parse_nordnet_bundle_data(raw: object) -> NordnetBundle:
    """Validate an already-decoded JSON object into :class:`NordnetBundle`."""
    _assert_no_forbidden_keys(raw)
    try:
        return NordnetBundle.model_validate(raw)
    except ValidationError as exc:
        raise ValueError(f"Invalid Nordnet JSON bundle: {exc}") from exc


def parse_nordnet_bundle(path: str | Path) -> NordnetBundle:
    """Load and validate a Nordnet JSON bundle file."""
    bundle_path = Path(path)
    try:
        raw = json.loads(bundle_path.read_text(encoding="utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"Could not decode Nordnet JSON bundle {bundle_path.name}: {exc}") from exc
    return parse_nordnet_bundle_data(raw)
