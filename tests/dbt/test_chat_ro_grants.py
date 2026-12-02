"""Regression tests for read-only ``penge_chat_ro`` analytics grants in dbt."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from sqlalchemy import text

from tests.dbt.conftest import DB_URL, DBT_AVAILABLE, run_dbt

if TYPE_CHECKING:
    from sqlalchemy.engine import Engine

pytestmark = pytest.mark.skipif(
    DB_URL is None or not DBT_AVAILABLE,
    reason=(
        "requires a test database (PENGE_TEST_DATABASE_URL/DATABASE_URL) and "
        "a working `dbt` executable on PATH -- run via "
        "`uv run --group db --group dbt --group dev pytest tests/dbt`"
    ),
)


def test_dbt_run_end_grants_analytics_schemas_without_exposing_public_tables(
    engine: Engine,
    _truncate: None,
) -> None:
    """``dbt build`` grants analytics access to ``penge_chat_ro`` while ``public`` stays closed."""
    _ = _truncate
    with engine.begin() as conn:
        has_createrole = bool(
            conn.execute(
                text("SELECT rolsuper OR rolcreaterole FROM pg_roles WHERE rolname = current_user")
            ).scalar_one()
        )
    if not has_createrole:
        pytest.skip("current PostgreSQL test role cannot create temporary test roles")

    created_role = False
    try:
        with engine.begin() as conn:
            role_exists = bool(
                conn.execute(
                    text("SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'penge_chat_ro')")
                ).scalar_one()
            )
            if not role_exists:
                conn.execute(text("CREATE ROLE penge_chat_ro NOLOGIN"))
                created_role = True
            conn.execute(text("DROP SCHEMA IF EXISTS analytics_refresh_staging CASCADE"))
            conn.execute(text("DROP SCHEMA IF EXISTS analytics_refresh_marts CASCADE"))

        completed = run_dbt("build", "--target", "refresh")
        assert completed.returncode == 0, f"{completed.stdout}\n{completed.stderr}"

        with engine.begin() as conn:
            conn.execute(text("DROP TABLE IF EXISTS public._recreated_sensitive_probe"))
            conn.execute(text("CREATE TABLE public._recreated_sensitive_probe (secret text)"))
            try:
                staging_usage = bool(
                    conn.execute(
                        text(
                            "SELECT has_schema_privilege("
                            "'penge_chat_ro', 'analytics_refresh_staging', 'USAGE')"
                        )
                    ).scalar_one()
                )
                marts_usage = bool(
                    conn.execute(
                        text(
                            "SELECT has_schema_privilege("
                            "'penge_chat_ro', 'analytics_refresh_marts', 'USAGE')"
                        )
                    ).scalar_one()
                )
                mart_select = bool(
                    conn.execute(
                        text(
                            "SELECT has_table_privilege("
                            "'penge_chat_ro', "
                            "'analytics_refresh_marts.mart_net_worth_daily', "
                            "'SELECT')"
                        )
                    ).scalar_one()
                )
                staging_select = bool(
                    conn.execute(
                        text(
                            "SELECT has_table_privilege("
                            "'penge_chat_ro', "
                            "'analytics_refresh_staging.stg_raw__household_category', "
                            "'SELECT')"
                        )
                    ).scalar_one()
                )
                bank_connection_select = bool(
                    conn.execute(
                        text(
                            "SELECT has_table_privilege("
                            "'penge_chat_ro', 'public.bank_connection', 'SELECT')"
                        )
                    ).scalar_one()
                )
                recreated_probe_select = bool(
                    conn.execute(
                        text(
                            "SELECT has_table_privilege("
                            "'penge_chat_ro', 'public._recreated_sensitive_probe', 'SELECT')"
                        )
                    ).scalar_one()
                )
            finally:
                conn.execute(text("DROP TABLE IF EXISTS public._recreated_sensitive_probe"))

        assert staging_usage is True
        assert marts_usage is True
        assert mart_select is True
        assert staging_select is True
        assert bank_connection_select is False
        assert recreated_probe_select is False
    finally:
        with engine.begin() as conn:
            conn.execute(text("DROP SCHEMA IF EXISTS analytics_refresh_staging CASCADE"))
            conn.execute(text("DROP SCHEMA IF EXISTS analytics_refresh_marts CASCADE"))
            if created_role:
                conn.execute(text("DROP OWNED BY penge_chat_ro"))
                conn.execute(text("DROP ROLE IF EXISTS penge_chat_ro"))
