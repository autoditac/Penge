"""Regression test for issue #282: zero/negative ``return_factor`` on
near-zero valuations in ``mart_returns_daily``.

Seeds two synthetic scenarios that reproduce the production repro data
exactly (a spurious ``-0.002``-style negative factor and a spurious
``0.0`` factor), builds the mart's dependency chain for real against a
throwaway Postgres schema, and asserts:

  * ``dbt build``/``dbt test`` succeed (the previously-failing
    ``mart_returns_daily__factor_positive`` data test passes), and
  * the specific days that used to produce 0/negative factors now
    produce NULL, while an adjacent normal day still produces a real
    factor (guarding against a fix that nulls everything out).

All data is synthetic; no real account, security, or balance data.
"""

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

# A ``pytestmark`` assigned in conftest.py only applies to tests defined
# in that same file, not to sibling test modules in the package -- so the
# real skip guard has to live here too (see tests/dbt/conftest.py).
pytestmark = pytest.mark.skipif(
    DB_URL is None or not DBT_AVAILABLE,
    reason=(
        "requires a test database (PENGE_TEST_DATABASE_URL/DATABASE_URL) and "
        "a working `dbt` executable on PATH -- run via "
        "`uv run --group db --group dbt --group dev pytest tests/dbt`"
    ),
)

_ENTITY_ID = str(uuid.uuid4())
_ACCOUNT_CASH_ID = str(uuid.uuid4())
_ACCOUNT_FUND_ID = str(uuid.uuid4())
_INSTRUMENT_CASH_ID = str(uuid.uuid4())
_INSTRUMENT_FUND_ID = str(uuid.uuid4())


def _seed(engine: Engine) -> None:
    """Insert two synthetic scenarios that reproduce issue #282.

    Scenario A (account scope, negative factor): a checking account's
    cash balance is snapshotted at -20 on 2026-01-02 with no same-day
    transaction (e.g. a bank-side fee/overdraft the source captured
    only as a revised balance) — begin_mv (30) + net_flow (0) stays
    positive while end_mv goes negative, the exact shape of the
    production ``-0.0020419866``-style violations.

    Scenario B (asset_class scope, zero factor): a fund position is
    bought for 100 and fully sold the next day for only 80 (a
    mark-to-market loss realised on exit) — begin_mv (100) + net_flow
    (-80) stays positive (20) while end_mv drops to exactly 0, the
    exact shape of the production ``0.0`` violations.
    """
    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Test household', 'person')"),
            {"id": _ENTITY_ID},
        )
        conn.execute(
            text(
                "insert into account (id, entity_id, provider, external_id, name, kind, currency) "
                "values (:id, :entity_id, 'synthetic', :ext, :name, :kind, 'EUR')"
            ),
            [
                {
                    "id": _ACCOUNT_CASH_ID,
                    "entity_id": _ENTITY_ID,
                    "ext": "acct-cash",
                    "name": "Test checking",
                    "kind": "checking",
                },
                {
                    "id": _ACCOUNT_FUND_ID,
                    "entity_id": _ENTITY_ID,
                    "ext": "acct-fund",
                    "name": "Test brokerage",
                    "kind": "brokerage",
                },
            ],
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency) "
                "values (:id, :name, :kind, 'EUR')"
            ),
            [
                {"id": _INSTRUMENT_CASH_ID, "name": "EUR cash", "kind": "cash"},
                {"id": _INSTRUMENT_FUND_ID, "name": "Test fund", "kind": "fund"},
            ],
        )
        conn.execute(
            text(
                "insert into fx_rate (id, as_of, base_ccy, quote_ccy, rate) "
                "values (:id, :d, 'EUR', 'DKK', 7.46)"
            ),
            {"id": str(uuid.uuid4()), "d": date(2025, 12, 1)},
        )

        # Scenario A: cash account, negative revaluation with no flow.
        conn.execute(
            text(
                "insert into holding_snapshot "
                "(id, account_id, instrument_id, as_of, quantity, market_value) "
                "values (:id, :account_id, :instrument_id, :as_of, 1, :mv)"
            ),
            [
                {
                    "id": str(uuid.uuid4()),
                    "account_id": _ACCOUNT_CASH_ID,
                    "instrument_id": _INSTRUMENT_CASH_ID,
                    "as_of": date(2026, 1, 1),
                    "mv": 30,
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": _ACCOUNT_CASH_ID,
                    "instrument_id": _INSTRUMENT_CASH_ID,
                    "as_of": date(2026, 1, 2),
                    "mv": -20,
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": _ACCOUNT_CASH_ID,
                    "instrument_id": _INSTRUMENT_CASH_ID,
                    "as_of": date(2026, 1, 3),
                    "mv": 50,
                },
            ],
        )
        conn.execute(
            text(
                'insert into "transaction" '
                "(id, account_id, instrument_id, ts, value_date, kind, amount) "
                "values (:id, :account_id, :instrument_id, :ts, :value_date, :kind, :amount)"
            ),
            [
                {
                    "id": str(uuid.uuid4()),
                    "account_id": _ACCOUNT_CASH_ID,
                    "instrument_id": None,
                    "ts": "2026-01-01T10:00:00+00:00",
                    "value_date": date(2026, 1, 1),
                    "kind": "deposit",
                    "amount": 30,
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": _ACCOUNT_CASH_ID,
                    "instrument_id": None,
                    "ts": "2026-01-03T10:00:00+00:00",
                    "value_date": date(2026, 1, 3),
                    "kind": "deposit",
                    "amount": 70,
                },
            ],
        )

        # Scenario B: fund account, full liquidation at a loss.
        # A cash snapshot (always 0) makes 'cash' the account's
        # attribution class, so the fund's own buy/sell flows are not
        # double-counted into the 'fund' asset-class scope.
        conn.execute(
            text(
                "insert into holding_snapshot "
                "(id, account_id, instrument_id, as_of, quantity, market_value) "
                "values (:id, :account_id, :instrument_id, :as_of, :qty, :mv)"
            ),
            [
                {
                    "id": str(uuid.uuid4()),
                    "account_id": _ACCOUNT_FUND_ID,
                    "instrument_id": _INSTRUMENT_CASH_ID,
                    "as_of": date(2026, 2, 1),
                    "qty": 0,
                    "mv": 0,
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": _ACCOUNT_FUND_ID,
                    "instrument_id": _INSTRUMENT_CASH_ID,
                    "as_of": date(2026, 2, 2),
                    "qty": 0,
                    "mv": 80,
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": _ACCOUNT_FUND_ID,
                    "instrument_id": _INSTRUMENT_FUND_ID,
                    "as_of": date(2026, 2, 1),
                    "qty": 10,
                    "mv": 100,
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": _ACCOUNT_FUND_ID,
                    "instrument_id": _INSTRUMENT_FUND_ID,
                    "as_of": date(2026, 2, 2),
                    "qty": 0,
                    "mv": 0,
                },
            ],
        )
        conn.execute(
            text(
                'insert into "transaction" '
                "(id, account_id, instrument_id, ts, value_date, kind, amount) "
                "values (:id, :account_id, :instrument_id, :ts, :value_date, :kind, :amount)"
            ),
            [
                {
                    "id": str(uuid.uuid4()),
                    "account_id": _ACCOUNT_FUND_ID,
                    "instrument_id": _INSTRUMENT_FUND_ID,
                    "ts": "2026-02-01T10:00:00+00:00",
                    "value_date": date(2026, 2, 1),
                    "kind": "buy",
                    "amount": -100,
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": _ACCOUNT_FUND_ID,
                    "instrument_id": _INSTRUMENT_FUND_ID,
                    "ts": "2026-02-02T10:00:00+00:00",
                    "value_date": date(2026, 2, 2),
                    "kind": "sell",
                    "amount": 80,
                },
            ],
        )


def test_mart_returns_daily_nulls_non_positive_end_mv(engine: Engine, _truncate: None) -> None:
    """Zero/near-zero end-of-day values null the factor instead of tripping the guard test."""
    _seed(engine)

    build = run_dbt("build", "--select", "+mart_position_value_daily+", "+mart_cashflow_daily")
    assert build.returncode == 0, build.stdout + build.stderr

    with engine.begin() as conn:
        rows = conn.execute(
            text(
                "select scope, scope_key, as_of, return_factor_eur, return_factor_dkk "
                "from analytics_marts.mart_returns_daily "
                "where (scope = 'account' and scope_key = :acct) "
                "or (scope = 'asset_class' and scope_key = 'fund') "
                "order by scope, as_of"
            ),
            {"acct": _ACCOUNT_CASH_ID},
        ).all()

    by_day = {(r.scope, r.as_of): r for r in rows}

    negative_day = by_day[("account", date(2026, 1, 2))]
    assert negative_day.return_factor_eur is None
    assert negative_day.return_factor_dkk is None

    recovered_day = by_day[("account", date(2026, 1, 3))]
    assert recovered_day.return_factor_eur == 1
    assert recovered_day.return_factor_dkk == 1

    liquidation_day = by_day[("asset_class", date(2026, 2, 2))]
    assert liquidation_day.return_factor_eur is None
    assert liquidation_day.return_factor_dkk is None

    funding_day = by_day[("asset_class", date(2026, 2, 1))]
    assert funding_day.return_factor_eur == 1
    assert funding_day.return_factor_dkk == 1


def test_pfa_product_balances_have_unavailable_returns(engine: Engine, _truncate: None) -> None:
    """Product totals stay in net worth but do not imply product-level cash flows."""
    entity_id = str(uuid.uuid4())
    account_id = str(uuid.uuid4())
    instrument_id = str(uuid.uuid4())
    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'PFA test', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account "
                "(id, entity_id, provider, external_id, name, kind, currency) "
                "values (:id, :entity_id, 'pfa', '12345678:ratepension:1', "
                "'PFA ratepension', 'ratepension', 'DKK')"
            ),
            {"id": account_id, "entity_id": entity_id},
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency, ticker) "
                "values (:id, 'PFA ratepension total', 'fund', 'DKK', "
                "'PFA:PRODUCT:RATEPENSION')"
            ),
            {"id": instrument_id},
        )
        conn.execute(
            text(
                "insert into fx_rate (id, as_of, base_ccy, quote_ccy, rate) "
                "values (:id, '2025-01-01', 'EUR', 'DKK', 7.46)"
            ),
            {"id": str(uuid.uuid4())},
        )
        conn.execute(
            text(
                "insert into holding_snapshot "
                "(id, account_id, instrument_id, as_of, quantity, market_value) "
                "values (:id, :account_id, :instrument_id, :as_of, 1, :market_value)"
            ),
            [
                {
                    "id": str(uuid.uuid4()),
                    "account_id": account_id,
                    "instrument_id": instrument_id,
                    "as_of": date(2025, 1, 1),
                    "market_value": Decimal("800"),
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": account_id,
                    "instrument_id": instrument_id,
                    "as_of": date(2025, 1, 2),
                    "market_value": Decimal("1000"),
                },
            ],
        )

    build = run_dbt("build", "--select", "+mart_position_value_daily+", "+mart_cashflow_daily")
    assert build.returncode == 0, build.stdout + build.stderr

    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "select scope, scope_key, as_of, return_factor_eur, return_factor_dkk "
                "from analytics_marts.mart_returns_daily "
                "where as_of = '2025-01-02' "
                "and (scope = 'account' and scope_key = :account_id "
                "or scope = 'asset_class' and scope_key = 'fund' "
                "or scope = 'household')"
            ),
            {"account_id": account_id},
        ).all()

    assert {(row.scope, row.scope_key) for row in rows} == {
        ("account", account_id),
        ("asset_class", "fund"),
        ("household", "household"),
    }
    assert all(row.return_factor_eur is None and row.return_factor_dkk is None for row in rows)


def test_adr0077_onboarding_transfers_and_sparse_snapshot_flows(
    engine: Engine, _truncate: None
) -> None:
    """ADR-0077 regression: non-bank onboarding capital, verified in-transit holds,
    and sparse brokerage snapshot flow alignment produce accurate returns."""
    entity_id = str(uuid.uuid4())
    house_acct = str(uuid.uuid4())
    ebank_acct = str(uuid.uuid4())
    wise_acct = str(uuid.uuid4())
    broker_acct = str(uuid.uuid4())

    house_inst = str(uuid.uuid4())
    eur_cash = str(uuid.uuid4())
    sec_inst = str(uuid.uuid4())

    tx_ebank_out = str(uuid.uuid4())
    tx_wise_in = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'ADR-0077', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account "
                "(id, entity_id, provider, external_id, name, kind, currency) "
                "values (:id, :entity_id, :provider, :ext, :name, :kind, 'EUR')"
            ),
            [
                {
                    "id": house_acct,
                    "entity_id": entity_id,
                    "provider": "manual",
                    "ext": "house-1",
                    "name": "Primary home",
                    "kind": "real_estate",
                },
                {
                    "id": ebank_acct,
                    "entity_id": entity_id,
                    "provider": "ebank",
                    "ext": "ebank-1",
                    "name": "Bank A",
                    "kind": "checking",
                },
                {
                    "id": wise_acct,
                    "entity_id": entity_id,
                    "provider": "wise",
                    "ext": "wise-1",
                    "name": "Bank B",
                    "kind": "checking",
                },
                {
                    "id": broker_acct,
                    "entity_id": entity_id,
                    "provider": "nordnet",
                    "ext": "nordnet-1",
                    "name": "Broker",
                    "kind": "aktiedepot",
                },
            ],
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency) "
                "values (:id, :name, :kind, 'EUR')"
            ),
            [
                {"id": house_inst, "name": "Home", "kind": "real_estate"},
                {"id": eur_cash, "name": "EUR cash", "kind": "cash"},
                {"id": sec_inst, "name": "Global ETF", "kind": "security"},
            ],
        )
        conn.execute(
            text(
                "insert into fx_rate (id, as_of, base_ccy, quote_ccy, rate) "
                "values (:id, '2025-12-01', 'EUR', 'DKK', 7.46)"
            ),
            {"id": str(uuid.uuid4())},
        )

        # 1. House starts on 2025-12-30 at 1000 EUR; Broker onboards on 2025-12-31
        #    with 500 EUR security + 0 EUR cash and no same-day funding flow.
        # 2. Sparse brokerage buy (+200 EUR) on 2026-01-05 between 2025-12-31 (500)
        #    and 2026-01-10 (770 -> +10% return on 700 capital).
        # 3. Verified own-account transfer: Bank A has 1000 EUR on Jan 10, drops to
        #    700 EUR on Jan 11 (Sunday pre-booking hold), books -300 EUR on Jan 12,
        #    and Bank B receives +300 EUR on Jan 13 (from 10 -> 310).
        conn.execute(
            text(
                "insert into holding_snapshot "
                "(id, account_id, instrument_id, as_of, quantity, market_value) "
                "values (:id, :account_id, :instrument_id, :as_of, 1, :mv)"
            ),
            [
                {
                    "id": str(uuid.uuid4()),
                    "account_id": house_acct,
                    "instrument_id": house_inst,
                    "as_of": date(2025, 12, 30),
                    "mv": Decimal("1000"),
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": broker_acct,
                    "instrument_id": sec_inst,
                    "as_of": date(2025, 12, 31),
                    "mv": Decimal("500"),
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": broker_acct,
                    "instrument_id": eur_cash,
                    "as_of": date(2025, 12, 31),
                    "mv": Decimal("0"),
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": broker_acct,
                    "instrument_id": sec_inst,
                    "as_of": date(2026, 1, 10),
                    "mv": Decimal("770"),
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": ebank_acct,
                    "instrument_id": eur_cash,
                    "as_of": date(2026, 1, 10),
                    "mv": Decimal("1000"),
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": ebank_acct,
                    "instrument_id": eur_cash,
                    "as_of": date(2026, 1, 11),
                    "mv": Decimal("700"),
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": ebank_acct,
                    "instrument_id": eur_cash,
                    "as_of": date(2026, 1, 12),
                    "mv": Decimal("700"),
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": ebank_acct,
                    "instrument_id": eur_cash,
                    "as_of": date(2026, 1, 13),
                    "mv": Decimal("700"),
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": wise_acct,
                    "instrument_id": eur_cash,
                    "as_of": date(2026, 1, 10),
                    "mv": Decimal("10"),
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": wise_acct,
                    "instrument_id": eur_cash,
                    "as_of": date(2026, 1, 13),
                    "mv": Decimal("310"),
                },
            ],
        )

        conn.execute(
            text(
                'insert into "transaction" '
                "(id, account_id, instrument_id, ts, value_date, kind, amount, counterparty) "
                "values (:id, :account_id, :instrument_id, :ts, :value_date, :kind, :amount, :cp)"
            ),
            [
                {
                    "id": str(uuid.uuid4()),
                    "account_id": broker_acct,
                    "instrument_id": sec_inst,
                    "ts": "2026-01-05T10:00:00+00:00",
                    "value_date": date(2026, 1, 5),
                    "kind": "buy",
                    "amount": Decimal("-200"),
                    "cp": "Broker",
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": broker_acct,
                    "instrument_id": None,
                    "ts": "2026-01-05T09:00:00+00:00",
                    "value_date": date(2026, 1, 5),
                    "kind": "deposit",
                    "amount": Decimal("200"),
                    "cp": "External",
                },
                {
                    "id": tx_ebank_out,
                    "account_id": ebank_acct,
                    "instrument_id": None,
                    "ts": "2026-01-12T00:00:00+00:00",
                    "value_date": date(2026, 1, 12),
                    "kind": "withdrawal",
                    "amount": Decimal("-300"),
                    "cp": "Bank B",
                },
                {
                    "id": tx_wise_in,
                    "account_id": wise_acct,
                    "instrument_id": None,
                    "ts": "2026-01-13T00:00:00+00:00",
                    "value_date": date(2026, 1, 13),
                    "kind": "deposit",
                    "amount": Decimal("300"),
                    "cp": "Bank A",
                },
            ],
        )

        conn.execute(
            text(
                "insert into household_classification "
                "(transaction_id, treatment, review_state, identity_confirmed, provenance, "
                "revision, source_amount, source_currency, source_ts, source_counterparty, "
                "source_kind, explanation) "
                "values (:tx_id, 'transfer', 'classified', false, 'manual', "
                "1, :amt, 'EUR', :ts, :cp, :kind, 'Verified transfer')"
            ),
            [
                {
                    "tx_id": tx_ebank_out,
                    "amt": Decimal("-300"),
                    "ts": "2026-01-12T00:00:00+00:00",
                    "cp": "Bank B",
                    "kind": "withdrawal",
                },
                {
                    "tx_id": tx_wise_in,
                    "amt": Decimal("300"),
                    "ts": "2026-01-13T00:00:00+00:00",
                    "cp": "Bank A",
                    "kind": "deposit",
                },
            ],
        )
        conn.execute(
            text(
                "insert into household_transaction_link "
                "(transaction_id, related_transaction_id, kind) "
                "values (:src, :dst, 'transfer')"
            ),
            {"src": tx_ebank_out, "dst": tx_wise_in},
        )

    build = run_dbt(
        "build",
        "--indirect-selection=cautious",
        "--select",
        "+mart_returns_daily",
        "+mart_cashflow_daily",
    )
    assert build.returncode == 0, build.stdout + build.stderr

    with engine.connect() as conn:
        all_hh_rows = [
            dict(r._mapping)
            for r in conn.execute(
                text(
                    "select as_of, scope, scope_key, begin_mv_eur, end_mv_eur, "
                    "onboarding_eur, net_flow_eur, return_factor_eur, "
                    "begin_mv_dkk, end_mv_dkk, onboarding_dkk, net_flow_dkk, "
                    "return_factor_dkk, is_pfa_handover "
                    "from analytics_marts.mart_returns_daily "
                    "where scope = 'household' order by as_of"
                )
            ).all()
        ]
        rows = {
            (r.scope, r.scope_key, r.as_of): r
            for r in conn.execute(
                text(
                    "select scope, scope_key, as_of, begin_mv_eur, end_mv_eur, "
                    "onboarding_eur, net_flow_eur, return_factor_eur "
                    "from analytics_marts.mart_returns_daily "
                    "where as_of in ("
                    "'2025-12-31', '2026-01-05', '2026-01-10', "
                    "'2026-01-11', '2026-01-12', '2026-01-13')"
                )
            ).all()
        }

    # 1. Onboarding on 2025-12-31: begin_mv stays continuous (1000), explicit onboarding_eur = 500,
    #    net_flow = 0, return_factor = 1, and `/returns/summary` chain-links without discontinuity.
    hh_onboard = rows[("household", "household", date(2025, 12, 31))]
    assert hh_onboard.begin_mv_eur == Decimal("1000.0000")
    assert hh_onboard.onboarding_eur == Decimal("500.0000")
    assert hh_onboard.end_mv_eur == Decimal("1500.0000")
    assert hh_onboard.net_flow_eur == Decimal("0.0000")
    assert hh_onboard.return_factor_eur == Decimal("1")

    from penge.api.routes import _currency_summary

    summary = _currency_summary(all_hh_rows, "eur")
    assert summary.error is None
    assert summary.cumulative_return is not None

    # 2. Sparse brokerage buy on Jan 5 aligns to Jan 10 snapshot: no crash on Jan 5,
    #    exact +10% (770 / 700 = 1.1) on Jan 10.
    sec_jan5 = rows[("asset_class", "security", date(2026, 1, 5))]
    assert sec_jan5.net_flow_eur == Decimal("0.0000")
    assert sec_jan5.return_factor_eur == Decimal("1")
    sec_jan10 = rows[("asset_class", "security", date(2026, 1, 10))]
    assert sec_jan10.net_flow_eur == Decimal("200.0000")
    assert sec_jan10.return_factor_eur == Decimal("1.1000000000")

    # 3. Verified transfer with Sunday pending hold: household flow = 0 and cash/ebank/household
    #    factors stay 1.0 across Jan 11, 12, and 13 (no -30% drop!).
    for day in (date(2026, 1, 11), date(2026, 1, 12), date(2026, 1, 13)):
        hh = rows[("household", "household", day)]
        assert hh.net_flow_eur == Decimal("0.0000"), f"household flow on {day}: {hh.net_flow_eur}"
        assert hh.return_factor_eur == Decimal("1"), f"household factor on {day}: {hh}"
        cash = rows[("asset_class", "cash", day)]
        assert cash.return_factor_eur == Decimal("1"), f"cash factor on {day}: {cash}"
        eb = rows[("account", ebank_acct, day)]
        assert eb.return_factor_eur == Decimal("1"), f"ebank factor on {day}: {eb}"


def test_adr0077_edge_cases_review_regressions(engine: Engine, _truncate: None) -> None:
    """Cover Copilot review edge cases on ADR-0077:
    - Bank-to-sparse-brokerage linked transfer (non-bank endpoint + recognition bridge)
    - Cash-to-fund-only booked transfer (no cash bridge double-count)
    - Same-day cash snapshot on brokerage deposit (not deferred to later security snapshot)
    - Unbridged >10-day transfer keeps ordinary cash flows
    - Day-1 withdrawal onboarding reconciliation (`end=700, flow=-300 -> onboarding=1000`)
    """
    entity_id = str(uuid.uuid4())
    bank_acct = str(uuid.uuid4())
    broker_acct = str(uuid.uuid4())
    fund_acct = str(uuid.uuid4())
    slow_bank_acct = str(uuid.uuid4())
    day1_wd_acct = str(uuid.uuid4())

    eur_cash = str(uuid.uuid4())
    sec_inst = str(uuid.uuid4())
    fund_inst = str(uuid.uuid4())

    tx_b2b_out = str(uuid.uuid4())
    tx_b2b_in = str(uuid.uuid4())
    tx_c2f_out = str(uuid.uuid4())
    tx_c2f_in = str(uuid.uuid4())
    tx_slow_out = str(uuid.uuid4())
    tx_slow_in = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Edge', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account "
                "(id, entity_id, provider, external_id, name, kind, currency) "
                "values (:id, :entity_id, :provider, :ext, :name, :kind, 'EUR')"
            ),
            [
                {
                    "id": bank_acct,
                    "entity_id": entity_id,
                    "provider": "ebank",
                    "ext": "e-bank",
                    "name": "Bank",
                    "kind": "checking",
                },
                {
                    "id": broker_acct,
                    "entity_id": entity_id,
                    "provider": "nordnet",
                    "ext": "e-broker",
                    "name": "Sparse Broker",
                    "kind": "aktiedepot",
                },
                {
                    "id": fund_acct,
                    "entity_id": entity_id,
                    "provider": "growney",
                    "ext": "e-fund",
                    "name": "Fund Only",
                    "kind": "investment",
                },
                {
                    "id": slow_bank_acct,
                    "entity_id": entity_id,
                    "provider": "gls",
                    "ext": "e-slow",
                    "name": "Slow Bank",
                    "kind": "checking",
                },
                {
                    "id": day1_wd_acct,
                    "entity_id": entity_id,
                    "provider": "manual",
                    "ext": "e-wd",
                    "name": "Day1 Withdrawal",
                    "kind": "savings",
                },
            ],
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency) "
                "values (:id, :name, :kind, 'EUR')"
            ),
            [
                {"id": eur_cash, "name": "EUR cash", "kind": "cash"},
                {"id": sec_inst, "name": "Equity", "kind": "security"},
                {"id": fund_inst, "name": "Fund", "kind": "fund"},
            ],
        )
        conn.execute(
            text(
                "insert into fx_rate (id, as_of, base_ccy, quote_ccy, rate) "
                "values (:id, '2026-01-01', 'EUR', 'DKK', 7.46)"
            ),
            {"id": str(uuid.uuid4())},
        )

        # Snapshots:
        # - Bank: 2000 on Jan 1..4, 1700 on Jan 5..14 (-300 to broker on Jan 5),
        #         1400 on Jan 15..19 (-300 to fund_only on Jan 15),
        #         1300 on Jan 20..31 (-100 slow transfer >10d to slow_bank on Jan 20).
        # - Broker: Jan 1 (sec 500, cash 0), Jan 10 (sec 500, cash 300; Jan 6 transfer),
        #           Jan 12 (cash 500 -> same-day +200 deposit with no trade), Jan 25 (sec 500).
        # - Fund-only (no cash position!): Jan 1 (fund 1000), Jan 17 (fund 1300 -> Jan 17 transfer).
        # - Slow bank: Jan 1..30 (cash 500), Jan 31 (cash 600 -> +100 slow transfer, 11 days later).
        # - Day1 withdrawal account: first observed Jan 2 at 700 after -300 withdrawal on Jan 2.
        snaps = [
            (bank_acct, eur_cash, date(2026, 1, 1), Decimal("2000")),
            (bank_acct, eur_cash, date(2026, 1, 5), Decimal("1700")),
            (bank_acct, eur_cash, date(2026, 1, 15), Decimal("1400")),
            (bank_acct, eur_cash, date(2026, 1, 20), Decimal("1300")),
            (bank_acct, eur_cash, date(2026, 1, 31), Decimal("1300")),
            (broker_acct, sec_inst, date(2026, 1, 1), Decimal("500")),
            (broker_acct, eur_cash, date(2026, 1, 1), Decimal("0")),
            (broker_acct, eur_cash, date(2026, 1, 10), Decimal("300")),
            (broker_acct, eur_cash, date(2026, 1, 12), Decimal("500")),
            (broker_acct, sec_inst, date(2026, 1, 25), Decimal("500")),
            (fund_acct, fund_inst, date(2026, 1, 1), Decimal("1000")),
            (fund_acct, fund_inst, date(2026, 1, 17), Decimal("1300")),
            (slow_bank_acct, eur_cash, date(2026, 1, 1), Decimal("500")),
            (slow_bank_acct, eur_cash, date(2026, 1, 31), Decimal("600")),
            (day1_wd_acct, eur_cash, date(2026, 1, 2), Decimal("700")),
        ]
        conn.execute(
            text(
                "insert into holding_snapshot "
                "(id, account_id, instrument_id, as_of, quantity, market_value) "
                "values (:id, :acct, :inst, :as_of, 1, :mv)"
            ),
            [
                {"id": str(uuid.uuid4()), "acct": a, "inst": i, "as_of": d, "mv": m}
                for a, i, d, m in snaps
            ],
        )

        txs = [
            # Day-1 withdrawal on day1_wd_acct (end=700, flow=-300 -> onboarding=1000, factor=1)
            (str(uuid.uuid4()), day1_wd_acct, date(2026, 1, 2), "withdrawal", Decimal("-300")),
            # Bank -> Sparse Broker linked transfer (Jan 5 out, Jan 6 in, Jan 10 snapshot)
            (tx_b2b_out, bank_acct, date(2026, 1, 5), "withdrawal", Decimal("-300")),
            (tx_b2b_in, broker_acct, date(2026, 1, 6), "deposit", Decimal("300")),
            # Same-day brokerage cash deposit on Jan 12 (no buy; cash snapshot on Jan 12!)
            (str(uuid.uuid4()), broker_acct, date(2026, 1, 12), "deposit", Decimal("200")),
            # Cash -> Fund-only linked transfer (Jan 15 out, Jan 17 in)
            (tx_c2f_out, bank_acct, date(2026, 1, 15), "withdrawal", Decimal("-300")),
            (tx_c2f_in, fund_acct, date(2026, 1, 17), "deposit", Decimal("300")),
            # Slow >10-day transfer (Jan 20 -> Jan 31 = 11 days, unbridged)
            (tx_slow_out, bank_acct, date(2026, 1, 20), "withdrawal", Decimal("-100")),
            (tx_slow_in, slow_bank_acct, date(2026, 1, 31), "deposit", Decimal("100")),
        ]
        conn.execute(
            text(
                'insert into "transaction" '
                "(id, account_id, instrument_id, ts, value_date, kind, amount, counterparty) "
                "values (:id, :acct, null, :ts, :vd, :kind, :amt, 'CP')"
            ),
            [
                {
                    "id": tid,
                    "acct": acct,
                    "ts": f"{dt.isoformat()}T00:00:00+00:00",
                    "vd": dt,
                    "kind": kind,
                    "amt": amt,
                }
                for tid, acct, dt, kind, amt in txs
            ],
        )

        # Classify only bank-side transfers (mimicking production where brokerage legs
        # have no household_classification row).
        for tid, dt, kind, amt in [
            (tx_b2b_out, date(2026, 1, 5), "withdrawal", Decimal("-300")),
            (tx_c2f_out, date(2026, 1, 15), "withdrawal", Decimal("-300")),
            (tx_slow_out, date(2026, 1, 20), "withdrawal", Decimal("-100")),
            (tx_slow_in, date(2026, 1, 31), "deposit", Decimal("100")),
        ]:
            conn.execute(
                text(
                    "insert into household_classification "
                    "(transaction_id, treatment, review_state, identity_confirmed, provenance, "
                    "revision, source_amount, source_currency, source_ts, source_counterparty, "
                    "source_kind, explanation) "
                    "values (:tid, 'transfer', 'classified', false, 'manual', 1, :amt, 'EUR', "
                    ":ts, 'CP', :kind, 'Transfer')"
                ),
                {"tid": tid, "amt": amt, "ts": f"{dt.isoformat()}T00:00:00+00:00", "kind": kind},
            )

        for src, dst in [
            (tx_b2b_out, tx_b2b_in),
            (tx_c2f_out, tx_c2f_in),
            (tx_slow_out, tx_slow_in),
        ]:
            conn.execute(
                text(
                    "insert into household_transaction_link "
                    "(transaction_id, related_transaction_id, kind) "
                    "values (:src, :dst, 'transfer')"
                ),
                {"src": src, "dst": dst},
            )

    build = run_dbt(
        "build",
        "--indirect-selection=cautious",
        "--select",
        "+mart_returns_daily",
        "+mart_cashflow_daily",
    )
    assert build.returncode == 0, build.stdout + build.stderr

    with engine.connect() as conn:
        rows = {
            (r.scope, r.scope_key, r.as_of): r
            for r in conn.execute(
                text(
                    "select scope, scope_key, as_of, begin_mv_eur, end_mv_eur, "
                    "onboarding_eur, net_flow_eur, return_factor_eur "
                    "from analytics_marts.mart_returns_daily"
                )
            ).all()
        }

    # Day-1 withdrawal onboarding: end=700, flow=-300 -> onboarding=1000, factor=1.0
    wd = rows[("account", day1_wd_acct, date(2026, 1, 2))]
    assert wd.onboarding_eur == Decimal("1000.0000")
    assert wd.return_factor_eur == Decimal("1")

    # Bank-to-sparse-brokerage transfer (Jan 5 -> Jan 6 tx -> Jan 10 snapshot):
    # Both legs internal; bridge holds household & cash at factor=1 across Jan 5..10.
    for d_num in range(5, 11):
        d = date(2026, 1, d_num)
        assert rows[("household", "household", d)].net_flow_eur == Decimal("0.0000")
        assert rows[("household", "household", d)].return_factor_eur == Decimal("1")
        assert rows[("asset_class", "cash", d)].return_factor_eur == Decimal("1")

    # Same-day cash snapshot on brokerage deposit (Jan 12): not deferred to Jan 25!
    br_jan12 = rows[("account", broker_acct, date(2026, 1, 12))]
    assert br_jan12.net_flow_eur == Decimal("200.0000")
    assert br_jan12.return_factor_eur == Decimal("1")
    assert rows[("account", broker_acct, date(2026, 1, 25))].return_factor_eur == Decimal("1")

    # Cash-to-fund-only booked transfer (Jan 15 -> Jan 17):
    # Cash class retains debit flow with NO booked cash bridge -> factor=1 on Jan 15..17!
    for d_num in (15, 16, 17):
        d = date(2026, 1, d_num)
        assert rows[("asset_class", "cash", d)].return_factor_eur == Decimal("1")
        assert rows[("household", "household", d)].return_factor_eur == Decimal("1")
        assert rows[("household", "household", d)].net_flow_eur == Decimal("0.0000")

    # Unbridged >10-day transfer (Jan 20 -> Jan 31): retains ordinary cash flows -> factor=1!
    assert rows[("asset_class", "cash", date(2026, 1, 20))].net_flow_eur == Decimal("-100.0000")
    assert rows[("asset_class", "cash", date(2026, 1, 20))].return_factor_eur == Decimal("1")
    assert rows[("asset_class", "cash", date(2026, 1, 31))].net_flow_eur == Decimal("100.0000")
    assert rows[("asset_class", "cash", date(2026, 1, 31))].return_factor_eur == Decimal("1")
