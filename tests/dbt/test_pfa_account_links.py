"""A manual pension and its imported successor must contribute only once."""

from __future__ import annotations

import uuid
from datetime import date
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
    DB_URL is None or not DBT_AVAILABLE, reason="requires isolated Postgres and dbt"
)


def _build_dbt(*selectors: str) -> None:
    build = run_dbt("build", "--indirect-selection=cautious", "--select", *selectors)
    assert build.returncode == 0, build.stdout + build.stderr


def _insert_holding_snapshot(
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
                "(account_id, instrument_id, as_of, quantity, market_value) "
                "values (:account, :instrument, :as_of, 1, :market_value)"
            ),
            {
                "account": account_id,
                "instrument": instrument_id,
                "as_of": as_of,
                "market_value": market_value,
            },
        )


def test_pfa_takes_over_manual_history_once(engine: Engine, _truncate: None) -> None:
    for day, amount in [
        (date(2026, 1, 1), Decimal("750")),
        (date(2026, 1, 3), Decimal("800")),
        (date(2026, 1, 4), Decimal("950")),
    ]:
        record_cash_balance(
            engine,
            BalanceEntry(
                entity="A",
                account_name="PFA Livrente 12-345-678",
                currency="DKK",
                as_of=day,
                balance=amount,
            ),
        )
    for day in (date(2026, 1, 1), date(2026, 1, 3), date(2026, 1, 4)):
        record_cash_balance(
            engine,
            BalanceEntry(
                entity="A",
                account_name="Checking",
                currency="DKK",
                as_of=day,
                balance=Decimal("1000"),
            ),
        )

    with engine.begin() as conn:
        owner = conn.scalar(text("select id from entity where name = 'A'"))
        manual = conn.scalar(
            text(
                "select id from account "
                "where provider = 'manual' and name = 'PFA Livrente 12-345-678'"
            )
        )
        checking = conn.scalar(
            text("select id from account where provider = 'manual' and name = 'Checking'")
        )
        conn.execute(
            text(
                "insert into fx_rate (as_of, base_ccy, quote_ccy, rate) "
                "values ('2026-01-01', 'EUR', 'DKK', 7.5)"
            )
        )
        assert owner is not None
        assert manual is not None
        assert checking is not None
        conn.execute(
            text(
                'insert into "transaction" '
                "(id, account_id, instrument_id, ts, value_date, kind, amount) "
                "values (:id, :account, null, '2026-01-02T10:00:00+00:00', "
                "'2026-01-02', 'deposit', 75)"
            ),
            {"id": str(uuid.uuid4()), "account": manual},
        )

    _build_dbt(
        "+mart_position_value_daily",
        "mart_net_worth_daily",
        "int_transfer_in_transit_daily",
        "+mart_cashflow_daily",
    )

    with engine.begin() as conn:
        imported = conn.scalar(
            text(
                "insert into account (entity_id, provider, external_id, name, kind, currency) "
                "values (:owner, 'pfa', '12345678:livrente:1', 'PFA Livrente 12345678', "
                "'livrente', 'DKK') returning id"
            ),
            {"owner": owner},
        )
        product = conn.scalar(
            text(
                "insert into instrument (name, kind, currency, ticker) "
                "values ('Product', 'fund', 'DKK', 'PFA:PRODUCT:LIVRENTE') returning id"
            )
        )
        conn.execute(
            text(
                "insert into holding_snapshot "
                "(account_id, instrument_id, as_of, quantity, market_value) "
                "values (:account, :instrument, '2026-01-03', 1, 900)"
            ),
            {"account": imported, "instrument": product},
        )
        conn.execute(
            text(
                'insert into "transaction" '
                "(id, account_id, instrument_id, ts, value_date, kind, amount) "
                "values (:id, :account, null, '2026-01-02T10:00:00+00:00', "
                "'2026-01-02', 'deposit', 100)"
            ),
            {"id": str(uuid.uuid4()), "account": imported},
        )
        # A just-committed import is not yet represented in the published mart.
        assert {row.account_id for row in conn.execute(text(data._ACCOUNTS_SQL))} == {
            str(manual),
            str(checking),
        }
        # Model a previously published mart that still contains both account IDs.
        conn.execute(
            text(
                "insert into analytics_marts.mart_net_worth_daily "
                "(entity_id, account_id, account_currency, as_of, balance_acct_ccy, "
                "balance_eur, balance_dkk) "
                "select entity_id, :imported, account_currency, as_of, balance_acct_ccy, "
                "balance_eur, balance_dkk from analytics_marts.mart_net_worth_daily "
                "where account_id = :manual and as_of = '2026-01-03'"
            ),
            {"imported": imported, "manual": manual},
        )
        assert {row.account_id for row in conn.execute(text(data._ACCOUNTS_SQL))} == {
            str(manual),
            str(imported),
            str(checking),
        }

    _build_dbt(
        "+mart_position_value_daily",
        "mart_net_worth_daily",
        "int_transfer_in_transit_daily",
        "+mart_cashflow_daily",
    )
    # A concurrent backdated import moves the live view's cutover after
    # positions have been published; returns must keep the captured date.
    _insert_holding_snapshot(
        engine,
        account_id=str(imported),
        instrument_id=str(product),
        as_of=date(2026, 1, 2),
        market_value=Decimal("850"),
    )

    _build_dbt("mart_returns_daily")
    with engine.connect() as conn:
        accounts = conn.execute(text(data._ACCOUNTS_SQL)).all()
        assert {row.account_id for row in accounts} == {str(imported), str(checking)}
        account = next(row for row in accounts if row.account_id == str(imported))
        assert account.account_id == str(imported)
        assert account.balance_changed_on == date(2026, 1, 3)
        rows = conn.execute(
            text(
                "select account_id, balance_dkk, balance_eur "
                "from analytics_marts.mart_net_worth_daily "
                "where account_id = :account order by as_of"
            ),
            {"account": imported},
        ).all()
        assert [tuple(row) for row in rows] == [(imported, 750, 100)] * 2 + [
            (imported, 900, 120)
        ] * 2
        returns = conn.execute(
            text(
                "select scope, scope_key, as_of, net_flow_eur, return_factor_eur, "
                "return_factor_dkk, is_pfa_handover "
                "from analytics_marts.mart_returns_daily "
                "where as_of between '2026-01-02' and '2026-01-04'"
            )
        ).all()
        factors = {(row.scope, row.scope_key, row.as_of): row for row in returns}
        for key in [
            ("account", str(imported)),
            ("asset_class", "cash"),
            ("asset_class", "fund"),
            ("household", "household"),
        ]:
            handover = factors[(*key, date(2026, 1, 3))]
            assert handover.return_factor_eur is None
            assert handover.return_factor_dkk is None
            assert handover.is_pfa_handover is True
        for key in [
            ("account", str(imported)),
            ("asset_class", "cash"),
            ("household", "household"),
        ]:
            before_handover = factors[(*key, date(2026, 1, 2))]
            assert before_handover.return_factor_eur is not None
            assert before_handover.return_factor_dkk is not None
            assert before_handover.is_pfa_handover is False
        assert factors[("account", str(imported), date(2026, 1, 2))].net_flow_eur == Decimal(
            "10.0000"
        )
        for key in [
            ("account", str(imported)),
            ("asset_class", "fund"),
            ("household", "household"),
        ]:
            after_handover = factors[(*key, date(2026, 1, 4))]
            assert after_handover.return_factor_eur is None
            assert after_handover.return_factor_dkk is None
            assert after_handover.is_pfa_handover is False
        after_handover_cash = factors[("asset_class", "cash", date(2026, 1, 4))]
        assert after_handover_cash.return_factor_eur == Decimal("1")
        assert after_handover_cash.return_factor_dkk == Decimal("1")
        assert conn.scalar(text("select count(*) from holding_snapshot")) == 8


def test_zero_valuation_handover_does_not_report_a_household_loss(
    engine: Engine, _truncate: None
) -> None:
    for day, account_name, amount in [
        (date(2026, 1, 1), "PFA Ratepension 98-765-432", Decimal("500")),
        (date(2026, 1, 3), "PFA Ratepension 98-765-432", Decimal("600")),
        (date(2026, 1, 1), "Checking", Decimal("1000")),
        (date(2026, 1, 3), "Checking", Decimal("1000")),
    ]:
        record_cash_balance(
            engine,
            BalanceEntry(
                entity="A",
                account_name=account_name,
                currency="DKK",
                as_of=day,
                balance=amount,
            ),
        )

    with engine.begin() as conn:
        owner = conn.scalar(text("select id from entity where name = 'A'"))
        conn.execute(
            text(
                "insert into fx_rate (as_of, base_ccy, quote_ccy, rate) "
                "values ('2026-01-01', 'EUR', 'DKK', 7.5)"
            )
        )
        imported = conn.scalar(
            text(
                "insert into account (entity_id, provider, external_id, name, kind, currency) "
                "values (:owner, 'pfa', '98765432:ratepension:1', "
                "'PFA Ratepension 98765432', 'ratepension', 'DKK') returning id"
            ),
            {"owner": owner},
        )
        product = conn.scalar(
            text(
                "insert into instrument (name, kind, currency, ticker) "
                "values ('Zero product', 'fund', 'DKK', 'PFA:PRODUCT:RATEPENSION') "
                "returning id"
            )
        )
        conn.execute(
            text(
                "insert into holding_snapshot "
                "(account_id, instrument_id, as_of, quantity, market_value) "
                "values (:account, :instrument, '2026-01-03', 1, 0)"
            ),
            {"account": imported, "instrument": product},
        )
        assert owner is not None
        assert imported is not None
        assert product is not None

    _build_dbt("+mart_position_value_daily+", "+mart_cashflow_daily")

    with engine.connect() as conn:
        household = conn.execute(
            text(
                "select begin_mv_dkk, end_mv_dkk, return_factor_dkk "
                "from analytics_marts.mart_returns_daily "
                "where scope = 'household' and as_of = '2026-01-03'"
            )
        ).one()
        assert household.begin_mv_dkk == Decimal("1500")
        assert household.end_mv_dkk == Decimal("1000")
        assert household.return_factor_dkk is None

        factors = {
            (row.scope, row.scope_key): row
            for row in conn.execute(
                text(
                    "select scope, scope_key, return_factor_eur, return_factor_dkk "
                    "from analytics_marts.mart_returns_daily "
                    "where as_of = '2026-01-03'"
                )
            )
        }
        for key in [
            ("account", str(imported)),
            ("asset_class", "cash"),
            ("asset_class", "fund"),
            ("household", "household"),
        ]:
            assert factors[key].return_factor_eur is None
            assert factors[key].return_factor_dkk is None


def test_link_without_preimport_manual_valuation_keeps_household_return_and_date_spine(
    engine: Engine, _truncate: None
) -> None:
    for day, account_name, amount in [
        (date(2026, 2, 3), "PFA Ratepension 98-765-432", Decimal("700")),
        (date(2026, 1, 1), "Checking", Decimal("1000")),
        (date(2026, 1, 3), "Checking", Decimal("1000")),
    ]:
        record_cash_balance(
            engine,
            BalanceEntry(
                entity="A",
                account_name=account_name,
                currency="DKK",
                as_of=day,
                balance=amount,
            ),
        )

    with engine.begin() as conn:
        owner = conn.scalar(text("select id from entity where name = 'A'"))
        manual = conn.scalar(
            text(
                "select id from account "
                "where provider = 'manual' and name = 'PFA Ratepension 98-765-432'"
            )
        )
        assert owner is not None
        assert manual is not None
        conn.execute(
            text(
                "insert into fx_rate (as_of, base_ccy, quote_ccy, rate) "
                "values ('2026-01-01', 'EUR', 'DKK', 7.5)"
            )
        )
        imported = conn.scalar(
            text(
                "insert into account (entity_id, provider, external_id, name, kind, currency) "
                "values (:owner, 'pfa', '98765432:ratepension:1', "
                "'PFA Ratepension 98765432', 'ratepension', 'DKK') returning id"
            ),
            {"owner": owner},
        )
        product = conn.scalar(
            text(
                "insert into instrument (name, kind, currency, ticker) "
                "values ('Zero product', 'fund', 'DKK', 'PFA:PRODUCT:RATEPENSION') "
                "returning id"
            )
        )
        assert imported is not None
        assert product is not None
        conn.execute(
            text(
                "insert into holding_snapshot "
                "(account_id, instrument_id, as_of, quantity, market_value) "
                "values (:account, :instrument, '2026-01-03', 1, 0)"
            ),
            {"account": imported, "instrument": product},
        )
        conn.execute(
            text(
                'insert into "transaction" '
                "(id, account_id, instrument_id, ts, value_date, kind, amount) "
                "values (:id, :account, null, '2026-01-03T10:00:00+00:00', "
                "'2026-01-03', 'deposit', 100)"
            ),
            {"id": str(uuid.uuid4()), "account": manual},
        )

    _build_dbt("+mart_position_value_daily+", "+mart_cashflow_daily")

    with engine.connect() as conn:
        assert conn.scalar(text("select count(*) from pfa_account_links")) == 1
        assert conn.scalar(
            text("select max(as_of) from analytics_marts.mart_position_value_daily")
        ) == date(2026, 1, 3)
        household = conn.execute(
            text(
                "select begin_mv_dkk, end_mv_dkk, return_factor_eur, return_factor_dkk "
                "from analytics_marts.mart_returns_daily "
                "where scope = 'household' and as_of = '2026-01-03'"
            )
        ).one()

    assert household.begin_mv_dkk == Decimal("1000")
    assert household.end_mv_dkk == Decimal("1000")
    assert household.return_factor_eur == Decimal("1")
    assert household.return_factor_dkk == Decimal("1")


def test_pfa_requires_unique_owner_policy_and_scheme(engine: Engine, _truncate: None) -> None:
    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (name, kind) values ('A', 'person'), ('B', 'person')")
        )
        insert = text(
            "insert into account (entity_id, provider, external_id, name, kind, currency) "
            "select id, :provider, :key, :name, :kind, :currency from entity where name = :owner"
        )
        manual = {
            "owner": "A",
            "provider": "manual",
            "key": None,
            "name": "PFA Ratepension 12345678",
            "kind": "ratepension",
            "currency": "DKK",
        }
        pfa = {**manual, "provider": "pfa", "key": "12345678:ratepension:1"}
        conn.execute(
            insert,
            [
                manual,
                pfa,
                {**manual, "owner": "B"},
                {**manual, "name": "PFA Ratepension 87654321"},
                {**manual, "kind": "livrente"},
                {**manual, "currency": "EUR"},
            ],
        )
        links = text("select count(*) from pfa_account_links")
        assert conn.scalar(links) == 0
        conn.execute(
            text("insert into instrument (name, kind, currency) values ('P', 'fund', 'DKK')")
        )
        conn.execute(
            text(
                "insert into holding_snapshot "
                "(account_id, instrument_id, as_of, quantity, market_value) "
                "select a.id, i.id, '2026-01-01', 1, 0 from account a cross join instrument i "
                "where a.provider = 'pfa'"
            )
        )
        assert conn.scalar(links) == 1
        with conn.begin_nested() as savepoint:
            conn.execute(insert, {**manual, "name": "PFA Ratepension 12-345-678"})
            assert conn.scalar(links) == 0
            savepoint.rollback()
        conn.execute(insert, {**pfa, "key": "12-345-678:ratepension:2"})
        assert conn.scalar(links) == 0


def test_pfa_policy_observations_separate_contributions_from_returns(
    engine: Engine, _truncate: None
) -> None:
    """Policy balance observations emit exact net contributions in pre-handover manual windows."""
    entity_id = str(uuid.uuid4())
    manual_liv = str(uuid.uuid4())
    manual_rate = str(uuid.uuid4())
    pfa_liv = str(uuid.uuid4())
    pfa_rate = str(uuid.uuid4())
    pension_inst = str(uuid.uuid4())
    product_liv = str(uuid.uuid4())
    product_rate = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Owner', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account (id, entity_id, provider, external_id, name, kind, currency) "
                "values (:id, :entity_id, :provider, :ext, :name, :kind, 'DKK')"
            ),
            [
                {
                    "id": manual_liv,
                    "entity_id": entity_id,
                    "provider": "manual",
                    "ext": f"{entity_id}:PFA Livrente 73042684",
                    "name": "PFA Livrente 73042684",
                    "kind": "livrente",
                },
                {
                    "id": manual_rate,
                    "entity_id": entity_id,
                    "provider": "manual",
                    "ext": f"{entity_id}:PFA Ratepension 73042684",
                    "name": "PFA Ratepension 73042684",
                    "kind": "ratepension",
                },
                {
                    "id": pfa_liv,
                    "entity_id": entity_id,
                    "provider": "pfa",
                    "ext": "73042684:livrente:1",
                    "name": "PFA Livrente 73042684",
                    "kind": "livrente",
                },
                {
                    "id": pfa_rate,
                    "entity_id": entity_id,
                    "provider": "pfa",
                    "ext": "73042684:ratepension:1",
                    "name": "PFA Ratepension 73042684",
                    "kind": "ratepension",
                },
            ],
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency, ticker) "
                "values (:id, :name, :kind, 'DKK', :ticker)"
            ),
            [
                {
                    "id": pension_inst,
                    "name": "Manual Pension",
                    "kind": "pension",
                    "ticker": None,
                },
                {
                    "id": product_liv,
                    "name": "PFA Livrente",
                    "kind": "fund",
                    "ticker": "PFA:PRODUCT:LIVRENTE",
                },
                {
                    "id": product_rate,
                    "name": "PFA Ratepension",
                    "kind": "fund",
                    "ticker": "PFA:PRODUCT:RATEPENSION",
                },
            ],
        )
        conn.execute(
            text(
                "insert into fx_rate (as_of, base_ccy, quote_ccy, rate) "
                "values ('2025-12-31', 'EUR', 'DKK', 7.5)"
            )
        )
        # Manual month-end snapshots matching policy totals:
        # 2025-12-31: 1000k, 2026-01-31: 1030k (+20k contrib, +10k return),
        # 2026-02-28: 1055k (+20k contrib, +5k return -> return_ytd = 15k).
        for day, liv_mv, rate_mv in [
            (date(2025, 12, 31), Decimal("500000"), Decimal("500000")),
            (date(2026, 1, 31), Decimal("515000"), Decimal("515000")),
            (date(2026, 2, 28), Decimal("527500"), Decimal("527500")),
        ]:
            conn.execute(
                text(
                    "insert into holding_snapshot "
                    "(account_id, instrument_id, as_of, quantity, market_value) "
                    "values (:a1, :inst, :d, 1, :v1), (:a2, :inst, :d, 1, :v2)"
                ),
                {
                    "a1": manual_liv,
                    "a2": manual_rate,
                    "inst": pension_inst,
                    "d": day,
                    "v1": liv_mv,
                    "v2": rate_mv,
                },
            )
        # Imported PFA handover starts 2026-03-15.
        conn.execute(
            text(
                "insert into holding_snapshot "
                "(account_id, instrument_id, as_of, quantity, market_value) "
                "values (:a1, :i1, '2026-03-15', 1, 535000), (:a2, :i2, '2026-03-15', 1, 535000)"
            ),
            {"a1": pfa_liv, "a2": pfa_rate, "i1": product_liv, "i2": product_rate},
        )
        # Policy balance observations matching the manual month-end balances.
        conn.execute(
            text(
                "insert into pfa_policy_balance_observation "
                "(policy_number, as_of, entity_id, total_dkk, return_ytd_dkk) values "
                "('73042684', '2025-12-31', :e, 1000000, null), "
                "('73042684', '2026-01-31', :e, 1030000, 10000), "
                "('73042684', '2026-02-28', :e, 1055000, 15000)"
            ),
            {"e": entity_id},
        )

    _build_dbt("+mart_returns_daily")

    with engine.connect() as conn:
        rows = {
            (row.scope, row.scope_key, row.as_of): row
            for row in conn.execute(
                text(
                    "select scope, scope_key, as_of, begin_mv_dkk, end_mv_dkk, "
                    "net_flow_dkk, net_flow_eur, return_factor_dkk "
                    "from analytics_marts.mart_returns_daily "
                    "where as_of in ('2026-01-31', '2026-02-28') "
                    "and ((scope = 'household' and scope_key = 'household') "
                    "or (scope = 'asset_class' and scope_key = 'pension'))"
                )
            ).all()
        }

    for scope_pair in [("household", "household"), ("asset_class", "pension")]:
        jan = rows[(*scope_pair, date(2026, 1, 31))]
        feb = rows[(*scope_pair, date(2026, 2, 28))]
        # Jan: +30k total delta - +10k return = +20k net flow; gain = 10k!
        assert jan.net_flow_dkk == Decimal("20000.0000")
        assert jan.end_mv_dkk - jan.begin_mv_dkk - jan.net_flow_dkk == Decimal("10000.0000")
        # Feb: +25k total delta - +5k return = +20k net flow; gain = 5k!
        assert feb.net_flow_dkk == Decimal("20000.0000")
        assert feb.end_mv_dkk - feb.begin_mv_dkk - feb.net_flow_dkk == Decimal("5000.0000")
