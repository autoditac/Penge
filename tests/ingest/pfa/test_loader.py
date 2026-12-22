"""Integration tests for the PFA → Postgres loader.

These exercise SQLAlchemy + Postgres-specific features (UUID PKs,
``ON CONFLICT``) and need a real Postgres reachable via
``PENGE_TEST_DATABASE_URL`` (or ``DATABASE_URL``). When neither
env var is set the entire module is skipped — local ``pytest``
runs without a database remain green.
"""

from __future__ import annotations

import os
import subprocess
from collections.abc import Iterator, Sequence
from datetime import date
from decimal import Decimal
from pathlib import Path
from uuid import UUID

import pytest
from sqlalchemy import Uuid, create_engine, text
from sqlalchemy.engine import Engine

from penge.ingest.pfa import (
    ACCOUNT_KIND_ALDERSOPSPARING,
    ACCOUNT_KIND_LIVRENTE,
    ACCOUNT_KIND_RATEPENSION,
    PROVIDER,
    ParsedContribution,
    ParsedHolding,
    ParsedPensionsoversigt,
    ParsedProduct,
    ParsedScheme,
    load_files,
    load_records,
)
from tests.ingest.pfa._fixture_builders import PRODUCTS, portal_pdf

_DB_URL = os.environ.get("PENGE_TEST_DATABASE_URL") or os.environ.get("DATABASE_URL")

pytestmark = pytest.mark.skipif(
    _DB_URL is None,
    reason="set PENGE_TEST_DATABASE_URL or DATABASE_URL to run loader tests",
)

REPO_ROOT = Path(__file__).resolve().parents[3]


@pytest.fixture(scope="session")
def engine() -> Iterator[Engine]:
    """Engine pointed at the test DB; runs ``alembic upgrade head`` once."""

    assert _DB_URL is not None
    eng = create_engine(_DB_URL)
    env = {**os.environ, "DATABASE_URL": _DB_URL}
    subprocess.run(  # noqa: S603  - controlled command line below
        ["alembic", "upgrade", "head"],  # noqa: S607
        cwd=REPO_ROOT,
        env=env,
        check=True,
    )
    try:
        yield eng
    finally:
        eng.dispose()


@pytest.fixture(autouse=True)
def _truncate(engine: Engine) -> Iterator[None]:
    """Wipe tables before each test — keeps tests independent."""

    with engine.begin() as conn:
        conn.execute(
            text(
                "TRUNCATE TABLE holding_snapshot, transaction, instrument, "
                "account, entity RESTART IDENTITY CASCADE"
            )
        )
    yield


def _make_statement() -> ParsedPensionsoversigt:
    """Build a small but realistic synthetic Pensionsoversigt record."""

    aldersopsparing = ParsedScheme(
        scheme_kind=ACCOUNT_KIND_ALDERSOPSPARING,
        sub_policy_id="1",
        opening_balance_dkk=Decimal("50000.00"),
        closing_balance_dkk=Decimal("60497.50"),
        contributions=(
            ParsedContribution(source="employer", amount_dkk=Decimal("0.00")),
            ParsedContribution(source="employee", amount_dkk=Decimal("8500.00")),
        ),
        return_dkk=Decimal("2500.00"),
        fees_dkk=Decimal("120.00"),
        pal_skat_dkk=Decimal("382.50"),
        holdings=(
            ParsedHolding(
                fund_name="PFA Plus AA",
                allocation_pct=Decimal("60.00"),
                quantity=Decimal("120.5"),
                market_value_dkk=Decimal("36298.50"),
            ),
            ParsedHolding(
                fund_name="PFA Globale Aktier",
                allocation_pct=Decimal("30.00"),
                quantity=Decimal("60.2"),
                market_value_dkk=Decimal("18149.25"),
            ),
        ),
    )
    ratepension = ParsedScheme(
        scheme_kind=ACCOUNT_KIND_RATEPENSION,
        sub_policy_id="1",
        opening_balance_dkk=Decimal("850000.00"),
        closing_balance_dkk=Decimal("946897.50"),
        contributions=(ParsedContribution(source="employer", amount_dkk=Decimal("63000.00")),),
        return_dkk=Decimal("42500.00"),
        fees_dkk=Decimal("2100.00"),
        pal_skat_dkk=Decimal("6502.50"),
        holdings=(),
    )
    livrente = ParsedScheme(
        scheme_kind=ACCOUNT_KIND_LIVRENTE,
        sub_policy_id="1",
        opening_balance_dkk=Decimal("120000.00"),
        closing_balance_dkk=Decimal("136732.00"),
        contributions=(ParsedContribution(source="employer", amount_dkk=Decimal("12000.00")),),
        return_dkk=Decimal("6000.00"),
        fees_dkk=Decimal("350.00"),
        pal_skat_dkk=Decimal("918.00"),
        holdings=(),
    )
    return ParsedPensionsoversigt(
        policy_number="12-345-678",
        as_of=date(2025, 12, 31),
        period_from=date(2025, 1, 1),
        period_to=date(2025, 12, 31),
        schemes=(aldersopsparing, ratepension, livrente),
        extracted_via="pdfplumber",
    )


def test_product_reimports_update_only_the_matching_date(engine: Engine, tmp_path: Path) -> None:
    earlier = PRODUCTS.replace("30.06", "31.03")
    corrected = PRODUCTS.replace("800,00", "820,00").replace("1.152,01", "1.172,01")
    for content in (PRODUCTS, earlier, corrected, corrected):
        result = load_files(
            engine, pdf_paths=[portal_pdf(tmp_path, content)], entity_name="Test Person"
        )
        assert result.holding_snapshots == 2
        assert result.transactions == result.policy_summaries == 0
    with engine.connect() as conn:
        observations = conn.execute(
            text(
                "SELECT as_of, sum(market_value) FROM holding_snapshot "
                "GROUP BY as_of ORDER BY as_of"
            )
        ).all()
    assert [(as_of, total) for as_of, total in observations] == [
        (date(2025, 3, 31), Decimal("1152.00")),
        (date(2025, 6, 30), Decimal("1172.00")),
    ]


def test_same_date_product_correction_zeroes_omitted_product(
    engine: Engine, tmp_path: Path
) -> None:
    corrected = PRODUCTS.replace(
        "Posteringer Opsparing til livsvarig livspension\n"
        "Tidligste pensionsalder 62 år\n"
        "Beløb 352,00 kr.\n",
        "",
    ).replace("Beløb 800,00 kr.", "Beløb 1.152,01 kr.")
    load_files(engine, pdf_paths=[portal_pdf(tmp_path, PRODUCTS)], entity_name="Test Person")
    load_files(engine, pdf_paths=[portal_pdf(tmp_path, corrected)], entity_name="Test Person")

    with engine.connect() as conn:
        balances = conn.execute(
            text(
                "SELECT i.ticker, hs.market_value FROM holding_snapshot hs "
                "JOIN instrument i ON i.id = hs.instrument_id "
                "WHERE hs.as_of = '2025-06-30' ORDER BY i.ticker"
            )
        ).all()

    assert [(row.ticker, row.market_value) for row in balances] == [
        ("PFA:PRODUCT:LIVRENTE", Decimal("0.00")),
        ("PFA:PRODUCT:RATEPENSION", Decimal("1152.01")),
    ]


def test_later_product_omission_keeps_carried_balance(engine: Engine) -> None:
    earlier = ParsedPensionsoversigt(
        policy_number="12345678",
        as_of=date(2025, 3, 31),
        period_from=None,
        period_to=None,
        extracted_via="pdfplumber",
        products=(
            ParsedProduct(scheme_kind="ratepension", balance_dkk=Decimal("800")),
            ParsedProduct(scheme_kind="livrente", balance_dkk=Decimal("352")),
        ),
    )
    later = ParsedPensionsoversigt(
        policy_number="12-345-678",
        as_of=date(2025, 6, 30),
        period_from=None,
        period_to=None,
        extracted_via="pdfplumber",
        products=(ParsedProduct(scheme_kind="ratepension", balance_dkk=Decimal("820")),),
    )
    load_records(engine, statements=[earlier, later], entity_name="Test Person")

    with engine.connect() as conn:
        livrente = conn.execute(
            text(
                "SELECT hs.as_of, hs.market_value FROM holding_snapshot hs "
                "JOIN account a ON a.id = hs.account_id "
                "WHERE a.provider = :provider AND a.kind = 'livrente' ORDER BY hs.as_of"
            ),
            {"provider": PROVIDER},
        ).all()

    assert [(row.as_of, row.market_value) for row in livrente] == [
        (date(2025, 3, 31), Decimal("352.00"))
    ]


@pytest.mark.parametrize("portal_first", [True, False])
def test_product_totals_cannot_overlap_carried_funds(engine: Engine, portal_first: bool) -> None:
    annual = _make_statement()
    portal = ParsedPensionsoversigt(
        policy_number="12345678",
        as_of=date(2026, 6, 30),
        period_from=None,
        period_to=None,
        extracted_via="pdfplumber",
        products=(ParsedProduct(scheme_kind="aldersopsparing", balance_dkk=Decimal("500.00")),),
    )
    first, second = (portal, annual) if portal_first else (annual, portal)
    load_records(engine, statements=[first], entity_name="Test Person")
    with pytest.raises(ValueError, match="different holdings breakdown"):
        load_records(engine, statements=[second], entity_name="Test Person")
    with engine.connect() as conn:
        assert conn.scalar(text("SELECT count(*) FROM holding_snapshot")) == (
            1 if portal_first else 2
        )


def test_load_records_creates_expected_rows(engine: Engine) -> None:
    """Loading a fresh statement creates entity, accounts, instruments,
    holding snapshots and one transaction per non-zero summary line."""

    result = load_records(
        engine,
        statements=[_make_statement()],
        entity_name="Test Person",
    )

    # 1 entity, 3 accounts (1 per scheme), 2 instruments
    # (Aldersopsparing has 2 funds; ratepension/livrente have none),
    # 2 holding snapshots (Aldersopsparing only), and
    # 1 (employer 0,00 dropped) + 1 (employee) + 1 return + 1 fee + 1 pal-skat
    #   + 1 employer + 1 return + 1 fee + 1 pal-skat (ratepension)
    #   + 1 employer + 1 return + 1 fee + 1 pal-skat (livrente)
    # = 4 + 4 + 4 = 12 transactions
    assert result.entities == 1
    assert result.accounts == 3
    assert result.instruments == 2
    assert result.holding_snapshots == 2
    assert result.transactions == 12

    with engine.begin() as conn:
        accounts = conn.execute(
            text(
                "SELECT external_id, kind, currency FROM account "
                "WHERE provider = :p ORDER BY external_id"
            ),
            {"p": PROVIDER},
        ).all()
        assert {a.kind for a in accounts} == {
            ACCOUNT_KIND_ALDERSOPSPARING,
            ACCOUNT_KIND_RATEPENSION,
            ACCOUNT_KIND_LIVRENTE,
        }
        assert all(a.currency == "DKK" for a in accounts)

        # All instrument tickers carry the documented prefix.
        tickers = [
            row.ticker
            for row in conn.execute(text("SELECT ticker FROM instrument ORDER BY ticker")).all()
        ]
        assert all(t.startswith("PFA:") for t in tickers)


def test_load_records_is_idempotent(engine: Engine) -> None:
    """Re-running ``load_records`` on the same statement converges to
    the same database state and posts no duplicate transactions."""

    statement = _make_statement()
    load_records(engine, statements=[statement], entity_name="Test Person")
    load_records(engine, statements=[statement], entity_name="Test Person")

    with engine.begin() as conn:
        n_accounts: int = conn.execute(
            text("SELECT count(*) FROM account WHERE provider = :p"),
            {"p": PROVIDER},
        ).scalar_one()
        n_transactions: int = conn.execute(text("SELECT count(*) FROM transaction")).scalar_one()
        n_snapshots: int = conn.execute(text("SELECT count(*) FROM holding_snapshot")).scalar_one()
    assert n_accounts == 3
    assert n_transactions == 12
    assert n_snapshots == 2


@pytest.mark.parametrize("portal_first", [True, False])
def test_annual_and_portal_formats_share_normalized_policy_account_and_transactions(
    engine: Engine, portal_first: bool
) -> None:
    annual = _make_statement()
    annual_ratepension = annual.schemes[1].model_copy(update={"sub_policy_id": "R"})
    annual = annual.model_copy(
        update={
            "schemes": (annual.schemes[0], annual_ratepension, annual.schemes[2]),
        }
    )
    portal = ParsedPensionsoversigt(
        policy_number="12345678",
        as_of=date(2026, 6, 30),
        period_from=None,
        period_to=None,
        extracted_via="pdfplumber",
        products=(ParsedProduct(scheme_kind="ratepension", balance_dkk=Decimal("946897.50")),),
    )
    first, second = (portal, annual) if portal_first else (annual, portal)
    load_records(engine, statements=[first, second], entity_name="Test Person")

    with engine.connect() as conn:
        account = conn.execute(
            text(
                "SELECT id, external_id FROM account "
                "WHERE provider = :provider AND kind = 'ratepension'"
            ),
            {"provider": PROVIDER},
        ).one()
        initial_external_id = account.external_id
        transaction_ids_statement = text(
            'SELECT id FROM "transaction" WHERE account_id = :account_id ORDER BY id'
        ).columns(id=Uuid(as_uuid=True))
        initial_transaction_ids: Sequence[UUID] = (
            conn.execute(
                transaction_ids_statement,
                {"account_id": account.id},
            )
            .scalars()
            .all()
        )

    load_records(
        engine,
        statements=[annual.model_copy(update={"policy_number": "12345678"})],
        entity_name="Test Person",
    )

    with engine.connect() as conn:
        accounts = conn.execute(
            text(
                "SELECT id, external_id FROM account "
                "WHERE provider = :provider AND kind = 'ratepension'"
            ),
            {"provider": PROVIDER},
        ).all()
        transaction_ids: Sequence[UUID] = (
            conn.execute(
                transaction_ids_statement,
                {"account_id": account.id},
            )
            .scalars()
            .all()
        )

    assert len(accounts) == 1
    assert str(accounts[0].id) == str(account.id)
    assert accounts[0].external_id == initial_external_id
    assert accounts[0].external_id.replace("-", "").startswith("12345678:ratepension:")
    assert transaction_ids == initial_transaction_ids
    assert len(transaction_ids) == 4


def test_portal_product_rejects_ambiguous_annual_sub_policies(engine: Engine) -> None:
    annual = _make_statement()
    ratepension = annual.schemes[1]
    assert ratepension.scheme_kind == ACCOUNT_KIND_RATEPENSION
    two_sub_policies = annual.model_copy(
        update={
            "schemes": (
                ratepension.model_copy(update={"sub_policy_id": "A"}),
                ratepension.model_copy(update={"sub_policy_id": "B"}),
            )
        }
    )
    portal = ParsedPensionsoversigt(
        policy_number="12345678",
        as_of=date(2026, 6, 30),
        period_from=None,
        period_to=None,
        extracted_via="pdfplumber",
        products=(ParsedProduct(scheme_kind=ACCOUNT_KIND_RATEPENSION, balance_dkk=Decimal("1")),),
    )
    load_records(engine, statements=[two_sub_policies], entity_name="Test Person")

    with pytest.raises(ValueError, match="Ambiguous PFA sub-policy match"):
        load_records(engine, statements=[portal], entity_name="Test Person")

    with engine.connect() as conn:
        assert (
            conn.scalar(
                text(
                    "SELECT count(*) FROM account "
                    "WHERE provider = :provider AND kind = 'ratepension'"
                ),
                {"provider": PROVIDER},
            )
            == 2
        )
