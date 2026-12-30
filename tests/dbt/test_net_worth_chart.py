"""Regression tests for `mart_net_worth_chart_daily` (ADR-0070)."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import TYPE_CHECKING

import pytest
from sqlalchemy import text

from penge.api import data
from penge.manual.entries import BalanceEntry
from penge.manual.service import record_cash_balance
from tests.dbt.conftest import DB_URL, DBT_AVAILABLE, run_dbt

if TYPE_CHECKING:
    from sqlalchemy.engine import Engine

pytestmark = pytest.mark.skipif(
    DB_URL is None or not DBT_AVAILABLE,
    reason="requires isolated Postgres and dbt",
)


def _build_chart_mart() -> None:
    build = run_dbt(
        "build", "--indirect-selection=cautious", "--select", "+mart_net_worth_chart_daily"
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


def _insert_price(
    engine: Engine,
    *,
    instrument_id: str,
    as_of: date,
    close: Decimal,
    currency: str,
) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "insert into price_history (id, instrument_id, as_of, close, currency, source) "
                "values (:id, :instrument_id, :as_of, :close, :currency, 'synthetic')"
            ),
            {
                "id": str(uuid.uuid4()),
                "instrument_id": instrument_id,
                "as_of": as_of,
                "close": close,
                "currency": currency,
            },
        )


def _fetch_account_chart(engine: Engine, account_id: str) -> dict[date, dict[str, object]]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "select as_of, balance_acct_ccy, balance_eur, balance_dkk, "
                "statement_balance_acct_ccy, statement_balance_eur, statement_balance_dkk, "
                "is_estimated "
                "from analytics_marts.mart_net_worth_chart_daily "
                "where account_id = :account_id "
                "order by as_of"
            ),
            {"account_id": account_id},
        ).mappings()
        return {row["as_of"]: dict(row) for row in rows}


def test_linear_interpolation_hold_and_cash_unchanged(engine: Engine, _truncate: None) -> None:
    entity_id = str(uuid.uuid4())
    property_account = str(uuid.uuid4())
    cash_account = str(uuid.uuid4())
    property_inst = str(uuid.uuid4())
    cash_inst = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Synthetic', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account (id, entity_id, provider, external_id, name, kind, currency) "
                "values "
                "(:prop_id, :entity_id, 'manual', 'prop-1', 'Home', 'real_estate', 'DKK'), "
                "(:cash_id, :entity_id, 'manual', 'cash-1', 'Checking', 'checking', 'DKK')"
            ),
            {
                "prop_id": property_account,
                "cash_id": cash_account,
                "entity_id": entity_id,
            },
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency) values "
                "(:prop_inst, 'Home property', 'real_estate', 'DKK'), "
                "(:cash_inst, 'DKK cash', 'cash', 'DKK')"
            ),
            {"prop_inst": property_inst, "cash_inst": cash_inst},
        )

    _insert_fx(engine, as_of=date(2026, 1, 1), quote_ccy="DKK", rate=Decimal("7.5"))

    # Non-cash property reported on Jan 1 and Jan 5; cash reported through Jan 6
    # so Jan 6 tests holding the last non-cash statement value without extrapolation.
    _insert_snapshot(
        engine,
        account_id=property_account,
        instrument_id=property_inst,
        as_of=date(2026, 1, 1),
        market_value=Decimal("1500"),
    )
    _insert_snapshot(
        engine,
        account_id=property_account,
        instrument_id=property_inst,
        as_of=date(2026, 1, 5),
        market_value=Decimal("2100"),
    )
    _insert_snapshot(
        engine,
        account_id=cash_account,
        instrument_id=cash_inst,
        as_of=date(2026, 1, 1),
        market_value=Decimal("750"),
    )
    _insert_snapshot(
        engine,
        account_id=cash_account,
        instrument_id=cash_inst,
        as_of=date(2026, 1, 3),
        market_value=Decimal("1125"),
    )
    _insert_snapshot(
        engine,
        account_id=cash_account,
        instrument_id=cash_inst,
        as_of=date(2026, 1, 6),
        market_value=Decimal("1125"),
    )

    _build_chart_mart()

    prop_rows = _fetch_account_chart(engine, property_account)
    assert prop_rows[date(2026, 1, 1)]["balance_acct_ccy"] == Decimal("1500.0000")
    assert prop_rows[date(2026, 1, 1)]["is_estimated"] is False

    # Midpoint Jan 3: 1500 + 0.5 * (2100 - 1500) = 1800 DKK = 240 EUR.
    mid = prop_rows[date(2026, 1, 3)]
    assert mid["balance_acct_ccy"] == Decimal("1800.0000")
    assert mid["balance_dkk"] == Decimal("1800.0000")
    assert mid["balance_eur"] == Decimal("240.0000")
    assert mid["statement_balance_acct_ccy"] == Decimal("1500.0000")
    assert mid["statement_balance_eur"] == Decimal("200.0000")
    assert mid["is_estimated"] is True

    # Next anchor Jan 5 and held day Jan 6 must match statement exactly.
    assert prop_rows[date(2026, 1, 5)]["balance_acct_ccy"] == Decimal("2100.0000")
    assert prop_rows[date(2026, 1, 5)]["is_estimated"] is False
    assert prop_rows[date(2026, 1, 6)]["balance_acct_ccy"] == Decimal("2100.0000")
    assert prop_rows[date(2026, 1, 6)]["balance_eur"] == Decimal("280.0000")
    assert prop_rows[date(2026, 1, 6)]["is_estimated"] is False

    # Cash steps stay exact and are never marked estimated.
    cash_rows = _fetch_account_chart(engine, cash_account)
    for day, expected in [
        (date(2026, 1, 1), Decimal("750.0000")),
        (date(2026, 1, 2), Decimal("750.0000")),
        (date(2026, 1, 3), Decimal("1125.0000")),
        (date(2026, 1, 6), Decimal("1125.0000")),
    ]:
        assert cash_rows[day]["balance_acct_ccy"] == expected
        assert cash_rows[day]["statement_balance_acct_ccy"] == expected
        assert cash_rows[day]["is_estimated"] is False


def test_price_adjusted_path_with_residual_fx_and_staleness(
    engine: Engine, _truncate: None
) -> None:
    entity_id = str(uuid.uuid4())
    depot_account = str(uuid.uuid4())
    etf_inst = str(uuid.uuid4())
    stale_inst = str(uuid.uuid4())
    stale_account = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Synthetic', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account (id, entity_id, provider, external_id, name, kind, currency) "
                "values "
                "(:depot, :entity_id, 'nordnet', 'depot-1', 'Depot', 'aktiedepot', 'DKK'), "
                "(:stale, :entity_id, 'nordnet', 'depot-2', 'Stale Depot', 'aktiedepot', 'DKK')"
            ),
            {"depot": depot_account, "stale": stale_account, "entity_id": entity_id},
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency) values "
                "(:etf, 'World ETF', 'security', 'EUR'), "
                "(:stale_inst, 'Stale ETF', 'security', 'DKK')"
            ),
            {"etf": etf_inst, "stale_inst": stale_inst},
        )

    _insert_fx(engine, as_of=date(2026, 1, 1), quote_ccy="DKK", rate=Decimal("7.5"))

    # Priced security in EUR inside a DKK account:
    # V0 = 1000 DKK (Jan 1, P=100 EUR),
    # V1 = 1500 DKK (Jan 5, P=110 EUR -> scaled 1100, residual 400).
    # On Jan 3 (w=0.5, P=120 EUR): 1000 * 120/100 + 0.5 * (1500 - 1100) = 1400 DKK.
    _insert_snapshot(
        engine,
        account_id=depot_account,
        instrument_id=etf_inst,
        as_of=date(2026, 1, 1),
        market_value=Decimal("1000"),
    )
    _insert_snapshot(
        engine,
        account_id=depot_account,
        instrument_id=etf_inst,
        as_of=date(2026, 1, 5),
        market_value=Decimal("1500"),
    )
    _insert_price(
        engine, instrument_id=etf_inst, as_of=date(2026, 1, 1), close=Decimal("100"), currency="EUR"
    )
    _insert_price(
        engine, instrument_id=etf_inst, as_of=date(2026, 1, 3), close=Decimal("120"), currency="EUR"
    )
    _insert_price(
        engine, instrument_id=etf_inst, as_of=date(2026, 1, 5), close=Decimal("110"), currency="EUR"
    )

    # Stale price check: snapshots on Jan 1 (1000) and Jan 21 (2000).
    # Prices only on Jan 1 (100) and Jan 21 (200):
    # - Jan 11 is exactly 10 days after Jan 1 -> uses stale-at-boundary price 100:
    #   1000 * 100/100 + 0.5 * (2000 - 1000 * 200/100) = 1000 DKK (flat because P didn't move yet).
    # - Jan 12 is 11 days after Jan 1 -> price older than 10 days -> falls back to linear:
    #   1000 + 11/20 * (2000 - 1000) = 1550 DKK.
    _insert_snapshot(
        engine,
        account_id=stale_account,
        instrument_id=stale_inst,
        as_of=date(2026, 1, 1),
        market_value=Decimal("1000"),
    )
    _insert_snapshot(
        engine,
        account_id=stale_account,
        instrument_id=stale_inst,
        as_of=date(2026, 1, 21),
        market_value=Decimal("2000"),
    )
    _insert_price(
        engine,
        instrument_id=stale_inst,
        as_of=date(2026, 1, 1),
        close=Decimal("100"),
        currency="DKK",
    )
    _insert_price(
        engine,
        instrument_id=stale_inst,
        as_of=date(2026, 1, 21),
        close=Decimal("200"),
        currency="DKK",
    )

    _build_chart_mart()

    depot_rows = _fetch_account_chart(engine, depot_account)
    assert depot_rows[date(2026, 1, 1)]["balance_acct_ccy"] == Decimal("1000.0000")
    assert depot_rows[date(2026, 1, 1)]["is_estimated"] is False
    assert depot_rows[date(2026, 1, 3)]["balance_acct_ccy"] == Decimal("1400.0000")
    assert depot_rows[date(2026, 1, 3)]["statement_balance_acct_ccy"] == Decimal("1000.0000")
    assert depot_rows[date(2026, 1, 3)]["is_estimated"] is True
    assert depot_rows[date(2026, 1, 5)]["balance_acct_ccy"] == Decimal("1500.0000")
    assert depot_rows[date(2026, 1, 5)]["is_estimated"] is False
    # After last report (Jan 5 -> Jan 21), depot holds at 1500.
    assert depot_rows[date(2026, 1, 21)]["balance_acct_ccy"] == Decimal("1500.0000")
    assert depot_rows[date(2026, 1, 21)]["is_estimated"] is False

    stale_rows = _fetch_account_chart(engine, stale_account)
    assert stale_rows[date(2026, 1, 11)]["balance_acct_ccy"] == Decimal("1000.0000")
    assert stale_rows[date(2026, 1, 11)]["is_estimated"] is False
    assert stale_rows[date(2026, 1, 12)]["balance_acct_ccy"] == Decimal("1550.0000")
    assert stale_rows[date(2026, 1, 12)]["is_estimated"] is True


def test_pfa_manual_to_imported_handover_bridges_smoothly(engine: Engine, _truncate: None) -> None:
    entity_id = str(uuid.uuid4())
    manual_id = str(uuid.uuid4())
    imported_id = str(uuid.uuid4())
    manual_inst = str(uuid.uuid4())
    imported_inst = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Synthetic', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account (id, entity_id, provider, external_id, name, kind, currency) "
                "values "
                "(:manual_id, :entity_id, 'manual', null, "
                "'PFA Livrente 12-345-678', 'livrente', 'DKK'), "
                "(:pfa_id, :entity_id, 'pfa', '12345678:livrente:1', "
                "'PFA Livrente 12345678', 'livrente', 'DKK')"
            ),
            {"manual_id": manual_id, "pfa_id": imported_id, "entity_id": entity_id},
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency, ticker) values "
                "(:manual_inst, 'Manual Pension', 'pension', 'DKK', null), "
                "(:pfa_inst, 'PFA Product', 'fund', 'DKK', 'PFA:PRODUCT:LIVRENTE')"
            ),
            {"manual_inst": manual_inst, "pfa_inst": imported_inst},
        )

    _insert_fx(engine, as_of=date(2026, 1, 1), quote_ccy="DKK", rate=Decimal("7.5"))
    _insert_snapshot(
        engine,
        account_id=manual_id,
        instrument_id=manual_inst,
        as_of=date(2026, 1, 1),
        market_value=Decimal("1000"),
    )
    _insert_snapshot(
        engine,
        account_id=imported_id,
        instrument_id=imported_inst,
        as_of=date(2026, 1, 5),
        market_value=Decimal("1400"),
    )

    _build_chart_mart()

    rows = _fetch_account_chart(engine, imported_id)
    assert rows[date(2026, 1, 1)]["balance_acct_ccy"] == Decimal("1000.0000")
    assert rows[date(2026, 1, 1)]["is_estimated"] is False
    assert rows[date(2026, 1, 3)]["balance_acct_ccy"] == Decimal("1200.0000")
    assert rows[date(2026, 1, 3)]["statement_balance_acct_ccy"] == Decimal("1000.0000")
    assert rows[date(2026, 1, 3)]["is_estimated"] is True
    assert rows[date(2026, 1, 5)]["balance_acct_ccy"] == Decimal("1400.0000")
    assert rows[date(2026, 1, 5)]["is_estimated"] is False


def test_pfa_manual_cash_balance_handover_bridges_smoothly(engine: Engine, _truncate: None) -> None:
    """Manual PFA history created via record_cash_balance uses a cash instrument."""
    record_cash_balance(
        engine,
        BalanceEntry(
            entity="Synthetic",
            account_name="PFA Ratepension 98-765-432",
            currency="DKK",
            as_of=date(2026, 1, 1),
            balance=Decimal("1000"),
        ),
    )
    record_cash_balance(
        engine,
        BalanceEntry(
            entity="Synthetic",
            account_name="Genuine Checking",
            currency="DKK",
            as_of=date(2026, 1, 1),
            balance=Decimal("500"),
        ),
    )
    record_cash_balance(
        engine,
        BalanceEntry(
            entity="Synthetic",
            account_name="Genuine Checking",
            currency="DKK",
            as_of=date(2026, 1, 5),
            balance=Decimal("900"),
        ),
    )

    with engine.begin() as conn:
        owner = conn.scalar(text("select id from entity where name = 'Synthetic'"))
        checking_id = conn.scalar(
            text("select id from account where provider = 'manual' and name = 'Genuine Checking'")
        )
        assert owner is not None
        assert checking_id is not None
        imported_id = conn.scalar(
            text(
                "insert into account (entity_id, provider, external_id, name, kind, currency) "
                "values (:owner, 'pfa', '98765432:ratepension:1', "
                "'PFA Ratepension 98765432', 'ratepension', 'DKK') returning id"
            ),
            {"owner": owner},
        )
        imported_inst = conn.scalar(
            text(
                "insert into instrument (name, kind, currency, ticker) "
                "values ('PFA Ratepension Product', 'fund', 'DKK', 'PFA:PRODUCT:RATEPENSION') "
                "returning id"
            )
        )
        assert imported_id is not None
        assert imported_inst is not None

    _insert_fx(engine, as_of=date(2026, 1, 1), quote_ccy="DKK", rate=Decimal("7.5"))
    _insert_snapshot(
        engine,
        account_id=str(imported_id),
        instrument_id=str(imported_inst),
        as_of=date(2026, 1, 5),
        market_value=Decimal("1400"),
    )

    _build_chart_mart()

    pfa_rows = _fetch_account_chart(engine, str(imported_id))
    assert pfa_rows[date(2026, 1, 1)]["balance_acct_ccy"] == Decimal("1000.0000")
    assert pfa_rows[date(2026, 1, 1)]["is_estimated"] is False
    assert pfa_rows[date(2026, 1, 3)]["balance_acct_ccy"] == Decimal("1200.0000")
    assert pfa_rows[date(2026, 1, 3)]["statement_balance_acct_ccy"] == Decimal("1000.0000")
    assert pfa_rows[date(2026, 1, 3)]["is_estimated"] is True
    assert pfa_rows[date(2026, 1, 5)]["balance_acct_ccy"] == Decimal("1400.0000")
    assert pfa_rows[date(2026, 1, 5)]["is_estimated"] is False

    # Genuine cash account still steps without smoothing.
    cash_rows = _fetch_account_chart(engine, str(checking_id))
    assert cash_rows[date(2026, 1, 3)]["balance_acct_ccy"] == Decimal("500.0000")
    assert cash_rows[date(2026, 1, 3)]["is_estimated"] is False


def test_pfa_handover_with_priced_imported_fund_interpolates_smoothly(
    engine: Engine, _truncate: None
) -> None:
    """PFA handover still smooths even when the imported fund has a price row."""
    record_cash_balance(
        engine,
        BalanceEntry(
            entity="Synthetic",
            account_name="PFA Livrente 55-443-322",
            currency="DKK",
            as_of=date(2026, 1, 1),
            balance=Decimal("1000"),
        ),
    )

    with engine.begin() as conn:
        owner = conn.scalar(text("select id from entity where name = 'Synthetic'"))
        assert owner is not None
        imported_id = conn.scalar(
            text(
                "insert into account (entity_id, provider, external_id, name, kind, currency) "
                "values (:owner, 'pfa', '55443322:livrente:1', "
                "'PFA Livrente 55443322', 'livrente', 'DKK') returning id"
            ),
            {"owner": owner},
        )
        imported_inst = conn.scalar(
            text(
                "insert into instrument (name, kind, currency, ticker) "
                "values ('PFA Priced Fund', 'fund', 'DKK', 'PFA:PRODUCT:LIVRENTE') "
                "returning id"
            )
        )
        assert imported_id is not None
        assert imported_inst is not None

    _insert_fx(engine, as_of=date(2026, 1, 1), quote_ccy="DKK", rate=Decimal("7.5"))
    _insert_snapshot(
        engine,
        account_id=str(imported_id),
        instrument_id=str(imported_inst),
        as_of=date(2026, 1, 5),
        market_value=Decimal("1400"),
    )
    # Even a single stale price row makes the imported fund a priced component.
    _insert_price(
        engine,
        instrument_id=str(imported_inst),
        as_of=date(2025, 6, 1),
        close=Decimal("100"),
        currency="DKK",
    )

    _build_chart_mart()

    rows = _fetch_account_chart(engine, str(imported_id))
    assert rows[date(2026, 1, 1)]["balance_acct_ccy"] == Decimal("1000.0000")
    assert rows[date(2026, 1, 1)]["is_estimated"] is False
    assert rows[date(2026, 1, 3)]["balance_acct_ccy"] == Decimal("1200.0000")
    assert rows[date(2026, 1, 3)]["statement_balance_acct_ccy"] == Decimal("1000.0000")
    assert rows[date(2026, 1, 3)]["is_estimated"] is True
    assert rows[date(2026, 1, 5)]["balance_acct_ccy"] == Decimal("1400.0000")
    assert rows[date(2026, 1, 5)]["is_estimated"] is False


def test_offsetting_component_moves_are_not_marked_estimated(
    engine: Engine, _truncate: None
) -> None:
    """Two priced components moving equally in opposite directions leave the account unchanged."""
    entity_id = str(uuid.uuid4())
    depot_id = str(uuid.uuid4())
    inst_a = str(uuid.uuid4())
    inst_b = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Synthetic', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account (id, entity_id, provider, external_id, name, kind, currency) "
                "values (:id, :entity_id, 'nordnet', 'offset-1', "
                "'Offset Depot', 'aktiedepot', 'DKK')"
            ),
            {"id": depot_id, "entity_id": entity_id},
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency) values "
                "(:a, 'Fund A', 'security', 'DKK'), "
                "(:b, 'Fund B', 'security', 'DKK')"
            ),
            {"a": inst_a, "b": inst_b},
        )

    _insert_fx(engine, as_of=date(2026, 1, 1), quote_ccy="DKK", rate=Decimal("7.5"))
    # Total is 300 on both Jan 1 and Jan 5, and 150 + 150 = 300 at the midpoint Jan 3.
    _insert_snapshot(
        engine,
        account_id=depot_id,
        instrument_id=inst_a,
        as_of=date(2026, 1, 1),
        market_value=Decimal("100"),
    )
    _insert_snapshot(
        engine,
        account_id=depot_id,
        instrument_id=inst_b,
        as_of=date(2026, 1, 1),
        market_value=Decimal("200"),
    )
    _insert_snapshot(
        engine,
        account_id=depot_id,
        instrument_id=inst_a,
        as_of=date(2026, 1, 5),
        market_value=Decimal("200"),
    )
    _insert_snapshot(
        engine,
        account_id=depot_id,
        instrument_id=inst_b,
        as_of=date(2026, 1, 5),
        market_value=Decimal("100"),
    )
    # Give both instruments a stale price row so they become separate components.
    _insert_price(
        engine, instrument_id=inst_a, as_of=date(2025, 6, 1), close=Decimal("10"), currency="DKK"
    )
    _insert_price(
        engine, instrument_id=inst_b, as_of=date(2025, 6, 1), close=Decimal("10"), currency="DKK"
    )

    _build_chart_mart()

    rows = _fetch_account_chart(engine, depot_id)
    mid = rows[date(2026, 1, 3)]
    assert mid["balance_acct_ccy"] == Decimal("300.0000")
    assert mid["statement_balance_acct_ccy"] == Decimal("300.0000")
    assert mid["is_estimated"] is False


def test_api_data_queries_chart_valuation_and_completeness(
    engine: Engine, _truncate: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    entity_id = str(uuid.uuid4())
    dkk_account = str(uuid.uuid4())
    eur_account = str(uuid.uuid4())
    fund_inst = str(uuid.uuid4())
    cash_inst = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Synthetic', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account (id, entity_id, provider, external_id, name, kind, currency) "
                "values "
                "(:dkk_id, :entity_id, 'nordnet', 'dkk-1', 'Depot', 'aktiedepot', 'DKK'), "
                "(:eur_id, :entity_id, 'manual', 'eur-1', 'Cash', 'checking', 'EUR')"
            ),
            {"dkk_id": dkk_account, "eur_id": eur_account, "entity_id": entity_id},
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency) values "
                "(:fund, 'Fund', 'security', 'DKK'), "
                "(:cash, 'EUR cash', 'cash', 'EUR')"
            ),
            {"fund": fund_inst, "cash": cash_inst},
        )

    # FX starts on Jan 2 -> Jan 1 has missing EUR conversion for the DKK account.
    _insert_fx(engine, as_of=date(2026, 1, 2), quote_ccy="DKK", rate=Decimal("7.5"))
    _insert_snapshot(
        engine,
        account_id=eur_account,
        instrument_id=cash_inst,
        as_of=date(2026, 1, 1),
        market_value=Decimal("100"),
    )
    _insert_snapshot(
        engine,
        account_id=dkk_account,
        instrument_id=fund_inst,
        as_of=date(2026, 1, 1),
        market_value=Decimal("750"),
    )
    _insert_snapshot(
        engine,
        account_id=dkk_account,
        instrument_id=fund_inst,
        as_of=date(2026, 1, 3),
        market_value=Decimal("1050"),
    )

    # Use `dbt run` because Jan 1 intentionally omits FX to test incomplete totals
    # (which `mart_net_worth_daily__no_fx_gaps` rightly rejects during `dbt build`).
    run = run_dbt("run", "--select", "+mart_net_worth_chart_daily")
    assert run.returncode == 0, run.stdout + run.stderr
    monkeypatch.setattr(data, "get_engine", lambda: engine)

    acct_rows, acct_count = data.fetch_net_worth(
        since=date(2026, 1, 1),
        until=date(2026, 1, 3),
        account_id=dkk_account,
        entity_id=None,
        limit=10,
        offset=0,
        valuation="chart",
    )
    assert acct_count == 3
    assert acct_rows[1]["balance_acct_ccy"] == Decimal("900.0000")
    assert acct_rows[1]["statement_balance_acct_ccy"] == Decimal("750.0000")
    assert acct_rows[1]["estimated"] is True

    total_rows, total_count = data.fetch_net_worth_total(
        since=date(2026, 1, 1),
        until=date(2026, 1, 3),
        account_id=None,
        entity_id=None,
        limit=10,
        offset=0,
        require_complete_eur=True,
        valuation="chart",
    )
    assert total_count == 3
    # Jan 1 missing FX -> both chart and statement EUR totals are unavailable.
    assert total_rows[0]["balance_eur"] is None
    assert total_rows[0]["statement_balance_eur"] is None
    assert total_rows[0]["estimated"] is False
    # Jan 2 midpoint: EUR 100 + DKK 900/7.5 = 220 EUR chart vs 100 + 750/7.5 = 200 EUR statement.
    assert total_rows[1]["balance_eur"] == Decimal("220.0000")
    assert total_rows[1]["statement_balance_eur"] == Decimal("200.0000")
    assert total_rows[1]["estimated"] is True
    # Jan 3 report date: exact match.
    assert total_rows[2]["balance_eur"] == Decimal("240.0000")
    assert total_rows[2]["statement_balance_eur"] == Decimal("240.0000")
    assert total_rows[2]["estimated"] is False


def _insert_verified_transfer_tx(
    engine: Engine,
    *,
    account_id: str,
    instrument_id: str,
    tx_date: date,
    amount: Decimal,
    currency: str,
    kind: str | None = None,
    classify: bool = True,
) -> str:
    tx_id = str(uuid.uuid4())
    tx_kind = kind or ("deposit" if amount > 0 else "withdrawal")
    ts = datetime(tx_date.year, tx_date.month, tx_date.day, tzinfo=UTC)
    with engine.begin() as conn:
        conn.execute(
            text(
                "insert into transaction "
                "(id, account_id, instrument_id, ts, value_date, kind, amount, external_id) "
                "values (:id, :acct, :inst, :ts, :vd, :kind, :amt, :ext)"
            ),
            {
                "id": tx_id,
                "acct": account_id,
                "inst": instrument_id,
                "ts": ts,
                "vd": tx_date,
                "kind": tx_kind,
                "amt": amount,
                "ext": f"ext-{tx_id}",
            },
        )
        if classify:
            conn.execute(
                text(
                    "insert into household_classification "
                    "(transaction_id, treatment, review_state, identity_confirmed, provenance, "
                    "revision, source_amount, source_currency, source_ts, source_counterparty, "
                    "source_kind, explanation) "
                    "values (:id, 'transfer', 'classified', false, 'manual', "
                    "1, :amt, :ccy, :ts, null, :kind, 'Verified transfer')"
                ),
                {
                    "id": tx_id,
                    "amt": amount,
                    "ccy": currency,
                    "ts": ts,
                    "kind": tx_kind,
                },
            )
    return tx_id


def _link_transfer(engine: Engine, src_id: str, dst_id: str) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "insert into household_transaction_link "
                "(transaction_id, related_transaction_id, kind) "
                "values (:src, :dst, 'transfer')"
            ),
            {"src": src_id, "dst": dst_id},
        )


def _fetch_total_chart(engine: Engine) -> dict[date, tuple[Decimal, Decimal, bool]]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "select as_of, sum(balance_eur), sum(statement_balance_eur), "
                "bool_or(is_estimated) "
                "from analytics_marts.mart_net_worth_chart_daily "
                "group by as_of order by as_of"
            )
        ).all()
        return {row[0]: (row[1], row[2], bool(row[3])) for row in rows}


def test_verified_split_transfer_and_pending_hold_bridge_chart_dip(
    engine: Engine, _truncate: None
) -> None:
    """Split debits, excess return, and a Sunday pending hold leave chart flat (ADR-0072)."""
    entity_id = str(uuid.uuid4())
    ebank_acct = str(uuid.uuid4())
    wise_acct = str(uuid.uuid4())
    eur_cash = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Synthetic', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account (id, entity_id, provider, external_id, name, kind, currency) "
                "values "
                "(:eb, :ent, 'ebank', 'eb-1', 'EBank', 'savings', 'EUR'), "
                "(:wi, :ent, 'wise', 'wi-1', 'Wise (EUR)', 'checking', 'EUR')"
            ),
            {"eb": ebank_acct, "wi": wise_acct, "ent": entity_id},
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency) "
                "values (:inst, 'EUR cash', 'cash', 'EUR')"
            ),
            {"inst": eur_cash},
        )

    _insert_fx(engine, as_of=date(2026, 10, 1), quote_ccy="DKK", rate=Decimal("7.46"))

    # Oct 10: EBank 66k, Wise 0. Oct 11: EBank pending hold -> 36k.
    # Oct 12: EBank books -30k & -30k -> 6k. Oct 13: Wise +40k, EBank +20k excess -> 26k + 40k.
    for day, eb_val, wi_val in (
        (date(2026, 10, 10), Decimal("66000"), Decimal("0")),
        (date(2026, 10, 11), Decimal("36000"), Decimal("0")),
        (date(2026, 10, 12), Decimal("6000"), Decimal("0")),
        (date(2026, 10, 13), Decimal("26000"), Decimal("40000")),
    ):
        _insert_snapshot(
            engine, account_id=ebank_acct, instrument_id=eur_cash, as_of=day, market_value=eb_val
        )
        _insert_snapshot(
            engine, account_id=wise_acct, instrument_id=eur_cash, as_of=day, market_value=wi_val
        )

    eb_out_1 = _insert_verified_transfer_tx(
        engine,
        account_id=ebank_acct,
        instrument_id=eur_cash,
        tx_date=date(2026, 10, 12),
        amount=Decimal("-30000"),
        currency="EUR",
    )
    eb_out_2 = _insert_verified_transfer_tx(
        engine,
        account_id=ebank_acct,
        instrument_id=eur_cash,
        tx_date=date(2026, 10, 12),
        amount=Decimal("-30000"),
        currency="EUR",
    )
    wise_in = _insert_verified_transfer_tx(
        engine,
        account_id=wise_acct,
        instrument_id=eur_cash,
        tx_date=date(2026, 10, 13),
        amount=Decimal("40000"),
        currency="EUR",
    )
    eb_excess = _insert_verified_transfer_tx(
        engine,
        account_id=ebank_acct,
        instrument_id=eur_cash,
        tx_date=date(2026, 10, 13),
        amount=Decimal("20000"),
        currency="EUR",
    )
    _link_transfer(engine, eb_out_1, wise_in)
    _link_transfer(engine, eb_out_2, wise_in)
    _link_transfer(engine, eb_excess, eb_out_2)

    _build_chart_mart()
    totals = _fetch_total_chart(engine)

    # Statement totals preserve the raw dip (66k -> 36k -> 6k -> 66k); chart stays flat at 66k.
    assert totals[date(2026, 10, 10)] == (Decimal("66000.0000"), Decimal("66000.0000"), False)
    assert totals[date(2026, 10, 11)] == (Decimal("66000.0000"), Decimal("36000.0000"), True)
    assert totals[date(2026, 10, 12)] == (Decimal("66000.0000"), Decimal("6000.0000"), True)
    assert totals[date(2026, 10, 13)] == (Decimal("66000.0000"), Decimal("66000.0000"), False)


def test_verified_cross_currency_early_credit_and_window_cap(
    engine: Engine, _truncate: None
) -> None:
    """Bridges cross-currency FX lag, removes lag=-1d spikes, ignores >10d links."""
    entity_id = str(uuid.uuid4())
    eur_acct = str(uuid.uuid4())
    dkk_acct = str(uuid.uuid4())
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
                "values "
                "(:eur, :ent, 'wise', 'wi-eur', 'Wise (EUR)', 'checking', 'EUR'), "
                "(:dkk, :ent, 'lunar', 'lu-dkk', 'Lunar', 'checking', 'DKK')"
            ),
            {"eur": eur_acct, "dkk": dkk_acct, "ent": entity_id},
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency) values "
                "(:eur_i, 'EUR cash', 'cash', 'EUR'), "
                "(:dkk_i, 'DKK cash', 'cash', 'DKK')"
            ),
            {"eur_i": eur_cash, "dkk_i": dkk_cash},
        )

    _insert_fx(engine, as_of=date(2026, 11, 1), quote_ccy="DKK", rate=Decimal("7.5"))

    # Case 1 (Nov 1-3): Cross-currency EUR -> DKK transfer with 2-day lag (1000 EUR -> 7500 DKK).
    # Case 2 (Nov 5-6): Early credit lag=-1d (+750 DKK Nov 5 before -100 EUR Nov 6).
    # Case 3 (Nov 10 -> Nov 25): 15-day gap (>10d window) must NOT be bridged.
    for day, eur_val, dkk_val in (
        (date(2026, 11, 1), Decimal("1000"), Decimal("0")),
        (date(2026, 11, 2), Decimal("1000"), Decimal("0")),
        (date(2026, 11, 3), Decimal("1000"), Decimal("7500")),
        (date(2026, 11, 5), Decimal("1000"), Decimal("8250")),
        (date(2026, 11, 6), Decimal("900"), Decimal("8250")),
        (date(2026, 11, 10), Decimal("700"), Decimal("8250")),
        (date(2026, 11, 25), Decimal("700"), Decimal("9750")),
    ):
        _insert_snapshot(
            engine, account_id=eur_acct, instrument_id=eur_cash, as_of=day, market_value=eur_val
        )
        _insert_snapshot(
            engine, account_id=dkk_acct, instrument_id=dkk_cash, as_of=day, market_value=dkk_val
        )

    fx_out = _insert_verified_transfer_tx(
        engine,
        account_id=eur_acct,
        instrument_id=eur_cash,
        tx_date=date(2026, 11, 1),
        amount=Decimal("-1000"),
        currency="EUR",
    )
    fx_in = _insert_verified_transfer_tx(
        engine,
        account_id=dkk_acct,
        instrument_id=dkk_cash,
        tx_date=date(2026, 11, 3),
        amount=Decimal("7500"),
        currency="DKK",
    )
    _link_transfer(engine, fx_out, fx_in)

    early_in = _insert_verified_transfer_tx(
        engine,
        account_id=dkk_acct,
        instrument_id=dkk_cash,
        tx_date=date(2026, 11, 5),
        amount=Decimal("750"),
        currency="DKK",
    )
    late_out = _insert_verified_transfer_tx(
        engine,
        account_id=eur_acct,
        instrument_id=eur_cash,
        tx_date=date(2026, 11, 6),
        amount=Decimal("-100"),
        currency="EUR",
    )
    _link_transfer(engine, late_out, early_in)

    stale_out = _insert_verified_transfer_tx(
        engine,
        account_id=eur_acct,
        instrument_id=eur_cash,
        tx_date=date(2026, 11, 10),
        amount=Decimal("-200"),
        currency="EUR",
    )
    stale_in = _insert_verified_transfer_tx(
        engine,
        account_id=dkk_acct,
        instrument_id=dkk_cash,
        tx_date=date(2026, 11, 25),
        amount=Decimal("1500"),
        currency="DKK",
    )
    _link_transfer(engine, stale_out, stale_in)

    _build_chart_mart()
    totals = _fetch_total_chart(engine)

    # Nov 1-2: bridged +1000 EUR -> 2000 EUR chart vs 1000 EUR statement; Nov 3 exact 2000 EUR.
    assert totals[date(2026, 11, 1)] == (Decimal("2000.0000"), Decimal("1000.0000"), True)
    assert totals[date(2026, 11, 2)] == (Decimal("2000.0000"), Decimal("1000.0000"), True)
    assert totals[date(2026, 11, 3)] == (Decimal("2000.0000"), Decimal("2000.0000"), False)
    # Nov 5 early credit: -100 EUR offset removes the 2100 EUR spike -> flat 2000 EUR.
    assert totals[date(2026, 11, 5)] == (Decimal("2000.0000"), Decimal("2100.0000"), True)
    assert totals[date(2026, 11, 6)] == (Decimal("2000.0000"), Decimal("2000.0000"), False)
    # Nov 10 (>10d window): NOT bridged, keeps exact statement value 1800 EUR.
    assert totals[date(2026, 11, 10)] == (Decimal("1800.0000"), Decimal("1800.0000"), False)
