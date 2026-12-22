"""Regression tests for complete EUR household totals from the API data query."""

from __future__ import annotations

import uuid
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
    DB_URL is None or not DBT_AVAILABLE,
    reason="requires an isolated Postgres test database and dbt",
)


def test_total_marks_nonzero_unconverted_balances_unavailable(
    engine: Engine, _truncate: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    entity_id = str(uuid.uuid4())
    eur_account_id = str(uuid.uuid4())
    dkk_account_id = str(uuid.uuid4())
    eur_cash_id = str(uuid.uuid4())
    dkk_cash_id = str(uuid.uuid4())

    with engine.begin() as conn:
        conn.execute(
            text("insert into entity (id, name, kind) values (:id, 'Synthetic', 'person')"),
            {"id": entity_id},
        )
        conn.execute(
            text(
                "insert into account "
                "(id, entity_id, provider, external_id, name, kind, currency) "
                "values (:id, :entity_id, 'synthetic', :external_id, :name, 'checking', :currency)"
            ),
            [
                {
                    "id": eur_account_id,
                    "entity_id": entity_id,
                    "external_id": "eur-account",
                    "name": "EUR account",
                    "currency": "EUR",
                },
                {
                    "id": dkk_account_id,
                    "entity_id": entity_id,
                    "external_id": "dkk-account",
                    "name": "DKK account",
                    "currency": "DKK",
                },
            ],
        )
        conn.execute(
            text(
                "insert into instrument (id, name, kind, currency) "
                "values (:id, :name, 'cash', :currency)"
            ),
            [
                {"id": eur_cash_id, "name": "EUR cash", "currency": "EUR"},
                {"id": dkk_cash_id, "name": "DKK cash", "currency": "DKK"},
            ],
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
                    "account_id": eur_account_id,
                    "instrument_id": eur_cash_id,
                    "as_of": date(2026, 1, 1),
                    "market_value": Decimal("100"),
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": dkk_account_id,
                    "instrument_id": dkk_cash_id,
                    "as_of": date(2026, 1, 1),
                    "market_value": Decimal("0"),
                },
                {
                    "id": str(uuid.uuid4()),
                    "account_id": dkk_account_id,
                    "instrument_id": dkk_cash_id,
                    "as_of": date(2026, 1, 2),
                    "market_value": Decimal("746"),
                },
            ],
        )

    run = run_dbt("run", "--select", "+mart_position_value_daily+")
    assert run.returncode == 0, run.stdout + run.stderr

    monkeypatch.setattr(data, "get_engine", lambda: engine)
    rows, count = data.fetch_net_worth_total(
        since=date(2026, 1, 1),
        until=date(2026, 1, 2),
        account_id=None,
        entity_id=None,
        limit=10,
        offset=0,
        require_complete_eur=True,
    )

    assert count == 2
    assert rows[0]["balance_eur"] == Decimal("100")
    assert rows[1]["balance_eur"] is None
