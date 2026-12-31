"""Growney → Postgres loader.

Given one or more parsed Sutor Depotauszug PDFs and an entity
name, upsert everything (entity, account, instrument,
transaction, holding_snapshot) into the operational schema.

Idempotent — re-running with the same PDFs converges to the
same database state. Transactions get a synthesized
``external_id`` (sha256 of stable row fields) so the boundary
rows that appear on two consecutive quarterly statements only
land once.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from typing import TYPE_CHECKING

from sqlalchemy import MetaData, Table, delete, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert

from penge.ingest.growney.bundle import is_growney_bundle_bytes, parse_growney_bundle
from penge.ingest.growney.constants import (
    ACCOUNT_KIND_AKTIEDEPOT,
    BOOKING_EXTERNAL_ID_PREFIX,
    EXTERNAL_ID_PREFIX,
    HISTORY_TICKER_PREFIX,
    PROVIDER,
)
from penge.ingest.growney.models import (
    ParsedDepotauszug,
    ParsedHistoricalValuation,
    ParsedHolding,
    ParsedTransaction,
)
from penge.ingest.growney.parser import parse_depotauszug, synthesize_external_id

if TYPE_CHECKING:
    from sqlalchemy.engine import Connection, Engine

log = logging.getLogger("penge.ingest.growney.loader")

CASH_INSTRUMENT_KIND = "cash"
CASH_TICKER_PREFIX = "CASH:"
SECURITY_INSTRUMENT_KIND = "security"
ACCOUNT_CURRENCY = "EUR"


@dataclass(frozen=True, slots=True)
class LoadResult:
    """Counts of upserts performed in one ``load_*(...)`` call."""

    entities: int
    accounts: int
    instruments: int
    transactions: int
    holding_snapshots: int

    def total(self) -> int:
        return (
            self.entities
            + self.accounts
            + self.instruments
            + self.transactions
            + self.holding_snapshots
        )


# --- public entrypoints ----------------------------------------------------


def load_bundle(
    engine: Engine,
    *,
    bundle_path: str | Path,
    entity_name: str,
    account_name: str | None = None,
) -> LoadResult:
    """Parse one sanitized Growney JSON bundle and upsert all goals into Postgres."""
    bundle = parse_growney_bundle(bundle_path)
    return load_records(
        engine,
        depotauszuege=bundle.to_depotauszuege(),
        entity_name=entity_name,
        account_name=account_name,
    )


def load_files(
    engine: Engine,
    *,
    pdf_paths: Sequence[str | Path],
    entity_name: str,
    account_name: str | None = None,
) -> LoadResult:
    """Parse the given Sutor PDFs or Growney JSON bundles and upsert into Postgres."""

    parsed: list[ParsedDepotauszug] = []
    for raw_path in pdf_paths:
        file_path = Path(raw_path)
        with file_path.open("rb") as fh:
            head = fh.read(8192)
        if file_path.suffix.lower() == ".json" or is_growney_bundle_bytes(head):
            parsed.extend(parse_growney_bundle(file_path).to_depotauszuege())
        else:
            parsed.append(parse_depotauszug(file_path))
    return load_records(
        engine,
        depotauszuege=parsed,
        entity_name=entity_name,
        account_name=account_name,
    )


def load_records(
    engine: Engine,
    *,
    depotauszuege: Sequence[ParsedDepotauszug],
    entity_name: str,
    account_name: str | None = None,
) -> LoadResult:
    """Upsert pre-parsed Depotauszug records.

    All writes happen inside a single transaction; a failure
    rolls the whole load back.
    """

    if not depotauszuege:
        return LoadResult(0, 0, 0, 0, 0)

    meta = MetaData()
    tables = _reflect_tables(engine, meta)

    n_txn_total = 0
    n_hld_total = 0
    instrument_ids: dict[str, str] = {}
    cash_instrument_ids: dict[str, str] = {}
    history_instrument_ids: dict[str, str] = {}
    account_ids: dict[str, str] = {}
    with engine.begin() as conn:
        entity_id = _upsert_entity(conn, tables["entity"], entity_name)
        for da in depotauszuege:
            resolved_account_name = account_name or _default_account_name(da)
            account_id = account_ids.setdefault(
                da.depot_number,
                _upsert_account(
                    conn,
                    tables["account"],
                    entity_id=entity_id,
                    depot_number=da.depot_number,
                    account_name=resolved_account_name,
                ),
            )
            for_isin = _upsert_security_instruments(
                conn, tables["instrument"], holdings=da.holdings
            )
            instrument_ids.update(for_isin)
            if da.cash_balance_eur != 0:
                cash_id = cash_instrument_ids.setdefault(
                    ACCOUNT_CURRENCY,
                    _upsert_cash_instrument(conn, tables["instrument"], ACCOUNT_CURRENCY),
                )
            else:
                cash_id = None
            n_txn_total += _upsert_transactions(
                conn,
                tables["transaction"],
                depot_number=da.depot_number,
                account_id=account_id,
                transactions=da.transactions,
                instrument_ids_by_isin=instrument_ids,
            )
            n_hist, hist_iid = _reconcile_historical_valuations(
                conn,
                tables["holding_snapshot"],
                tables["instrument"],
                account_id=account_id,
                depot_number=da.depot_number,
                account_name=resolved_account_name,
                snapshot_as_of=da.as_of if da.holdings else None,
                historical_valuations=da.historical_valuations,
            )
            n_hld_total += n_hist
            if hist_iid is not None:
                history_instrument_ids[da.depot_number] = hist_iid
            n_hld_total += _upsert_holding_snapshots(
                conn,
                tables["holding_snapshot"],
                tables["instrument"],
                account_id=account_id,
                as_of=da.as_of,
                holdings=da.holdings,
                cash_balance_eur=da.cash_balance_eur,
                cash_instrument_id=cash_id,
                instrument_ids_by_isin=instrument_ids,
                reconcile_holdings=da.reconcile_holdings,
            )

    return LoadResult(
        entities=1,
        accounts=len(account_ids),
        instruments=len(instrument_ids) + len(cash_instrument_ids) + len(history_instrument_ids),
        transactions=n_txn_total,
        holding_snapshots=n_hld_total,
    )


# --- reflection ------------------------------------------------------------


def _reflect_tables(engine: Engine, meta: MetaData) -> dict[str, Table]:
    return {
        name: Table(name, meta, autoload_with=engine)
        for name in ("entity", "account", "instrument", "transaction", "holding_snapshot")
    }


# --- entity / account ------------------------------------------------------


def _upsert_entity(conn: Connection, entity: Table, name: str) -> str:
    existing = conn.execute(
        select(entity.c.id).where(entity.c.name == name, entity.c.kind == "person").limit(1)
    ).scalar_one_or_none()
    if existing is not None:
        return str(existing)
    new_id: object = conn.execute(
        entity.insert().values(name=name, kind="person").returning(entity.c.id)
    ).scalar_one()
    return str(new_id)


def _upsert_account(
    conn: Connection,
    account: Table,
    *,
    entity_id: str,
    depot_number: str,
    account_name: str,
) -> str:
    stmt = pg_insert(account).values(
        entity_id=entity_id,
        provider=PROVIDER,
        external_id=depot_number,
        name=account_name,
        kind=ACCOUNT_KIND_AKTIEDEPOT,
        currency=ACCOUNT_CURRENCY,
    )
    upsert_stmt = stmt.on_conflict_do_update(
        constraint="ux_account__provider_external_id",
        set_={
            "name": stmt.excluded.name,
            "kind": stmt.excluded.kind,
            "currency": stmt.excluded.currency,
            "entity_id": stmt.excluded.entity_id,
            "updated_at": _now(),
        },
    ).returning(account.c.id)
    return str(conn.execute(upsert_stmt).scalar_one())


def _default_account_name(da: ParsedDepotauszug) -> str:
    if da.strategy:
        return f"Growney {da.strategy}"
    return f"Growney {da.depot_number}"


# --- instruments -----------------------------------------------------------


def _upsert_security_instruments(
    conn: Connection,
    instrument: Table,
    *,
    holdings: Sequence[ParsedHolding],
) -> dict[str, str]:
    if not holdings:
        return {}
    payload = [
        {
            "isin": h.isin,
            "name": h.name,
            "kind": SECURITY_INSTRUMENT_KIND,
            # Holdings price column may be in USD; the security's
            # native currency is reported by Sutor on the unit price
            # column. ``Kurswert`` always lands in EUR.
            "currency": h.price_currency,
        }
        for h in holdings
    ]
    stmt = pg_insert(instrument).values(payload)
    upsert_stmt = stmt.on_conflict_do_update(
        constraint="ux_instrument__isin",
        set_={
            "name": stmt.excluded.name,
            "currency": stmt.excluded.currency,
            "updated_at": _now(),
        },
    ).returning(instrument.c.id, instrument.c.isin)
    rows = conn.execute(upsert_stmt).all()
    return {(r.isin or "").strip(): str(r.id) for r in rows}


def _upsert_cash_instrument(conn: Connection, instrument: Table, currency: str) -> str:
    ticker = f"{CASH_TICKER_PREFIX}{currency}"
    existing = conn.execute(
        select(instrument.c.id)
        .where((instrument.c.kind == CASH_INSTRUMENT_KIND) & (instrument.c.ticker == ticker))
        .limit(1)
    ).scalar_one_or_none()
    if existing is not None:
        return str(existing)
    new_id: object = conn.execute(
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
    return str(new_id)


# --- transactions ----------------------------------------------------------


def _upsert_transactions(
    conn: Connection,
    transaction: Table,
    *,
    depot_number: str,
    account_id: str,
    transactions: Sequence[ParsedTransaction],
    instrument_ids_by_isin: dict[str, str],
) -> int:
    if not transactions:
        return 0
    _assert_no_mixed_source_overlap(
        conn,
        transaction,
        account_id=account_id,
        transactions=transactions,
    )
    payload: list[dict[str, object]] = []
    for t in transactions:
        instrument_id = instrument_ids_by_isin.get(t.isin) if t.isin else None
        external_id = t.external_id or synthesize_external_id(
            depot_number=depot_number,
            bookkeeping_date=t.bookkeeping_date,
            value_date=t.value_date,
            sutor_type=t.sutor_type,
            isin=t.isin,
            quantity=t.quantity,
            net_amount_eur=t.net_amount_eur,
            description=t.description,
        )
        fee = t.fees_eur if t.fees_eur is not None else Decimal("0")
        tax = (t.capital_tax_eur or Decimal("0")) + (t.church_tax_eur or Decimal("0"))
        payload.append(
            {
                "account_id": account_id,
                "instrument_id": instrument_id,
                "ts": _to_utc_datetime(t.bookkeeping_date),
                "value_date": t.value_date,
                "kind": t.kind,
                "quantity": t.quantity,
                "price": t.unit_price,
                "amount": t.net_amount_eur,
                "fee": fee,
                "tax": tax,
                "fx_rate": t.fx_rate,
                "counterparty": t.venue,
                "description": t.description,
                "external_id": external_id,
            }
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
        },
    )
    conn.execute(stmt)
    return len(payload)


def _assert_no_mixed_source_overlap(
    conn: Connection,
    transaction: Table,
    *,
    account_id: str,
    transactions: Sequence[ParsedTransaction],
) -> None:
    """Prevent silent double-counting when mixing Sutor PDF hashes and web booking IDs.

    Sutor PDF rows use ``growney:<sha256-hex16>`` while portal bundles use
    ``growney:booking:<id>``. Reject overlapping date ranges between the two
    namespaces on the same depot unless an explicit non-overlapping cutover is
    used.
    """
    booking_dates = [
        t.bookkeeping_date
        for t in transactions
        if t.external_id and t.external_id.startswith(BOOKING_EXTERNAL_ID_PREFIX)
    ]
    pdf_dates = [
        t.bookkeeping_date
        for t in transactions
        if not (t.external_id and t.external_id.startswith(BOOKING_EXTERNAL_ID_PREFIX))
    ]
    if booking_dates:
        earliest_booking = min(booking_dates)
        latest_booking = max(booking_dates)
        pdf_overlap = conn.execute(
            select(func.count())
            .select_from(transaction)
            .where(
                (transaction.c.account_id == account_id)
                & transaction.c.external_id.like(f"{EXTERNAL_ID_PREFIX}%")
                & ~transaction.c.external_id.like(f"{BOOKING_EXTERNAL_ID_PREFIX}%")
                & (transaction.c.ts >= _to_utc_datetime(earliest_booking))
                & (
                    transaction.c.ts
                    < _to_utc_datetime(date.fromordinal(latest_booking.toordinal() + 1))
                )
            )
        ).scalar_one()
        if int(pdf_overlap) > 0:
            raise ValueError(
                "Overlapping Sutor PDF transactions exist on this depot; use a non-overlapping "
                "source cutover before importing Growney web booking transactions"
            )
    if pdf_dates:
        earliest_pdf = min(pdf_dates)
        latest_pdf = max(pdf_dates)
        booking_overlap = conn.execute(
            select(func.count())
            .select_from(transaction)
            .where(
                (transaction.c.account_id == account_id)
                & transaction.c.external_id.like(f"{BOOKING_EXTERNAL_ID_PREFIX}%")
                & (transaction.c.ts >= _to_utc_datetime(earliest_pdf))
                & (
                    transaction.c.ts
                    < _to_utc_datetime(date.fromordinal(latest_pdf.toordinal() + 1))
                )
            )
        ).scalar_one()
        if int(booking_overlap) > 0:
            raise ValueError(
                "Overlapping Growney web booking transactions exist on this depot; use a "
                "non-overlapping source cutover before importing Sutor PDF transactions"
            )


def _find_history_instrument(
    conn: Connection,
    instrument: Table,
    *,
    depot_number: str,
) -> str | None:
    ticker = f"{HISTORY_TICKER_PREFIX}{depot_number}"
    existing = conn.execute(
        select(instrument.c.id)
        .where(
            (instrument.c.kind == SECURITY_INSTRUMENT_KIND)
            & (instrument.c.ticker == ticker)
            & instrument.c.isin.is_(None)
        )
        .limit(1)
    ).scalar_one_or_none()
    return str(existing) if existing is not None else None


def _upsert_history_instrument(
    conn: Connection,
    instrument: Table,
    *,
    depot_number: str,
    account_name: str,
) -> str:
    existing = _find_history_instrument(conn, instrument, depot_number=depot_number)
    if existing is not None:
        return existing
    ticker = f"{HISTORY_TICKER_PREFIX}{depot_number}"
    new_id: object = conn.execute(
        instrument.insert()
        .values(
            kind=SECURITY_INSTRUMENT_KIND,
            ticker=ticker,
            name=f"{account_name} (historical total)",
            currency=ACCOUNT_CURRENCY,
            isin=None,
        )
        .returning(instrument.c.id)
    ).scalar_one()
    return str(new_id)


def _reconcile_historical_valuations(
    conn: Connection,
    holding_snapshot: Table,
    instrument: Table,
    *,
    account_id: str,
    depot_number: str,
    account_name: str,
    snapshot_as_of: date | None,
    historical_valuations: Sequence[ParsedHistoricalValuation],
) -> tuple[int, str | None]:
    """Reconcile stored and incoming daily portfolio totals against ETF snapshots.

    Always runs on every Growney load (both PDF and bundle) so importing an
    older ETF snapshot after a bundle removes overlapping positive history rows
    at/after ``earliest_real_as_of`` and keeps an explicit zero handover row on
    ``earliest_real_as_of`` whenever earlier history rows remain.
    """
    existing_first_etf = conn.execute(
        select(func.min(holding_snapshot.c.as_of))
        .select_from(
            holding_snapshot.join(instrument, holding_snapshot.c.instrument_id == instrument.c.id)
        )
        .where((holding_snapshot.c.account_id == account_id) & instrument.c.isin.is_not(None))
    ).scalar_one_or_none()

    candidates = [d for d in (existing_first_etf, snapshot_as_of) if d is not None]
    earliest_real_as_of: date | None = min(candidates) if candidates else None

    pre_handover = [
        hv
        for hv in historical_valuations
        if earliest_real_as_of is None or hv.as_of < earliest_real_as_of
    ]
    existing_hist_iid = _find_history_instrument(conn, instrument, depot_number=depot_number)
    if existing_hist_iid is None and not pre_handover:
        return 0, None

    hist_iid = existing_hist_iid or _upsert_history_instrument(
        conn,
        instrument,
        depot_number=depot_number,
        account_name=account_name,
    )

    if earliest_real_as_of is not None:
        conn.execute(
            delete(holding_snapshot).where(
                (holding_snapshot.c.account_id == account_id)
                & (holding_snapshot.c.instrument_id == hist_iid)
                & (holding_snapshot.c.as_of >= earliest_real_as_of)
            )
        )

    payload: list[dict[str, object]] = [
        {
            "account_id": account_id,
            "instrument_id": hist_iid,
            "as_of": hv.as_of,
            "quantity": Decimal("1"),
            "price": hv.market_value_eur,
            "market_value": hv.market_value_eur,
            "cost_basis": hv.invested_eur,
        }
        for hv in pre_handover
    ]

    has_prior_history = bool(pre_handover)
    if not has_prior_history and earliest_real_as_of is not None:
        prior_count = conn.execute(
            select(func.count())
            .select_from(holding_snapshot)
            .where(
                (holding_snapshot.c.account_id == account_id)
                & (holding_snapshot.c.instrument_id == hist_iid)
                & (holding_snapshot.c.as_of < earliest_real_as_of)
            )
        ).scalar_one()
        has_prior_history = int(prior_count) > 0

    if earliest_real_as_of is not None and has_prior_history:
        payload.append(
            {
                "account_id": account_id,
                "instrument_id": hist_iid,
                "as_of": earliest_real_as_of,
                "quantity": Decimal("0"),
                "price": Decimal("0"),
                "market_value": Decimal("0"),
                "cost_basis": None,
            }
        )

    if not payload:
        return 0, existing_hist_iid

    stmt = pg_insert(holding_snapshot).values(payload)
    stmt = stmt.on_conflict_do_update(
        constraint="ux_holding_snapshot__account_instrument_as_of",
        set_={
            "quantity": stmt.excluded.quantity,
            "price": stmt.excluded.price,
            "market_value": stmt.excluded.market_value,
            "cost_basis": stmt.excluded.cost_basis,
        },
    )
    conn.execute(stmt)
    return len(payload), hist_iid


# --- holding snapshots -----------------------------------------------------


def _upsert_holding_snapshots(
    conn: Connection,
    holding_snapshot: Table,
    instrument: Table,
    *,
    account_id: str,
    as_of: date,
    holdings: Sequence[ParsedHolding],
    cash_balance_eur: Decimal,
    cash_instrument_id: str | None,
    instrument_ids_by_isin: dict[str, str],
    reconcile_holdings: bool = True,
) -> int:
    payload: list[dict[str, object]] = []
    present_iids: set[str] = set()
    for h in holdings:
        iid = instrument_ids_by_isin.get(h.isin)
        if iid is None:
            log.warning("skipping holding without instrument id: isin=%s", h.isin)
            continue
        present_iids.add(iid)
        payload.append(
            {
                "account_id": account_id,
                "instrument_id": iid,
                "as_of": as_of,
                "quantity": h.quantity,
                "price": h.price,
                "market_value": h.market_value_eur,
                "cost_basis": None,
            }
        )
    # Complete-snapshot zeroing for previously or same-day held ETF ISINs absent on as_of.
    if reconcile_holdings:
        prior_rows = conn.execute(
            select(
                holding_snapshot.c.instrument_id,
                holding_snapshot.c.quantity,
            )
            .distinct(holding_snapshot.c.instrument_id)
            .select_from(
                holding_snapshot.join(
                    instrument, holding_snapshot.c.instrument_id == instrument.c.id
                )
            )
            .where(
                (holding_snapshot.c.account_id == account_id)
                & (holding_snapshot.c.as_of <= as_of)
                & instrument.c.isin.is_not(None)
            )
            .order_by(holding_snapshot.c.instrument_id, holding_snapshot.c.as_of.desc())
        ).all()
        for prior_iid, prior_qty in prior_rows:
            iid_str = str(prior_iid)
            if iid_str not in present_iids and Decimal(str(prior_qty)) > 0:
                payload.append(
                    {
                        "account_id": account_id,
                        "instrument_id": iid_str,
                        "as_of": as_of,
                        "quantity": Decimal("0"),
                        "price": Decimal("0"),
                        "market_value": Decimal("0"),
                        "cost_basis": None,
                    }
                )
    if cash_instrument_id is not None and cash_balance_eur != 0:
        payload.append(
            {
                "account_id": account_id,
                "instrument_id": cash_instrument_id,
                "as_of": as_of,
                "quantity": cash_balance_eur,
                "price": Decimal("1"),
                "market_value": cash_balance_eur,
                "cost_basis": cash_balance_eur,
            }
        )
    if not payload:
        return 0
    stmt = pg_insert(holding_snapshot).values(payload)
    stmt = stmt.on_conflict_do_update(
        constraint="ux_holding_snapshot__account_instrument_as_of",
        set_={
            "quantity": stmt.excluded.quantity,
            "price": stmt.excluded.price,
            "market_value": stmt.excluded.market_value,
            "cost_basis": stmt.excluded.cost_basis,
        },
    )
    conn.execute(stmt)
    return len(payload)


# --- helpers ---------------------------------------------------------------


def _to_utc_datetime(d: date) -> datetime:
    return datetime(d.year, d.month, d.day, tzinfo=UTC)


def _now() -> datetime:
    return datetime.now(UTC)


__all__ = [
    "ACCOUNT_CURRENCY",
    "CASH_INSTRUMENT_KIND",
    "CASH_TICKER_PREFIX",
    "HISTORY_TICKER_PREFIX",
    "PROVIDER",
    "LoadResult",
    "load_bundle",
    "load_files",
    "load_records",
]
