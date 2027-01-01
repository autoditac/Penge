"""Regression tests for `int_bank_cash_snapshot` and downstream marts (ADR-0071)."""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import TYPE_CHECKING

import pytest
from sqlalchemy import text

from tests.dbt.conftest import DB_URL, DBT_AVAILABLE, run_dbt

if TYPE_CHECKING:
    from sqlalchemy.engine import Engine

pytestmark = pytest.mark.skipif(
    DB_URL is None or not DBT_AVAILABLE,
    reason="requires isolated Postgres and dbt",
)


def _build_valuation_marts() -> None:
    build = run_dbt(
        "build",
        "--indirect-selection=cautious",
        "--select",
        "+mart_net_worth_chart_daily",
        "+mart_returns_daily",
    )
    assert build.returncode == 0, build.stdout + build.stderr


def _insert_fx(engine: Engine, *, as_of: date, quote_ccy: str, rate: Decimal) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "insert into fx_rate (as_of, base_ccy, quote_ccy, rate) "
                "values (:as_of, 'EUR', :quote_ccy, :rate)"
            ),
            {"as_of": as_of, "quote_ccy": quote_ccy, "rate": rate},
        )


def _insert_snapshot(
    engine: Engine,
    *,
    account_id: str,
    instrument_id: str,
    as_of: date,
    market_value: Decimal,
) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "insert into holding_snapshot "
                "(id, account_id, instrument_id, as_of, quantity, market_value) "
                "values (:id, :account_id, :instrument_id, :as_of, 1, :market_value)"
            ),
            {
                "id": str(uuid.uuid4()),
                "account_id": account_id,
                "instrument_id": instrument_id,
                "as_of": as_of,
                "market_value": market_value,
            },
        )


def _insert_tx(
    engine: Engine,
    *,
    account_id: str,
    instrument_id: str | None,
    booking_date: date,
    amount: Decimal,
    kind: str | None = None,
    value_date: date | None = None,
) -> None:
    tx_kind = kind or ("deposit" if amount >= 0 else "withdrawal")
    with engine.begin() as conn:
        conn.execute(
            text(
                'insert into "transaction" '
                "(id, account_id, instrument_id, ts, value_date, kind, amount) "
                "values (:id, :account_id, :instrument_id, :ts, :value_date, :kind, :amount)"
            ),
            {
                "id": str(uuid.uuid4()),
                "account_id": account_id,
                "instrument_id": instrument_id,
                "ts": f"{booking_date.isoformat()}T00:00:00+00:00",
                "value_date": value_date,
                "kind": tx_kind,
                "amount": amount,
            },
        )


def _seed_ledger(
    engine: Engine,
    *,
    account_id: str,
    instrument_id: str,
    txs: list[tuple[date, str]],
    snaps: list[tuple[date, str | None]],
) -> None:
    for booking_date, amount in txs:
        _insert_tx(
            engine,
            account_id=account_id,
            instrument_id=instrument_id,
            booking_date=booking_date,
            amount=Decimal(amount),
        )
    for as_of, mv in snaps:
        if mv is None:
            with engine.begin() as conn:
                conn.execute(
                    text(
                        "insert into holding_snapshot "
                        "(id, account_id, instrument_id, as_of, quantity, market_value) "
                        "values (:id, :account_id, :instrument_id, :as_of, 1, null)"
                    ),
                    {
                        "id": str(uuid.uuid4()),
                        "account_id": account_id,
                        "instrument_id": instrument_id,
                        "as_of": as_of,
                    },
                )
        else:
            _insert_snapshot(
                engine,
                account_id=account_id,
                instrument_id=instrument_id,
                as_of=as_of,
                market_value=Decimal(mv),
            )


def _fetch_backfill(engine: Engine, account_id: str) -> dict[date, Decimal]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "select as_of, market_value "
                "from analytics_intermediate.int_bank_cash_snapshot "
                "where account_id = :account_id "
                "order by as_of"
            ),
            {"account_id": account_id},
        ).all()
        return {row.as_of: row.market_value for row in rows}


def test_reconstructs_pre_snapshot_history_and_seamless_handover(
    engine: Engine, _truncate: None
) -> None:
    """A later-connected Enable Banking account gets exact daily balances before its first sync."""
    entity_id = str(uuid.uuid4())
    bank_a = str(uuid.uuid4())
    bank_b = str(uuid.uuid4())
    eur_cash = str(uuid.uuid4())
    dkk_cash = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Synthetic', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account (id, entity_id, provider, external_id, name, kind, currency) "
                "values (:id, :entity_id, :provider, :ext, :name, 'checking', :currency)"
            ),
            [
                {
                    "id": bank_a,
                    "entity_id": entity_id,
                    "provider": "ebank",
                    "ext": "eb-1",
                    "name": "Bank A",
                    "currency": "EUR",
                },
                {
                    "id": bank_b,
                    "entity_id": entity_id,
                    "provider": "lunar",
                    "ext": "lunar-1",
                    "name": "Bank B",
                    "currency": "DKK",
                },
            ],
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency, ticker) "
                "values (:id, :name, 'cash', :currency, :ticker)"
            ),
            [
                {"id": eur_cash, "name": "EUR cash", "currency": "EUR", "ticker": "CASH:EUR"},
                {"id": dkk_cash, "name": "DKK cash", "currency": "DKK", "ticker": "CASH:DKK"},
            ],
        )

    _insert_fx(engine, as_of=date(2025, 12, 1), quote_ccy="DKK", rate=Decimal("7.46"))

    # Bank A has observed snapshots across the whole October-December window.
    _insert_snapshot(
        engine,
        account_id=bank_a,
        instrument_id=eur_cash,
        as_of=date(2026, 10, 10),
        market_value=Decimal("60000"),
    )
    _insert_snapshot(
        engine,
        account_id=bank_a,
        instrument_id=eur_cash,
        as_of=date(2026, 10, 14),
        market_value=Decimal("20000"),
    )
    _insert_snapshot(
        engine,
        account_id=bank_a,
        instrument_id=eur_cash,
        as_of=date(2026, 12, 2),
        market_value=Decimal("20000"),
    )
    _insert_tx(
        engine,
        account_id=bank_a,
        instrument_id=eur_cash,
        booking_date=date(2026, 10, 14),
        amount=Decimal("-40000"),
    )

    # Bank B is only connected on 2026-11-30, after importing historical bookings from 2026-01-05.
    # Opening before 2026-01-05 is 10,000 DKK.
    _insert_tx(
        engine,
        account_id=bank_b,
        instrument_id=dkk_cash,
        booking_date=date(2026, 1, 5),
        amount=Decimal("-500"),
    )
    _insert_tx(
        engine,
        account_id=bank_b,
        instrument_id=dkk_cash,
        booking_date=date(2026, 10, 14),
        amount=Decimal("298400"),
    )
    _insert_tx(
        engine,
        account_id=bank_b,
        instrument_id=dkk_cash,
        booking_date=date(2026, 11, 16),
        amount=Decimal("-200000"),
    )
    _insert_tx(
        engine,
        account_id=bank_b,
        instrument_id=dkk_cash,
        booking_date=date(2026, 11, 30),
        amount=Decimal("-39500"),
    )

    # Observed snapshots start 2026-11-30 (same day as -39,500 tx), then quiet days Dec 1 and Dec 2.
    _insert_snapshot(
        engine,
        account_id=bank_b,
        instrument_id=dkk_cash,
        as_of=date(2026, 11, 30),
        market_value=Decimal("68400"),
    )
    _insert_snapshot(
        engine,
        account_id=bank_b,
        instrument_id=dkk_cash,
        as_of=date(2026, 12, 1),
        market_value=Decimal("68400"),
    )
    _insert_snapshot(
        engine,
        account_id=bank_b,
        instrument_id=dkk_cash,
        as_of=date(2026, 12, 2),
        market_value=Decimal("68400"),
    )

    _build_valuation_marts()

    backfill_b = _fetch_backfill(engine, bank_b)
    assert backfill_b == {
        date(2026, 1, 4): Decimal("10000.0000"),
        date(2026, 1, 5): Decimal("9500.0000"),
        date(2026, 10, 14): Decimal("307900.0000"),
        date(2026, 11, 16): Decimal("107900.0000"),
    }

    with engine.connect() as conn:
        chart_rows = {
            row.as_of: row
            for row in conn.execute(
                text(
                    "select as_of, balance_acct_ccy, statement_balance_acct_ccy, is_estimated "
                    "from analytics_marts.mart_net_worth_chart_daily "
                    "where account_id = :account_id "
                    "and as_of in ('2026-01-04', '2026-01-05', '2026-10-13', '2026-10-14', "
                    "'2026-11-16', '2026-11-29', '2026-11-30')"
                ),
                {"account_id": bank_b},
            ).all()
        }
        return_rows = {
            row.as_of: row.return_factor_dkk
            for row in conn.execute(
                text(
                    "select as_of, return_factor_dkk "
                    "from analytics_marts.mart_returns_daily "
                    "where scope = 'account' and scope_key = :account_id "
                    "and as_of in ('2026-01-04', '2026-01-05', '2026-10-14', "
                    "'2026-11-16', '2026-11-30')"
                ),
                {"account_id": bank_b},
            ).all()
        }

    assert chart_rows[date(2026, 1, 4)].balance_acct_ccy == Decimal("10000.0000")
    assert chart_rows[date(2026, 1, 5)].balance_acct_ccy == Decimal("9500.0000")
    assert chart_rows[date(2026, 10, 13)].balance_acct_ccy == Decimal("9500.0000")
    assert chart_rows[date(2026, 10, 14)].balance_acct_ccy == Decimal("307900.0000")
    assert chart_rows[date(2026, 11, 16)].balance_acct_ccy == Decimal("107900.0000")
    assert chart_rows[date(2026, 11, 29)].balance_acct_ccy == Decimal("107900.0000")
    assert chart_rows[date(2026, 11, 30)].balance_acct_ccy == Decimal("68400.0000")
    assert all(not row.is_estimated for row in chart_rows.values())

    # Opening balance day is treated as initialization capital flow; every day
    # including handover into observed snapshots has factor ~= 1 (up to
    # 4-decimal EUR-bridge rounding in mart_returns_daily).
    for day in (
        date(2026, 1, 4),
        date(2026, 1, 5),
        date(2026, 10, 14),
        date(2026, 11, 16),
        date(2026, 11, 30),
    ):
        factor = return_rows[day]
        assert factor is not None
        assert abs(factor - Decimal("1")) < Decimal("1e-6")

    # Household net worth stays flat across the Oct 14 cross-bank transfer
    # (-40,000 EUR out of Bank A = +298,400 DKK into Bank B at 7.46).
    with engine.connect() as conn:
        totals = {
            row.as_of: row.total_eur
            for row in conn.execute(
                text(
                    "select as_of, sum(balance_eur) as total_eur "
                    "from analytics_marts.mart_net_worth_chart_daily "
                    "where as_of in ('2026-10-13', '2026-10-14', '2026-11-15', '2026-11-30') "
                    "group by as_of"
                )
            ).all()
        }
    assert totals[date(2026, 10, 14)] == totals[date(2026, 10, 13)]


def test_reconciled_anchor_rejects_early_and_late_pending_and_intraday_offsets(
    engine: Engine, _truncate: None
) -> None:
    """Conflicting offsets require corroborated active/recurring settlement; else defer."""
    entity_id = str(uuid.uuid4())
    gls_acct = str(uuid.uuid4())
    persistent_hold_acct = str(uuid.uuid4())
    settled_after_hold_acct = str(uuid.uuid4())
    credit_plus_pending_acct = str(uuid.uuid4())
    conflicting_acct = str(uuid.uuid4())
    hold_spanning_booking_acct = str(uuid.uuid4())
    interrupted_hold_acct = str(uuid.uuid4())
    cancelling_bookings_acct = str(uuid.uuid4())
    null_cutoff_acct = str(uuid.uuid4())
    eur_cash = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Synthetic', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account (id, entity_id, provider, external_id, name, kind, currency) "
                "values (:id, :entity_id, 'gls', :ext, :name, 'checking', 'EUR')"
            ),
            [
                {"id": gls_acct, "entity_id": entity_id, "ext": "gls-1", "name": "GLS"},
                {
                    "id": persistent_hold_acct,
                    "entity_id": entity_id,
                    "ext": "gls-2",
                    "name": "GLS persistent hold",
                },
                {
                    "id": settled_after_hold_acct,
                    "entity_id": entity_id,
                    "ext": "gls-3",
                    "name": "GLS settled after hold",
                },
                {
                    "id": credit_plus_pending_acct,
                    "entity_id": entity_id,
                    "ext": "gls-4",
                    "name": "GLS credit plus pending debit",
                },
                {
                    "id": conflicting_acct,
                    "entity_id": entity_id,
                    "ext": "gls-5",
                    "name": "GLS unconfirmed conflict",
                },
                {
                    "id": hold_spanning_booking_acct,
                    "entity_id": entity_id,
                    "ext": "gls-6",
                    "name": "GLS hold spanning booking",
                },
                {
                    "id": interrupted_hold_acct,
                    "entity_id": entity_id,
                    "ext": "gls-7",
                    "name": "GLS hold interrupted by intraday",
                },
                {
                    "id": cancelling_bookings_acct,
                    "entity_id": entity_id,
                    "ext": "gls-8",
                    "name": "GLS cancelling bookings",
                },
                {
                    "id": null_cutoff_acct,
                    "entity_id": entity_id,
                    "ext": "gls-9",
                    "name": "GLS null snapshot cutoff",
                },
            ],
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency, ticker) "
                "values (:id, 'EUR cash', 'cash', 'EUR', 'CASH:EUR')"
            ),
            {"id": eur_cash},
        )

    _insert_fx(engine, as_of=date(2026, 1, 1), quote_ccy="DKK", rate=Decimal("7.46"))

    # Case A: settled reading before intraday blip + two settled readings after + latest pending.
    # Offset 750 recurs across the Jul 21 intraday anomaly and spans {950, 900, 880}.
    _seed_ledger(
        engine,
        account_id=gls_acct,
        instrument_id=eur_cash,
        txs=[(date(2026, 7, 10), "200"), (date(2026, 7, 21), "-50"), (date(2026, 7, 23), "-20")],
        snaps=[
            (date(2026, 7, 20), "950"),
            (date(2026, 7, 21), "950"),
            (date(2026, 7, 22), "900"),
            (date(2026, 7, 23), "880"),
            (date(2026, 7, 24), "850"),
        ],
    )

    # Case B: persistent unbooked hold across two unchanged snapshots (Jan 10 & Jan 11 = 70),
    # then -30 books Jan 12 and Jan 13 settles at 70 -> defer until corroborated.
    for acct in (persistent_hold_acct, settled_after_hold_acct):
        _seed_ledger(
            engine,
            account_id=acct,
            instrument_id=eur_cash,
            txs=[(date(2026, 1, 1), "100"), (date(2026, 1, 12), "-30")],
            snaps=[
                (date(2026, 1, 10), "70"),
                (date(2026, 1, 11), "70"),
                (date(2026, 1, 13), "70"),
            ],
        )

    # Case C: subsequent booking (-10 on Jan 14 -> settled 60) corroborates settled offset across
    # {70, 60} and matches latest -> settled offset 0 wins (Jan 1 = 100).
    _seed_ledger(
        engine,
        account_id=settled_after_hold_acct,
        instrument_id=eur_cash,
        txs=[(date(2026, 1, 14), "-10")],
        snaps=[(date(2026, 1, 14), "60")],
    )

    # Case D: booked credit (+30 on Jan 11) offset by new pending debit (-30) -> defer.
    _seed_ledger(
        engine,
        account_id=credit_plus_pending_acct,
        instrument_id=eur_cash,
        txs=[(date(2026, 1, 1), "100"), (date(2026, 1, 11), "30")],
        snaps=[(date(2026, 1, 10), "100"), (date(2026, 1, 12), "100")],
    )

    # Case E: settled Jan 10 = 100 followed by Jan 11 = 70 (unbooked pending -30) -> defer.
    _seed_ledger(
        engine,
        account_id=conflicting_acct,
        instrument_id=eur_cash,
        txs=[(date(2026, 1, 1), "100")],
        snaps=[(date(2026, 1, 10), "100"), (date(2026, 1, 11), "70")],
    )

    # Case F: pending -30 hold spans an unrelated -10 booking (Jan 10 = 70, Jan 11 = 60) before
    # booking Jan 12 and settling at 60 on Jan 13 -> offset -30 neither matches latest nor
    # recurred across an anomaly -> defer.
    _seed_ledger(
        engine,
        account_id=hold_spanning_booking_acct,
        instrument_id=eur_cash,
        txs=[
            (date(2026, 1, 1), "100"),
            (date(2026, 1, 11), "-10"),
            (date(2026, 1, 12), "-30"),
        ],
        snaps=[
            (date(2026, 1, 10), "70"),
            (date(2026, 1, 11), "60"),
            (date(2026, 1, 13), "60"),
        ],
    )

    # Case H: persistent -30 hold interrupted by an intraday reading on Jan 11 (snapshots
    # 70/70/60/55/55 across Jan 10/11/12/13/15 with bookings +100 Jan 1, -10 Jan 11, -5 Jan 13,
    # -30 Jan 14). Offset -30 has 3 balance levels but Jan 15 settled at offset 0 after -30
    # booked -> must NOT accept offset -30 -> defer reconstruction.
    _seed_ledger(
        engine,
        account_id=interrupted_hold_acct,
        instrument_id=eur_cash,
        txs=[
            (date(2026, 1, 1), "100"),
            (date(2026, 1, 11), "-10"),
            (date(2026, 1, 13), "-5"),
            (date(2026, 1, 14), "-30"),
        ],
        snaps=[
            (date(2026, 1, 10), "70"),
            (date(2026, 1, 11), "70"),
            (date(2026, 1, 12), "60"),
            (date(2026, 1, 13), "55"),
            (date(2026, 1, 15), "55"),
        ],
    )

    # Case I: cancelling bookings (-30 Jan 12, +30 Jan 13) leave cumulative amount unchanged
    # between Jan 11 (offset -30) and Jan 14 (new -60 hold, offset -60), but cum_tx_count
    # strictly increases -> must NOT treat Jan 14 as zero intervening bookings -> defer.
    _seed_ledger(
        engine,
        account_id=cancelling_bookings_acct,
        instrument_id=eur_cash,
        txs=[
            (date(2026, 1, 1), "100"),
            (date(2026, 1, 11), "-10"),
            (date(2026, 1, 12), "-30"),
            (date(2026, 1, 13), "30"),
        ],
        snaps=[
            (date(2026, 1, 10), "70"),
            (date(2026, 1, 11), "60"),
            (date(2026, 1, 12), "60"),
            (date(2026, 1, 14), "30"),
        ],
    )

    # Case G: a NULL-valued raw snapshot on Jan 5 sets the cutoff at Jan 5 so Jan 5 is NOT
    # reconstructed (preventing duplicate rows in mart_position_value_daily), while Jan 1 IS.
    _seed_ledger(
        engine,
        account_id=null_cutoff_acct,
        instrument_id=eur_cash,
        txs=[(date(2026, 1, 1), "100"), (date(2026, 1, 5), "50")],
        snaps=[(date(2026, 1, 5), None), (date(2026, 1, 10), "150")],
    )

    _build_valuation_marts()

    # Case A: offset 750 recurred across Jul 21 anomaly and spans {950, 900, 880}.
    assert _fetch_backfill(engine, gls_acct) == {
        date(2026, 7, 9): Decimal("750.0000"),
        date(2026, 7, 10): Decimal("950.0000"),
    }
    # Case B: repeated pending hold does NOT outweigh settled snapshot -> deferred.
    assert _fetch_backfill(engine, persistent_hold_acct) == {}
    # Case C: corroborated across {70, 60} and matches latest -> settled offset 0 wins.
    assert _fetch_backfill(engine, settled_after_hold_acct) == {
        date(2026, 1, 1): Decimal("100.0000"),
    }
    # Case D: booked credit offset by new pending debit -> deferred.
    assert _fetch_backfill(engine, credit_plus_pending_acct) == {}
    # Case E: conflicting unconfirmed offsets -> deferred.
    assert _fetch_backfill(engine, conflicting_acct) == {}
    # Case F: hold spanning another booking neither matches latest nor is an unbooked drop -> defer.
    assert _fetch_backfill(engine, hold_spanning_booking_acct) == {}
    # Case H: pending hold interrupted by intraday reading before settling on Jan 15 -> defer.
    assert _fetch_backfill(engine, interrupted_hold_acct) == {}
    # Case I: cancelling bookings (-30/+30) still count as intervening bookings -> defer.
    assert _fetch_backfill(engine, cancelling_bookings_acct) == {}
    # Case G: Jan 5 cutoff from null raw snapshot -> only Jan 1 reconstructed, zero overlap.
    assert _fetch_backfill(engine, null_cutoff_acct) == {
        date(2026, 1, 1): Decimal("100.0000"),
    }


def test_opening_balance_initialization_preserves_staggered_household_returns(
    engine: Engine, _truncate: None
) -> None:
    """Synthetic opening balance on min(tx_date)-1 does not inflate staggered household returns."""
    entity_id = str(uuid.uuid4())
    existing_acct = str(uuid.uuid4())
    later_bank = str(uuid.uuid4())
    eur_cash = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Synthetic', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account (id, entity_id, provider, external_id, name, kind, currency) "
                "values (:id, :entity_id, :provider, :ext, :name, 'checking', 'EUR')"
            ),
            [
                {
                    "id": existing_acct,
                    "entity_id": entity_id,
                    "provider": "manual",
                    "ext": "man-existing",
                    "name": "Earlier account",
                },
                {
                    "id": later_bank,
                    "entity_id": entity_id,
                    "provider": "ebank",
                    "ext": "eb-later",
                    "name": "Later bank",
                },
            ],
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency, ticker) "
                "values (:id, 'EUR cash', 'cash', 'EUR', 'CASH:EUR')"
            ),
            {"id": eur_cash},
        )

    _insert_fx(engine, as_of=date(2025, 12, 1), quote_ccy="DKK", rate=Decimal("7.46"))

    # Earlier account holds 1,000 EUR starting Jan 1.
    _insert_snapshot(
        engine,
        account_id=existing_acct,
        instrument_id=eur_cash,
        as_of=date(2026, 1, 1),
        market_value=Decimal("1000"),
    )
    # Later bank has +100 booked Jan 5 and settled balance 200 on Jan 10 & Jan 11 ->
    # opening row of 100 EUR is emitted on Jan 4 (`is_opening_balance = true`).
    _insert_tx(
        engine,
        account_id=later_bank,
        instrument_id=eur_cash,
        booking_date=date(2026, 1, 5),
        amount=Decimal("100"),
    )
    _insert_snapshot(
        engine,
        account_id=later_bank,
        instrument_id=eur_cash,
        as_of=date(2026, 1, 10),
        market_value=Decimal("200"),
    )
    _insert_snapshot(
        engine,
        account_id=later_bank,
        instrument_id=eur_cash,
        as_of=date(2026, 1, 11),
        market_value=Decimal("200"),
    )

    _build_valuation_marts()

    with engine.connect() as conn:
        rows = {
            (row.scope, row.as_of): (
                row.begin_mv_eur,
                row.net_flow_eur,
                row.end_mv_eur,
                row.return_factor_eur,
            )
            for row in conn.execute(
                text(
                    "select scope, as_of, begin_mv_eur, net_flow_eur, end_mv_eur, "
                    "return_factor_eur "
                    "from analytics_marts.mart_returns_daily "
                    "where as_of in ('2026-01-04', '2026-01-05') "
                    "and ((scope = 'household' and scope_key = 'household') "
                    "or (scope = 'asset_class' and scope_key = 'cash') "
                    "or (scope = 'account' and scope_key = :account_id))"
                ),
                {"account_id": later_bank},
            ).all()
        }

    # Jan 4 opening balance is treated as initialization flow (+100 EUR) -> factor = 1 everywhere
    # (not a spurious 1.1 household gain).
    assert rows[("household", date(2026, 1, 4))] == (
        Decimal("1000.0000"),
        Decimal("100.0000"),
        Decimal("1100.0000"),
        Decimal("1"),
    )
    assert rows[("asset_class", date(2026, 1, 4))] == (
        Decimal("1000.0000"),
        Decimal("100.0000"),
        Decimal("1100.0000"),
        Decimal("1"),
    )
    assert rows[("account", date(2026, 1, 4))] == (
        Decimal("0.0000"),
        Decimal("100.0000"),
        Decimal("100.0000"),
        Decimal("1"),
    )
    assert rows[("household", date(2026, 1, 5))][3] == Decimal("1")
    assert rows[("account", date(2026, 1, 5))][3] == Decimal("1")


def test_enable_banking_return_flows_use_booking_date_when_value_date_differs(
    engine: Engine, _truncate: None
) -> None:
    """Enable Banking flows follow booking date so value-date lag causes no spurious return."""
    entity_id = str(uuid.uuid4())
    ebank_acct = str(uuid.uuid4())
    manual_acct = str(uuid.uuid4())
    eur_cash = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Synthetic', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account (id, entity_id, provider, external_id, name, kind, currency) "
                "values (:id, :entity_id, :provider, :ext, :name, 'checking', 'EUR')"
            ),
            [
                {
                    "id": ebank_acct,
                    "entity_id": entity_id,
                    "provider": "ebank",
                    "ext": "eb-valdate",
                    "name": "EB value date test",
                },
                {
                    "id": manual_acct,
                    "entity_id": entity_id,
                    "provider": "manual",
                    "ext": "man-valdate",
                    "name": "Manual value date test",
                },
            ],
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency, ticker) "
                "values (:id, 'EUR cash', 'cash', 'EUR', 'CASH:EUR')"
            ),
            {"id": eur_cash},
        )

    _insert_fx(engine, as_of=date(2026, 1, 1), quote_ccy="DKK", rate=Decimal("7.46"))

    # EB: opening 100 on Jan 4; +100 booked Jan 5 with value_date = Jan 6; settled snapshot Jan 10.
    _insert_tx(
        engine,
        account_id=ebank_acct,
        instrument_id=eur_cash,
        booking_date=date(2026, 1, 5),
        value_date=date(2026, 1, 6),
        amount=Decimal("100"),
    )
    _insert_snapshot(
        engine,
        account_id=ebank_acct,
        instrument_id=eur_cash,
        as_of=date(2026, 1, 10),
        market_value=Decimal("200"),
    )
    _insert_snapshot(
        engine,
        account_id=ebank_acct,
        instrument_id=eur_cash,
        as_of=date(2026, 1, 11),
        market_value=Decimal("200"),
    )

    # Non-Enable-Banking provider preserves existing value_date precedence.
    _insert_snapshot(
        engine,
        account_id=manual_acct,
        instrument_id=eur_cash,
        as_of=date(2026, 1, 5),
        market_value=Decimal("100"),
    )
    _insert_snapshot(
        engine,
        account_id=manual_acct,
        instrument_id=eur_cash,
        as_of=date(2026, 1, 6),
        market_value=Decimal("200"),
    )
    _insert_tx(
        engine,
        account_id=manual_acct,
        instrument_id=eur_cash,
        booking_date=date(2026, 1, 5),
        value_date=date(2026, 1, 6),
        amount=Decimal("100"),
    )

    _build_valuation_marts()

    with engine.connect() as conn:
        eb_rows = {
            row.as_of: (row.net_flow_eur, row.return_factor_eur)
            for row in conn.execute(
                text(
                    "select as_of, net_flow_eur, return_factor_eur "
                    "from analytics_marts.mart_returns_daily "
                    "where scope = 'account' and scope_key = :account_id "
                    "and as_of in ('2026-01-05', '2026-01-06')"
                ),
                {"account_id": ebank_acct},
            ).all()
        }
        manual_rows = {
            row.as_of: (row.net_flow_eur, row.return_factor_eur)
            for row in conn.execute(
                text(
                    "select as_of, net_flow_eur, return_factor_eur "
                    "from analytics_marts.mart_returns_daily "
                    "where scope = 'account' and scope_key = :account_id "
                    "and as_of in ('2026-01-05', '2026-01-06')"
                ),
                {"account_id": manual_acct},
            ).all()
        }

    # Enable Banking flow lands on booking date Jan 5 -> factor = 1 on both days.
    assert eb_rows[date(2026, 1, 5)] == (Decimal("100.0000"), Decimal("1"))
    assert eb_rows[date(2026, 1, 6)] == (Decimal("0.0000"), Decimal("1"))
    # Manual account keeps value_date Jan 6 -> factor = 1 on Jan 6.
    assert manual_rows[date(2026, 1, 5)][0] == Decimal("0.0000")
    assert manual_rows[date(2026, 1, 6)] == (Decimal("100.0000"), Decimal("1"))


def test_zero_opening_omits_prior_day_and_single_snapshot_fallback(
    engine: Engine, _truncate: None
) -> None:
    """Zero opening balance emits no prior day; single noisy snapshot still falls back cleanly."""
    entity_id = str(uuid.uuid4())
    zero_open_acct = str(uuid.uuid4())
    fallback_acct = str(uuid.uuid4())
    dkk_cash = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Synthetic', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account (id, entity_id, provider, external_id, name, kind, currency) "
                "values (:id, :entity_id, 'lunar', :ext, :name, 'checking', 'DKK')"
            ),
            [
                {
                    "id": zero_open_acct,
                    "entity_id": entity_id,
                    "ext": "l-zero",
                    "name": "Zero open",
                },
                {
                    "id": fallback_acct,
                    "entity_id": entity_id,
                    "ext": "l-fall",
                    "name": "Single snap",
                },
            ],
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency, ticker) "
                "values (:id, 'DKK cash', 'cash', 'DKK', 'CASH:DKK')"
            ),
            {"id": dkk_cash},
        )

    _insert_fx(engine, as_of=date(2026, 1, 1), quote_ccy="DKK", rate=Decimal("7.46"))

    # Account 1: genuinely funded from 0 on Aug 1 with +5,000, quiet snapshot on Aug 10.
    _insert_tx(
        engine,
        account_id=zero_open_acct,
        instrument_id=dkk_cash,
        booking_date=date(2026, 8, 1),
        amount=Decimal("5000"),
    )
    _insert_snapshot(
        engine,
        account_id=zero_open_acct,
        instrument_id=dkk_cash,
        as_of=date(2026, 8, 10),
        market_value=Decimal("5000"),
    )

    # Account 2: single snapshot on Aug 10 that also has a same-day booking (-200).
    _insert_tx(
        engine,
        account_id=fallback_acct,
        instrument_id=dkk_cash,
        booking_date=date(2026, 8, 5),
        amount=Decimal("1000"),
    )
    _insert_tx(
        engine,
        account_id=fallback_acct,
        instrument_id=dkk_cash,
        booking_date=date(2026, 8, 10),
        amount=Decimal("-200"),
    )
    _insert_snapshot(
        engine,
        account_id=fallback_acct,
        instrument_id=dkk_cash,
        as_of=date(2026, 8, 10),
        market_value=Decimal("1800"),
    )

    _build_valuation_marts()

    # Zero opening balance -> no row on 2026-07-31!
    assert _fetch_backfill(engine, zero_open_acct) == {
        date(2026, 8, 1): Decimal("5000.0000"),
    }
    # Fallback anchor (Aug 10 = 1800) -> Aug 5 = 1800 - (-200) = 2000, Aug 4 opening = 1000.
    assert _fetch_backfill(engine, fallback_acct) == {
        date(2026, 8, 4): Decimal("1000.0000"),
        date(2026, 8, 5): Decimal("2000.0000"),
    }


def test_excludes_non_bank_and_non_cash_accounts(engine: Engine, _truncate: None) -> None:
    """Brokerage, manual, and multi-instrument Enable Banking accounts are never backfilled."""
    entity_id = str(uuid.uuid4())
    nordnet_acct = str(uuid.uuid4())
    manual_acct = str(uuid.uuid4())
    lunar_ask = str(uuid.uuid4())
    dkk_cash = str(uuid.uuid4())
    etf_inst = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Synthetic', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account (id, entity_id, provider, external_id, name, kind, currency) "
                "values (:id, :entity_id, :provider, :ext, :name, :kind, 'DKK')"
            ),
            [
                {
                    "id": nordnet_acct,
                    "entity_id": entity_id,
                    "provider": "nordnet",
                    "ext": "nn-1",
                    "name": "Nordnet",
                    "kind": "brokerage",
                },
                {
                    "id": manual_acct,
                    "entity_id": entity_id,
                    "provider": "manual",
                    "ext": "man-1",
                    "name": "Manual cash",
                    "kind": "checking",
                },
                {
                    "id": lunar_ask,
                    "entity_id": entity_id,
                    "provider": "lunar",
                    "ext": "l-ask",
                    "name": "Lunar ASK",
                    "kind": "aktiesparekonto",
                },
            ],
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency, ticker) "
                "values (:id, :name, :kind, 'DKK', :ticker)"
            ),
            [
                {"id": dkk_cash, "name": "DKK cash", "kind": "cash", "ticker": "CASH:DKK"},
                {"id": etf_inst, "name": "Test ETF", "kind": "fund", "ticker": "ETF1"},
            ],
        )

    _insert_fx(engine, as_of=date(2026, 1, 1), quote_ccy="DKK", rate=Decimal("7.46"))

    for acct in (nordnet_acct, manual_acct, lunar_ask):
        _insert_tx(
            engine,
            account_id=acct,
            instrument_id=dkk_cash,
            booking_date=date(2026, 6, 1),
            amount=Decimal("1000"),
        )
        _insert_snapshot(
            engine,
            account_id=acct,
            instrument_id=dkk_cash,
            as_of=date(2026, 7, 1),
            market_value=Decimal("1000"),
        )
    # Adding a non-cash holding snapshot excludes lunar_ask from cash-only backfill.
    _insert_snapshot(
        engine,
        account_id=lunar_ask,
        instrument_id=etf_inst,
        as_of=date(2026, 7, 1),
        market_value=Decimal("5000"),
    )

    _build_valuation_marts()

    assert _fetch_backfill(engine, nordnet_acct) == {}
    assert _fetch_backfill(engine, manual_acct) == {}
    assert _fetch_backfill(engine, lunar_ask) == {}


def test_dominant_offset_survives_uncorroborated_holiday_pending_debit(
    engine: Engine, _truncate: None
) -> None:
    """A dominant offset (>=5 states, >50%) stays anchored through a 1-state pending debit."""
    entity_id = str(uuid.uuid4())
    dominant_acct = str(uuid.uuid4())
    settled_higher_acct = str(uuid.uuid4())
    eur_cash = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Synthetic', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account (id, entity_id, provider, external_id, name, kind, currency) "
                "values (:id, :entity_id, 'gls', :ext, :name, 'checking', 'EUR')"
            ),
            [
                {
                    "id": dominant_acct,
                    "entity_id": entity_id,
                    "ext": "gls-dom",
                    "name": "GLS dominant",
                },
                {
                    "id": settled_higher_acct,
                    "entity_id": entity_id,
                    "ext": "gls-high",
                    "name": "GLS settled higher",
                },
            ],
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency, ticker) "
                "values (:id, 'EUR cash', 'cash', 'EUR', 'CASH:EUR')"
            ),
            {"id": eur_cash},
        )

    _insert_fx(engine, as_of=date(2026, 1, 1), quote_ccy="DKK", rate=Decimal("7.46"))

    # Dominant offset 500 corroborated across 5 distinct balance states (Jul 21..Jul 25),
    # then a booking on Dec 30 with a transient +3 fee offset, then a single-state -100
    # pending debit across Dec 31 and Jan 1 (offset 400 < 500).
    _seed_ledger(
        engine,
        account_id=dominant_acct,
        instrument_id=eur_cash,
        txs=[
            (date(2026, 1, 5), "100"),
            (date(2026, 7, 22), "50"),
            (date(2026, 7, 23), "50"),
            (date(2026, 7, 24), "50"),
            (date(2026, 7, 25), "50"),
            (date(2026, 12, 30), "200"),
        ],
        snaps=[
            (date(2026, 7, 21), "600"),
            (date(2026, 7, 22), "650"),
            (date(2026, 7, 23), "700"),
            (date(2026, 7, 24), "750"),
            (date(2026, 7, 25), "800"),
            (date(2026, 12, 30), "1003"),
            (date(2026, 12, 31), "900"),
            (date(2027, 1, 1), "900"),
        ],
    )

    # Guard: if the latest single-state offset is HIGHER than the 5-state offset (e.g. a
    # long-running pending hold finally settling upward), we MUST still defer!
    _seed_ledger(
        engine,
        account_id=settled_higher_acct,
        instrument_id=eur_cash,
        txs=[
            (date(2026, 1, 5), "100"),
            (date(2026, 7, 22), "50"),
            (date(2026, 7, 23), "50"),
            (date(2026, 7, 24), "50"),
            (date(2026, 7, 25), "50"),
            (date(2026, 12, 30), "-100"),
        ],
        snaps=[
            (date(2026, 7, 21), "500"),
            (date(2026, 7, 22), "550"),
            (date(2026, 7, 23), "600"),
            (date(2026, 7, 24), "650"),
            (date(2026, 7, 25), "700"),
            (date(2026, 12, 31), "700"),
        ],
    )

    _build_valuation_marts()

    assert _fetch_backfill(engine, dominant_acct) == {
        date(2026, 1, 4): Decimal("500.0000"),
        date(2026, 1, 5): Decimal("600.0000"),
    }
    assert _fetch_backfill(engine, settled_higher_acct) == {}
