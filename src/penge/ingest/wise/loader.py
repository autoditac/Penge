"""Wise → Postgres loader (thin wrapper).

The actual upsert logic lives in
:mod:`penge.ingest.enablebanking.loader`. This module fixes the
provider slug to ``"wise"`` and adds currency-scoped stable account
keys + labels so multi-currency Wise balances (e.g. EUR and DKK) that
share an upstream identification hash never collide.
"""

from __future__ import annotations

import re
from datetime import date
from typing import TYPE_CHECKING

from penge.ingest.enablebanking.loader import LoadResult, stable_account_key
from penge.ingest.enablebanking.loader import load_account as _load_account

if TYPE_CHECKING:
    from sqlalchemy.engine import Engine

    from penge.ingest.enablebanking.client import Client

PROVIDER = "wise"


def wise_stable_key(
    aspsp_country: str,
    identification_hash: str | None,
    currency: str,
) -> str | None:
    """Return a currency-scoped cross-session key for a Wise balance.

    Wise multi-currency balances can share one primary IBAN /
    ``identification_hash`` across currencies. Qualifying the hash with
    the ISO-4217 currency code keeps EUR, DKK, and other balances as
    distinct canonical accounts while still surviving re-consent.
    """
    base = stable_account_key(aspsp_country, identification_hash)
    if base is None:
        return None
    return f"{base}:{currency.upper()}"


def wise_account_name(name: str | None, product: str | None, currency: str) -> str:
    """Return a display label that distinguishes Wise currency balances."""
    ccy = currency.upper()
    base = (name or product or "Wise account").strip() or "Wise account"
    if re.search(rf"\b{re.escape(ccy)}\b", base, flags=re.IGNORECASE):
        return base
    return f"{base} ({ccy})"


def load_account(
    engine: Engine,
    *,
    client: Client,
    account_uid: str,
    entity_name: str,
    account_name: str,
    currency: str = "EUR",
    iban: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    stable_key: str | None = None,
    session_uids: frozenset[str] = frozenset(),
) -> LoadResult:
    """Pull transactions + balance for one Wise currency balance and persist."""
    return _load_account(
        engine,
        provider=PROVIDER,
        client=client,
        account_uid=account_uid,
        entity_name=entity_name,
        account_name=account_name,
        currency=currency,
        iban=iban,
        date_from=date_from,
        date_to=date_to,
        stable_key=stable_key,
        session_uids=session_uids,
    )


__all__ = ["PROVIDER", "LoadResult", "load_account", "wise_account_name", "wise_stable_key"]
