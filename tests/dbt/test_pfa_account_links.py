"""A manual pension and its imported successor must contribute only once."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import TYPE_CHECKING

import pytest
from sqlalchemy import text

from penge.api import data
from tests.dbt.conftest import DB_URL, DBT_AVAILABLE, run_dbt

if TYPE_CHECKING:
    from sqlalchemy.engine import Engine

pytestmark = pytest.mark.skipif(
    DB_URL is None or not DBT_AVAILABLE, reason="requires isolated Postgres and dbt"
)


def test_pfa_takes_over_manual_history_once(engine: Engine, _truncate: None) -> None:
    with engine.begin() as conn:
        owner = conn.scalar(
            text("insert into entity (name, kind) values ('A', 'person') returning id")
        )
        manual = conn.scalar(
            text(
                "insert into account (entity_id, provider, name, kind, currency) "
                "values (:owner, 'manual', 'PFA Livrente 12-345-678', 'livrente', 'DKK') "
                "returning id"
            ),
            {"owner": owner},
        )
        conn.execute(
            text(
                "insert into fx_rate (as_of, base_ccy, quote_ccy, rate) "
                "values ('2026-01-01', 'EUR', 'DKK', 7.5)"
            )
        )
        instrument = conn.scalar(
            text(
                "insert into instrument (name, kind, currency) "
                "values ('Old', 'fund', 'DKK') returning id"
            )
        )
        snapshot = text(
            "insert into holding_snapshot "
            "(account_id, instrument_id, as_of, quantity, market_value) "
            "values (:account, :instrument, :day, 1, :amount)"
        )
        conn.execute(
            snapshot,
            [
                {"account": manual, "instrument": instrument, "day": day, "amount": amount}
                for day, amount in [("2026-01-01", 750), ("2026-01-03", 800), ("2026-01-04", 950)]
            ],
        )

    build = run_dbt("build", "--select", "mart_position_value_daily+")
    assert build.returncode == 0, build.stdout + build.stderr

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
            snapshot,
            {"account": imported, "instrument": product, "day": "2026-01-03", "amount": 900},
        )
        # A just-committed import is not yet represented in the published mart.
        assert conn.execute(text(data._ACCOUNTS_SQL)).one().account_id == str(manual)

    build = run_dbt("build", "--select", "mart_position_value_daily+")
    assert build.returncode == 0, build.stdout + build.stderr
    with engine.connect() as conn:
        account = conn.execute(text(data._ACCOUNTS_SQL)).one()
        assert account.account_id == str(imported)
        assert account.balance_changed_on == date(2026, 1, 3)
        rows = conn.execute(
            text(
                "select account_id, balance_dkk, balance_eur "
                "from analytics_marts.mart_net_worth_daily order by as_of"
            )
        ).all()
        assert [tuple(row) for row in rows] == [(imported, 750, 100)] * 2 + [
            (imported, 900, 120)
        ] * 2
        assert conn.execute(text(data._ALLOCATION_SQL)).one().balance_eur == Decimal("120")
        assert conn.scalar(text("select count(*) from holding_snapshot")) == 4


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
