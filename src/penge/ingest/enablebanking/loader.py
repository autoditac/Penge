"""Generic Enable Banking → Postgres loader.

Provider-agnostic counterpart to the per-bank wrappers under
``penge.ingest.{gls,ebank,lunar}``. One ``load_account`` call:

1. fetches booked transactions and the latest balances for the
   account UID via the Enable Banking API,
2. ensures the operator's ``entity`` row, the bank's ``account`` row,
   and a synthetic ``CASH:<ccy>`` ``instrument`` row exist,
3. upserts each booked transaction keyed on
   ``(account_id, external_id)`` (the existing
   ``ux_transaction__account_id_external_id`` constraint), and
4. upserts a ``holding_snapshot`` row for the latest booked balance
   keyed on ``(account_id, instrument_id, as_of)``.

All writes happen inside a single transaction; on failure the load
rolls back. Re-running with the same upstream data converges to the
same DB state (idempotent).

Account identity survives re-consent (ADR-0064): the account UID is
session-scoped, so the stored key is ``<country>:<identification_hash>``
when Enable Banking returns the primary hash. Rows still keyed by an old
UID are re-keyed when the same UID is seen with a hash, or — after a new
consent — when the fetched booked transactions identify exactly one
legacy account by ``(entry_reference, booking date, amount)``.
"""

from __future__ import annotations

import logging
import os
import uuid
from collections import Counter
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import TYPE_CHECKING

from sqlalchemy import MetaData, Table, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from penge.household.service import invalidate_account_sources, lock_household, on_bank_sync
from penge.ingest.enablebanking.mapping import (
    balance_to_market_value,
    external_id,
    transaction_to_row,
)

if TYPE_CHECKING:
    from sqlalchemy.engine import Connection, Engine

    from penge.ingest.enablebanking.client import Client
    from penge.ingest.enablebanking.models import BalancesResponse, Transaction

log = logging.getLogger("penge.ingest.enablebanking.loader")

ENTITY_KIND = "person"
ACCOUNT_KIND = "checking"
CASH_INSTRUMENT_KIND = "cash"
CASH_TICKER_PREFIX = "CASH:"


# A legacy account is re-keyed only when its fingerprint matches dominate
# every other candidate by this factor; some ASPSPs reuse entry references
# across accounts, so a plain reference overlap is not an identity.
REBIND_DOMINANCE = 3

# A candidate must also hold no more than twice as many stored bookings in
# the requested date range as the new consent matched, so a single colliding
# booking never makes a new bank account inherit an existing account.
REBIND_MIN_COVERAGE_DIVISOR = 2

_FINGERPRINT_PLACEHOLDER_ID = "00000000-0000-0000-0000-000000000000"


@dataclass(frozen=True, slots=True)
class LoadResult:
    """Counts of upserts performed by one ``load_account`` call."""

    transactions: int
    holding_snapshots: int
    writes: int
    payment_details: int = 0


class AccountIdentityError(RuntimeError):
    """A re-consented account matched more than one stored account."""


def stable_account_key(aspsp_country: str, identification_hash: str | None) -> str | None:
    """Return the cross-session account key, or ``None`` without a primary hash."""
    if not identification_hash:
        return None
    return f"{aspsp_country.upper()}:{identification_hash}"


# --------------------------------------------------------------------------- #
# Public entry point
# --------------------------------------------------------------------------- #


def load_account(
    engine: Engine,
    *,
    provider: str,
    client: Client,
    account_uid: str,
    entity_name: str,
    account_name: str,
    currency: str = "EUR",
    iban: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    dk_tax_treatment: str | None = None,
    stable_key: str | None = None,
    session_uids: frozenset[str] = frozenset(),
) -> LoadResult:
    """Pull transactions + balance for one Enable Banking account and persist.

    ``account_uid`` is the per-session UUID returned by Enable Banking
    in :class:`AuthorizeSessionResponse.accounts[].uid` (or the
    ``accounts`` array of :class:`GetSessionResponse`). It is **not**
    the IBAN, and it changes with every new consent.

    ``stable_key`` is the cross-session key from
    :func:`stable_account_key`; when present it becomes the stored
    ``account.external_id``. Without it the session UID is stored.
    ``session_uids`` lists every account UID of the current session; those
    accounts are never taken for a legacy account of another bank account.

    ``provider`` is the canonical Penge provider slug
    (e.g. ``"gls"``, ``"ebank"``, ``"lunar"``) and is stored verbatim
    on the ``account`` row.

    ``dk_tax_treatment`` tags the account with a Danish tax regime
    when applicable (e.g. ``"aktiesparekonto"`` for Lunar ASK
    subaccounts). ``None`` leaves the column unset / clears it on
    re-sync so a mistagged account can be corrected upstream.

    Raises :class:`AccountIdentityError` when a new session account
    cannot be matched unambiguously to one stored legacy account.
    """
    txns = client.get_account_transactions(
        account_uid,
        date_from=date_from.isoformat() if date_from else None,
        date_to=date_to.isoformat() if date_to else None,
    ).transactions
    balances = client.get_account_balances(account_uid)

    return _persist(
        engine,
        provider=provider,
        transactions=txns,
        balances=balances,
        entity_name=entity_name,
        account_uid=account_uid,
        stable_key=stable_key,
        session_uids=session_uids,
        requested_from=date_from,
        requested_to=date_to,
        account_name=account_name,
        currency=currency,
        iban=iban,
        dk_tax_treatment=dk_tax_treatment,
    )


def _persist(
    engine: Engine,
    *,
    provider: str,
    transactions: list[Transaction],
    balances: BalancesResponse,
    entity_name: str,
    account_uid: str,
    stable_key: str | None,
    account_name: str,
    currency: str,
    iban: str | None,
    dk_tax_treatment: str | None,
    session_uids: frozenset[str] = frozenset(),
    requested_from: date | None = None,
    requested_to: date | None = None,
) -> LoadResult:
    tables = _reflect(engine)
    with engine.begin() as conn:
        if os.environ.get("PENGE_HOUSEHOLD_ENABLED", "").lower() == "true":
            with (
                Session(bind=conn, join_transaction_mode="create_savepoint") as household_session,
                household_session.begin(),
            ):
                lock_household(household_session)
        entity_id, entity_changed = _get_or_create_entity(conn, tables["entity"], entity_name)
        account_external_id, rekeyed = _resolve_account_external_id(
            conn,
            tables["account"],
            tables["transaction"],
            provider=provider,
            account_uid=account_uid,
            stable_key=stable_key,
            session_uids=session_uids,
            requested_from=requested_from,
            requested_to=requested_to,
            currency=currency,
            transactions=transactions,
        )
        account_id, account_changed = _get_or_create_account(
            conn,
            tables["account"],
            provider=provider,
            entity_id=entity_id,
            external_id=account_external_id,
            name=account_name,
            currency=currency,
            iban=iban,
            dk_tax_treatment=dk_tax_treatment,
        )
        instrument_id, instrument_changed = _get_or_create_cash_instrument(
            conn,
            tables["instrument"],
            currency=currency,
        )
        n_txn, txn_writes = _upsert_transactions(
            conn,
            tables["transaction"],
            provider=provider,
            transactions=transactions,
            account_id=account_id,
            instrument_id=instrument_id,
        )
        n_snap, snapshot_writes = _upsert_balance_snapshot(
            conn,
            tables["holding_snapshot"],
            balances=balances,
            account_id=account_id,
            instrument_id=instrument_id,
            fallback_date=datetime.now(UTC).date(),
        )
        if account_changed and os.environ.get("PENGE_HOUSEHOLD_ENABLED", "").lower() == "true":
            with (
                Session(bind=conn, join_transaction_mode="create_savepoint") as household_session,
                household_session.begin(),
            ):
                txn_writes += invalidate_account_sources(household_session, uuid.UUID(account_id))
    log.info(
        "Enable Banking load: provider=%s account=%s booked=%d snapshots=%d",
        provider,
        account_name,
        n_txn,
        n_snap,
    )
    writes = (
        txn_writes
        + snapshot_writes
        + entity_changed
        + rekeyed
        + account_changed
        + instrument_changed
    )
    return LoadResult(transactions=n_txn, holding_snapshots=n_snap, writes=writes)


# --------------------------------------------------------------------------- #
# Reflection
# --------------------------------------------------------------------------- #


def _reflect(engine: Engine) -> dict[str, Table]:
    meta = MetaData()
    return {
        name: Table(name, meta, autoload_with=engine)
        for name in ("entity", "account", "instrument", "transaction", "holding_snapshot")
    }


# --------------------------------------------------------------------------- #
# get-or-create helpers
# --------------------------------------------------------------------------- #


def _get_or_create_entity(conn: Connection, entity: Table, name: str) -> tuple[str, int]:
    existing = conn.execute(
        select(entity.c.id).where(entity.c.name == name, entity.c.kind == ENTITY_KIND).limit(1)
    ).scalar_one_or_none()
    if existing is not None:
        return str(existing), 0
    new_id: uuid.UUID = conn.execute(
        entity.insert().values(name=name, kind=ENTITY_KIND).returning(entity.c.id)
    ).scalar_one()
    return str(new_id), 1


def _account_id_for(
    conn: Connection,
    account: Table,
    *,
    provider: str,
    external_id: str,
) -> uuid.UUID | None:
    found: uuid.UUID | None = conn.execute(
        select(account.c.id)
        .where(account.c.provider == provider, account.c.external_id == external_id)
        .limit(1)
    ).scalar_one_or_none()
    return found


def _rekey_account(conn: Connection, account: Table, account_id: uuid.UUID, key: str) -> None:
    conn.execute(
        account.update()
        .where(account.c.id == account_id)
        .values(external_id=key, updated_at=func.now())
    )


def _resolve_account_external_id(
    conn: Connection,
    account: Table,
    transaction: Table,
    *,
    provider: str,
    account_uid: str,
    stable_key: str | None,
    session_uids: frozenset[str],
    requested_from: date | None,
    requested_to: date | None,
    currency: str,
    transactions: list[Transaction],
) -> tuple[str, int]:
    """Return the stored key for this session account and whether a row was re-keyed.

    Order: an account already stored under the target key; the same
    session UID seen again (re-keyed to the stable key); otherwise a
    legacy account identified by the fetched booked transactions.
    """
    key = stable_key or account_uid
    if _account_id_for(conn, account, provider=provider, external_id=key) is not None:
        return key, 0
    if stable_key is not None:
        same_session = _account_id_for(conn, account, provider=provider, external_id=account_uid)
        if same_session is not None:
            _rekey_account(conn, account, same_session, key)
            return key, 1
    legacy = _match_legacy_account(
        conn,
        account,
        transaction,
        provider=provider,
        currency=currency,
        transactions=transactions,
        session_uids=session_uids | {account_uid},
        requested_from=requested_from,
        requested_to=requested_to,
    )
    if legacy is None:
        return key, 0
    _rekey_account(conn, account, legacy, key)
    log.info("re-keyed %s account %s after a new consent", provider, legacy)
    return key, 1


def _utc_midnight(day: date) -> datetime:
    return datetime.combine(day, datetime.min.time(), tzinfo=UTC)


def _match_legacy_account(
    conn: Connection,
    account: Table,
    transaction: Table,
    *,
    provider: str,
    currency: str,
    transactions: list[Transaction],
    session_uids: frozenset[str],
    requested_from: date | None,
    requested_to: date | None,
) -> uuid.UUID | None:
    """Find the one session-UID-keyed account that already holds these bookings.

    Stable keys contain ``:``; Enable Banking session UIDs do not. Only
    legacy rows are candidates, so an account another session already
    claimed under its stable key is never taken over. Accounts of the
    current session are excluded too: without an identification hash they
    are stored under their UID and would otherwise look like legacy rows.
    A candidate counts only when the new consent matches at least half of
    its stored bookings in the requested date range (widened to the
    returned bookings). ASPSPs reject a window they cannot serve rather
    than truncating it, so missing bookings in that range are evidence
    against the candidate.
    """
    fingerprints: set[tuple[object, object, object]] = set()
    timestamps: list[datetime] = []
    for t in transactions:
        if external_id(t) is None:
            continue
        row = transaction_to_row(
            t,
            account_id=_FINGERPRINT_PLACEHOLDER_ID,
            instrument_id=_FINGERPRINT_PLACEHOLDER_ID,
        )
        ts = row["ts"]
        if not isinstance(ts, datetime):  # pragma: no cover - mapping always sets a datetime
            raise TypeError("transaction_to_row returned a non-datetime ts")
        fingerprints.add((row["external_id"], ts, row["amount"]))
        timestamps.append(ts)
    if not fingerprints:
        return None

    references = sorted({str(fingerprint[0]) for fingerprint in fingerprints})
    stored = conn.execute(
        select(
            transaction.c.account_id,
            transaction.c.external_id,
            transaction.c.ts,
            transaction.c.amount,
        )
        .join(account, account.c.id == transaction.c.account_id)
        .where(
            account.c.provider == provider,
            account.c.currency == currency,
            account.c.external_id.not_like("%:%"),
            account.c.external_id.not_in(sorted(session_uids)),
            transaction.c.external_id.in_(references),
        )
    )
    matches: Counter[uuid.UUID] = Counter(
        row.account_id for row in stored if (row.external_id, row.ts, row.amount) in fingerprints
    )
    if not matches:
        return None
    range_start = min(timestamps)
    range_end = max(timestamps)
    if requested_from is not None:
        range_start = min(range_start, _utc_midnight(requested_from))
    if requested_to is not None:
        range_end = max(range_end, _utc_midnight(requested_to))
    stored_in_range: dict[uuid.UUID, int] = {
        account_id: count
        for account_id, count in conn.execute(
            select(transaction.c.account_id, func.count())
            .where(
                transaction.c.account_id.in_(list(matches)),
                transaction.c.ts.between(range_start, range_end),
            )
            .group_by(transaction.c.account_id)
        ).tuples()
    }
    scores = Counter(
        {
            account_id: count
            for account_id, count in matches.items()
            if count * REBIND_MIN_COVERAGE_DIVISOR >= stored_in_range.get(account_id, count)
        }
    )
    ranked = scores.most_common(2)
    if not ranked:
        return None
    best_id, best = ranked[0]
    runner_up = ranked[1][1] if len(ranked) > 1 else 0
    if best < REBIND_DOMINANCE * runner_up:
        raise AccountIdentityError(
            f"{provider} account matches {len(scores)} stored accounts; "
            "cannot attach the new consent to one account unambiguously"
        )
    return best_id


def _get_or_create_account(
    conn: Connection,
    account: Table,
    *,
    provider: str,
    entity_id: str,
    external_id: str,
    name: str,
    currency: str,
    iban: str | None,
    dk_tax_treatment: str | None,
) -> tuple[str, int]:
    """Upsert the account keyed on ``(provider, external_id)``."""
    stmt = pg_insert(account).values(
        entity_id=entity_id,
        provider=provider,
        external_id=external_id,
        name=name,
        kind=ACCOUNT_KIND,
        currency=currency,
        iban=iban,
        dk_tax_treatment=dk_tax_treatment,
    )
    # Refresh metadata on conflict so renames / IBAN updates / currency
    # corrections from upstream propagate to existing rows.
    stmt = stmt.on_conflict_do_update(
        constraint="ux_account__provider_external_id",
        set_={
            "entity_id": func.coalesce(account.c.entity_override_id, stmt.excluded.entity_id),
            "name": stmt.excluded.name,
            "currency": stmt.excluded.currency,
            "iban": stmt.excluded.iban,
            "dk_tax_treatment": stmt.excluded.dk_tax_treatment,
            "updated_at": func.now(),
        },
        where=(
            account.c.entity_id.is_distinct_from(
                func.coalesce(account.c.entity_override_id, stmt.excluded.entity_id)
            )
            | account.c.name.is_distinct_from(stmt.excluded.name)
            | account.c.currency.is_distinct_from(stmt.excluded.currency)
            | account.c.iban.is_distinct_from(stmt.excluded.iban)
            | account.c.dk_tax_treatment.is_distinct_from(stmt.excluded.dk_tax_treatment)
        ),
    )
    changed = conn.execute(stmt.returning(account.c.id)).scalar_one_or_none() is not None
    account_id: uuid.UUID = conn.execute(
        select(account.c.id)
        .where(account.c.provider == provider, account.c.external_id == external_id)
        .limit(1)
    ).scalar_one()
    return str(account_id), int(changed)


def _get_or_create_cash_instrument(
    conn: Connection,
    instrument: Table,
    *,
    currency: str,
) -> tuple[str, int]:
    """One ``CASH:<CCY>`` synthetic instrument per currency."""
    ticker = f"{CASH_TICKER_PREFIX}{currency}"
    existing = conn.execute(
        select(instrument.c.id)
        .where(
            instrument.c.kind == CASH_INSTRUMENT_KIND,
            instrument.c.ticker == ticker,
        )
        .limit(1)
    ).scalar_one_or_none()
    if existing is not None:
        return str(existing), 0
    new_id: uuid.UUID = conn.execute(
        instrument.insert()
        .values(
            kind=CASH_INSTRUMENT_KIND,
            ticker=ticker,
            name=f"Cash ({currency})",
            currency=currency,
            isin=None,
        )
        .returning(instrument.c.id)
    ).scalar_one()
    return str(new_id), 1


# --------------------------------------------------------------------------- #
# Upserts
# --------------------------------------------------------------------------- #


def _upsert_transactions(
    conn: Connection,
    transaction: Table,
    *,
    provider: str,
    transactions: list[Transaction],
    account_id: str,
    instrument_id: str,
) -> tuple[int, int]:
    payload: list[dict[str, object]] = []
    for t in transactions:
        if external_id(t) is None:
            # Avoid logging the full Transaction model: it can contain
            # counterparty names, IBANs, and amounts (PII).
            log.warning(
                "skipping %s transaction without stable id (booking_date=%s)",
                provider,
                t.booking_date,
            )
            continue
        payload.append(transaction_to_row(t, account_id=account_id, instrument_id=instrument_id))
    if not payload:
        return 0, 0

    # Collapse rows that share the conflict key. Some ASPSPs return the same
    # ``entry_reference`` on more than one booked entry within a single page;
    # Postgres rejects ``ON CONFLICT DO UPDATE`` when a single command would
    # touch the same row twice (CardinalityViolation). Key on the full
    # ``ux_transaction__account_id_external_id`` constraint so the dedup never
    # collapses across accounts, even if this helper is reused for a payload
    # spanning more than one account. Keep the last occurrence, mirroring the
    # upsert's last-write-wins semantics.
    deduped: dict[tuple[object, object], dict[str, object]] = {}
    for row in payload:
        deduped[(row["account_id"], row["external_id"])] = row
    payload = list(deduped.values())

    household_enabled = os.environ.get("PENGE_HOUSEHOLD_ENABLED", "").lower() == "true"
    existing_ids: set[uuid.UUID] = set()
    if household_enabled:
        existing_ids = set(
            conn.execute(
                select(transaction.c.id).where(
                    transaction.c.account_id == account_id,
                    transaction.c.external_id.in_([row["external_id"] for row in payload]),
                )
            ).scalars()
        )
    stmt = pg_insert(transaction).values(payload)
    stmt = stmt.on_conflict_do_update(
        constraint="ux_transaction__account_id_external_id",
        set_={
            "instrument_id": stmt.excluded.instrument_id,
            "ts": stmt.excluded.ts,
            "value_date": stmt.excluded.value_date,
            "kind": stmt.excluded.kind,
            "quantity": stmt.excluded.quantity,
            "price": stmt.excluded.price,
            "amount": stmt.excluded.amount,
            "fee": stmt.excluded.fee,
            "tax": stmt.excluded.tax,
            "fx_rate": stmt.excluded.fx_rate,
            "counterparty": stmt.excluded.counterparty,
            "description": stmt.excluded.description,
            "merchant_category_code": stmt.excluded.merchant_category_code,
            "bank_transaction_code": stmt.excluded.bank_transaction_code,
            "bank_transaction_sub_code": stmt.excluded.bank_transaction_sub_code,
        },
        where=(
            transaction.c.instrument_id.is_distinct_from(stmt.excluded.instrument_id)
            | transaction.c.ts.is_distinct_from(stmt.excluded.ts)
            | transaction.c.value_date.is_distinct_from(stmt.excluded.value_date)
            | transaction.c.kind.is_distinct_from(stmt.excluded.kind)
            | transaction.c.quantity.is_distinct_from(stmt.excluded.quantity)
            | transaction.c.price.is_distinct_from(stmt.excluded.price)
            | transaction.c.amount.is_distinct_from(stmt.excluded.amount)
            | transaction.c.fee.is_distinct_from(stmt.excluded.fee)
            | transaction.c.tax.is_distinct_from(stmt.excluded.tax)
            | transaction.c.fx_rate.is_distinct_from(stmt.excluded.fx_rate)
            | transaction.c.counterparty.is_distinct_from(stmt.excluded.counterparty)
            | transaction.c.description.is_distinct_from(stmt.excluded.description)
            | transaction.c.merchant_category_code.is_distinct_from(
                stmt.excluded.merchant_category_code
            )
            | transaction.c.bank_transaction_code.is_distinct_from(
                stmt.excluded.bank_transaction_code
            )
            | transaction.c.bank_transaction_sub_code.is_distinct_from(
                stmt.excluded.bank_transaction_sub_code
            )
        ),
    )
    changed_ids: list[uuid.UUID] = list(conn.execute(stmt.returning(transaction.c.id)).scalars())
    classification_writes = 0
    if household_enabled:
        with (
            Session(bind=conn, join_transaction_mode="create_savepoint") as household_session,
            household_session.begin(),
        ):
            classification_writes = on_bank_sync(
                household_session,
                inserted_ids=[key for key in changed_ids if key not in existing_ids],
                changed_ids=[key for key in changed_ids if key in existing_ids],
            )
            household_session.flush()
    return len(payload), len(changed_ids) + classification_writes


def _upsert_balance_snapshot(
    conn: Connection,
    holding_snapshot: Table,
    *,
    balances: BalancesResponse,
    account_id: str,
    instrument_id: str,
    fallback_date: date,
) -> tuple[int, int]:
    picked = balance_to_market_value(balances, fallback_date=fallback_date)
    if picked is None:
        return 0, 0
    market_value, as_of = picked
    stmt = pg_insert(holding_snapshot).values(
        account_id=account_id,
        instrument_id=instrument_id,
        as_of=as_of,
        quantity=Decimal("1"),
        market_value=market_value,
    )
    stmt = stmt.on_conflict_do_update(
        constraint="ux_holding_snapshot__account_instrument_as_of",
        set_={
            "quantity": stmt.excluded.quantity,
            "market_value": stmt.excluded.market_value,
            "price": None,
            "cost_basis": None,
        },
        where=(
            holding_snapshot.c.quantity.is_distinct_from(stmt.excluded.quantity)
            | holding_snapshot.c.market_value.is_distinct_from(stmt.excluded.market_value)
            | holding_snapshot.c.price.is_not(None)
            | holding_snapshot.c.cost_basis.is_not(None)
        ),
    )
    changed = int(
        conn.execute(stmt.returning(holding_snapshot.c.id)).scalar_one_or_none() is not None
    )
    return 1, changed
