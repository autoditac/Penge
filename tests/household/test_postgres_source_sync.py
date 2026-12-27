"""Real migrated Postgres source-sync invariants; synthetic facts only."""

from __future__ import annotations

import os
import subprocess
import sys
import uuid
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path

import pytest
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.engine import Engine
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from penge.household import models as m
from penge.household import schemas as s
from penge.household import service
from penge.ingest.enablebanking.loader import _persist
from penge.ingest.enablebanking.models import BalancesResponse, Transaction
from tests.household.conftest import DB_URL
from tests.household.database_setup import upgrade_isolated_database

pytestmark = pytest.mark.skipif(
    DB_URL is None, reason="isolated household test database not configured"
)
ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def clean_source_sync_database(clean_postgres_database: None) -> None:
    """Keep each source-sync scenario isolated on the guarded Postgres fixture."""
    _ = clean_postgres_database


def booked(key: str, amount: str = "12.34", label: str = "Synthetic Grocer") -> Transaction:
    return Transaction.model_validate(
        {
            "entry_reference": key,
            "transaction_amount": {"amount": amount, "currency": "EUR"},
            "credit_debit_indicator": "DBIT",
            "status": "BOOK",
            "booking_date": "2026-06-01",
            "creditor": {"name": label},
        }
    )


def sync(engine: Engine, account: str, rows: list[Transaction], currency: str = "EUR") -> int:
    result = _persist(
        engine,
        provider="gls",
        transactions=rows,
        balances=BalancesResponse.model_validate({"balances": []}),
        entity_name="Synthetic Household",
        account_uid=account,
        stable_key=None,
        account_name="Synthetic Bank",
        currency=currency,
        iban=None,
        dk_tax_treatment=None,
    )
    return int(result.writes)


def test_sync_learning_manual_override_source_drift_and_details(
    postgres_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("PENGE_HOUSEHOLD_ENABLED", "true")
    account = str(uuid.uuid4())
    label = f"Synthetic Grocer {account}"
    first, second = f"synthetic-{uuid.uuid4()}", f"synthetic-{uuid.uuid4()}"
    confirmation = f"synthetic-{uuid.uuid4()}"
    sync(postgres_engine, account, [booked(first, label=label), booked(confirmation, label=label)])
    with Session(postgres_engine) as session, session.begin():
        txn = session.scalar(
            select(m.SourceTransaction)
            .join(m.Account, m.SourceTransaction.account_id == m.Account.id)
            .where(m.Account.external_id == account, m.SourceTransaction.external_id == first)
            .limit(1)
        )
        assert txn is not None
        key = txn.id
        category = service.save_category(
            session,
            s.CategoryWrite(
                expected_revision=0,
                name="Synthetic Groceries",
                kind="expense",
            ),
        )
        merchant = service.save_merchant(
            session,
            s.MerchantWrite(
                expected_revision=0,
                name=f"Synthetic Grocer {account}",
                identity_kind="stable",
                confirmed=True,
            ),
        )
        service.save_alias(
            session,
            s.AliasWrite(
                expected_revision=0,
                merchant_id=merchant.id,
                provider="gls",
                label=label,
                confirmed=True,
            ),
        )
        record = service.save_classification(
            session,
            key,
            s.ClassificationWrite(
                expected_revision=0,
                treatment="expense",
                merchant_id=merchant.id,
                identity_confirmed=True,
                explanation="synthetic confirmed purchase",
                allocations=[s.Split(category_id=category.id, amount=Decimal("-12.34"))],
            ),
        )
        revision = record.revision
        merchant_id = merchant.id
        category_id = category.id
        detail = service.upsert_payment_detail(
            session,
            s.PaymentDetailWrite(
                provider="paypal",
                source_account_id=f"DE:synthetic-{account}",
                external_id=first,
                ts=datetime(2026, 6, 1, tzinfo=UTC),
                amount=Decimal("-99.00"),
                currency="DKK",
                event_kind="purchase",
            ),
        )
        count_before = session.scalar(select(func.count()).select_from(m.SourceTransaction))
        record = service.save_classification(
            session,
            key,
            s.ClassificationWrite(
                expected_revision=revision,
                treatment="expense",
                merchant_id=merchant.id,
                identity_confirmed=True,
                explanation="approved original gross enrichment",
                allocations=[s.Split(category_id=category.id, amount=Decimal("-12.34"))],
                detail_links=[
                    s.PaymentDetailLink(
                        detail_id=detail.id,
                        detail_revision=detail.revision,
                        bank_amount=Decimal("-12.34"),
                    )
                ],
            ),
        )
        assert session.scalar(select(func.count()).select_from(m.SourceTransaction)) == count_before
        assert txn.amount == Decimal("-12.34")
        revision = record.revision
        confirmation_key = session.scalar(
            select(m.SourceTransaction.id).where(m.SourceTransaction.external_id == confirmation)
        )
        assert confirmation_key
        service.save_classification(
            session,
            confirmation_key,
            s.ClassificationWrite(
                expected_revision=0,
                treatment="expense",
                explanation="second category correction",
                allocations=[s.Split(category_id=category.id, amount=Decimal("-12.34"))],
            ),
        )
    assert sync(postgres_engine, account, [booked(first, label=label)]) == 0
    sync(postgres_engine, account, [booked(first, label=label), booked(second, label=label)])
    with Session(postgres_engine) as session:
        rows: Sequence[m.Classification] = session.scalars(
            select(m.Classification).where(m.Classification.merchant_id == merchant_id)
        ).all()
        assert len(rows) == 2
        assert sorted(row.provenance for row in rows) == ["manual", "rule"]
        assert service.require(session, m.Classification, key).revision == revision
    assert sync(postgres_engine, account, [booked(first, "15.00", label)]) > 0
    with Session(postgres_engine) as session:
        record = service.require(session, m.Classification, key)
        out = service.classification_out(session, record)
        assert out.source_changed and out.review_state == "needs_review"
        assert record.provenance == "manual"
        assert record.revision == revision + 1
        assert out.allocations == [s.Split(category_id=category_id, amount=Decimal("-12.34"))]
        assert len(out.detail_links) == 1
        rule = service.counterparty_rule(session, "gls", service.normalize_label(label))
        assert rule is not None and rule.state == "insufficient"
    assert sync(postgres_engine, account, [booked(first, "15.00", label)]) == 0


def test_postgres_category_and_append_only_guards(postgres_engine: Engine) -> None:
    with Session(postgres_engine) as session, session.begin():
        parent = service.save_category(
            session,
            s.CategoryWrite(
                expected_revision=0,
                name="Synthetic Guard Parent",
                kind="expense",
            ),
        )
        child = service.save_category(
            session,
            s.CategoryWrite(
                expected_revision=0,
                name="Synthetic Guard Child",
                kind="expense",
                parent_id=parent.id,
            ),
        )
        parent_id, child_id = parent.id, child.id
        event_id = session.scalar(select(m.Audit.id).where(m.Audit.subject_id == parent_id))
        assert event_id is not None
    with pytest.raises(DBAPIError), Session(postgres_engine) as session, session.begin():
        session.execute(
            update(m.Category).where(m.Category.id == parent_id).values(parent_id=child_id)
        )
    with pytest.raises(DBAPIError), Session(postgres_engine) as session, session.begin():
        session.execute(update(m.Category).where(m.Category.id == child_id).values(kind="income"))
    with pytest.raises(DBAPIError), Session(postgres_engine) as session, session.begin():
        session.execute(delete(m.Audit).where(m.Audit.id == event_id))


def test_concurrent_first_correction_has_one_winner(
    postgres_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("PENGE_HOUSEHOLD_ENABLED", "true")
    account = str(uuid.uuid4())
    sync(postgres_engine, account, [booked(str(uuid.uuid4()), label=f"Synthetic {account}")])
    with Session(postgres_engine) as session, session.begin():
        key = session.scalar(
            select(m.SourceTransaction.id)
            .join(m.Account, m.SourceTransaction.account_id == m.Account.id)
            .where(m.Account.external_id == account)
            .limit(1)
        )
        assert key is not None
        category = service.save_category(
            session,
            s.CategoryWrite(
                expected_revision=0,
                name=f"Synthetic Concurrency {account}",
                kind="expense",
            ),
        )
        category_id = category.id

    def correct() -> int:
        try:
            with Session(postgres_engine) as session, session.begin():
                service.save_classification(
                    session,
                    key,
                    s.ClassificationWrite(
                        expected_revision=0,
                        treatment="expense",
                        explanation="synthetic concurrent edit",
                        allocations=[s.Split(category_id=category_id, amount=Decimal("-12.34"))],
                    ),
                )
            return 200
        except service.HouseholdError as exc:
            return int(exc.status)

    with ThreadPoolExecutor(max_workers=2) as workers:
        assert sorted(workers.map(lambda _: correct(), range(2))) == [200, 409]
    with Session(postgres_engine) as session:
        record = service.require(session, m.Classification, key)
        assert record.revision == 1
        assert (
            session.scalar(
                select(func.count())
                .select_from(m.Audit)
                .where(
                    m.Audit.subject_type == "classification",
                    m.Audit.subject_id == key,
                )
            )
            == 1
        )


@pytest.mark.parametrize("changed_field", ["date", "counterparty", "kind", "currency"])
def test_resync_reviews_every_reporting_snapshot_field(
    postgres_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
    changed_field: str,
) -> None:
    monkeypatch.setenv("PENGE_HOUSEHOLD_ENABLED", "true")
    account = str(uuid.uuid4())
    entry = str(uuid.uuid4())
    initial = booked(entry, label=f"Synthetic {account}")
    sync(postgres_engine, account, [initial])
    with Session(postgres_engine) as session, session.begin():
        key = session.scalar(
            select(m.SourceTransaction.id)
            .join(m.Account, m.SourceTransaction.account_id == m.Account.id)
            .where(m.Account.external_id == account)
            .limit(1)
        )
        assert key is not None
        category = service.save_category(
            session,
            s.CategoryWrite(
                expected_revision=0,
                name=f"Synthetic Snapshot {account}",
                kind="expense",
            ),
        )
        category_id = category.id
        service.save_classification(
            session,
            key,
            s.ClassificationWrite(
                expected_revision=0,
                treatment="expense",
                explanation="synthetic protected override",
                allocations=[s.Split(category_id=category_id, amount=Decimal("-12.34"))],
            ),
        )
    payload = initial.model_dump(mode="json")
    currency = "EUR"
    if changed_field == "date":
        payload["booking_date"] = "2026-06-02"
    elif changed_field == "counterparty":
        payload["creditor"] = {"name": "Synthetic Corrected Source Merchant"}
    elif changed_field == "kind":
        payload["credit_debit_indicator"] = "CRDT"
    else:
        currency = "DKK"
        payload["transaction_amount"] = {"amount": "12.34", "currency": currency}
    corrected = Transaction.model_validate(payload)
    sync(postgres_engine, account, [corrected], currency=currency)
    with Session(postgres_engine) as session:
        record = service.require(session, m.Classification, key)
        out = service.classification_out(session, record)
        assert record.revision == 2
        assert out.source_changed and out.review_state == "needs_review"
        assert out.provenance == "manual"
        assert out.allocations == [s.Split(category_id=category_id, amount=Decimal("-12.34"))]
    assert sync(postgres_engine, account, [corrected], currency=currency) == 0


def test_migration_downgrade_keeps_raw_facts(postgres_engine: Engine) -> None:
    """Disposable database only; round-trip removes only newly added tables."""
    assert DB_URL is not None
    with postgres_engine.connect() as connection:
        before = connection.scalar(select(func.count()).select_from(m.SourceTransaction))
    env = {**os.environ, "DATABASE_URL": DB_URL}
    for command in (
        ["alembic", "downgrade", "0007_account_metadata_overrides"],
        ["alembic", "upgrade", "head"],
    ):
        subprocess.run(command, cwd=ROOT, env=env, check=True, capture_output=True)  # noqa: S603
    with postgres_engine.connect() as connection:
        assert connection.scalar(select(func.count()).select_from(m.SourceTransaction)) == before
        assert connection.scalar(text("SELECT count(*) FROM household_category")) == 23
        subcategories = set(
            connection.scalars(
                text("SELECT name FROM household_category WHERE parent_id IS NOT NULL")
            ).all()
        )
        assert subcategories == {
            "Car",
            "Train & Transit",
            "Bike",
            "Private medical (PKV & Beihilfe)",
            "Club memberships",
        }
        assert (
            connection.scalar(
                text(
                    "SELECT count(*) FROM household_category "
                    "WHERE name = 'Donations' AND parent_id IS NULL"
                )
            )
            == 1
        )


def test_scope_downgrade_preserves_versions_and_manual_history(
    postgres_engine: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert DB_URL is not None
    monkeypatch.setenv("PENGE_HOUSEHOLD_ENABLED", "true")
    label = f"Synthetic shop {uuid.uuid4()}"
    account = str(uuid.uuid4())
    sync(postgres_engine, account, [booked(str(uuid.uuid4()), label=label) for _ in range(3)])
    with Session(postgres_engine) as session, session.begin():
        ids: Sequence[uuid.UUID] = session.scalars(
            select(m.SourceTransaction.id).where(m.SourceTransaction.counterparty == label)
        ).all()
        category = service.save_category(
            session, s.CategoryWrite(expected_revision=0, name="Synthetic rollback", kind="expense")
        )
        for key in ids[:2]:
            service.save_classification(
                session,
                key,
                s.ClassificationWrite(
                    expected_revision=0,
                    treatment="expense",
                    explanation="synthetic rollback evidence",
                    allocations=[s.Split(category_id=category.id, amount=Decimal("-12.34"))],
                ),
            )
        rule = service.counterparty_rule(session, "gls", service.normalize_label(label))
        assert rule and rule.state == "active"
        rule_id = rule.id
        audits: Sequence[uuid.UUID] = session.scalars(
            select(m.Audit.id).where(m.Audit.subject_id.in_(ids))
        ).all()
    env = {**os.environ, "DATABASE_URL": DB_URL}
    command = [sys.executable, "-m", "alembic", "downgrade", "b54348aa9275"]
    subprocess.run(  # noqa: S603 - fixed Alembic argv; guarded disposable database
        command,
        env=env,
        cwd=ROOT,
        check=True,
        capture_output=True,
        timeout=120,
    )
    try:
        with Session(postgres_engine) as session:
            owner = session.scalar(
                select(m.Merchant)
                .join(m.Rule, m.Rule.merchant_id == m.Merchant.id)
                .where(m.Rule.id == rule_id)
            )
            assert owner and owner.archived and not owner.confirmed
            assert (
                session.scalar(
                    select(m.Rule.state).where(
                        m.Rule.merchant_id == owner.id, m.Rule.version == owner.rule_version
                    )
                )
                == "disabled"
            )
            assert (
                session.scalar(
                    select(m.Classification.rule_id).where(
                        m.Classification.transaction_id == ids[2]
                    )
                )
                == rule_id
            )
            assert set(
                session.scalars(select(m.Audit.id).where(m.Audit.subject_id.in_(ids)))
            ) == set(audits)
            for key in ids[:2]:
                assert service.require(session, m.Classification, key).provenance == "manual"
    finally:
        upgrade_isolated_database(DB_URL)


def _ensure_seeded_category(
    postgres_engine: Engine,
    category_id: uuid.UUID,
    env: dict[str, str],
) -> None:
    assert DB_URL is not None
    with Session(postgres_engine) as session:
        missing = session.get(m.Category, category_id) is None
    if missing:
        command = [sys.executable, "-m", "alembic", "downgrade", "0007_account_metadata_overrides"]
        subprocess.run(  # noqa: S603 - fixed Alembic argv; guarded disposable database
            command,
            env=env,
            cwd=ROOT,
            check=True,
            capture_output=True,
            timeout=120,
        )
        upgrade_isolated_database(DB_URL)


def test_subcategory_seed_downgrade_preserves_referenced_categories(
    postgres_engine: Engine,
) -> None:
    assert DB_URL is not None
    car_id = uuid.uuid5(uuid.NAMESPACE_URL, "penge:household:expense:Transport/Car")
    bike_id = uuid.uuid5(uuid.NAMESPACE_URL, "penge:household:expense:Transport/Bike")
    env = {**os.environ, "DATABASE_URL": DB_URL}
    _ensure_seeded_category(postgres_engine, car_id, env)
    label = f"Synthetic garage {uuid.uuid4()}"
    account = str(uuid.uuid4())
    sync(postgres_engine, account, [booked(str(uuid.uuid4()), label=label)])
    with Session(postgres_engine) as session, session.begin():
        tx_id = session.scalar(
            select(m.SourceTransaction.id).where(m.SourceTransaction.counterparty == label)
        )
        assert tx_id is not None
        service.save_classification(
            session,
            tx_id,
            s.ClassificationWrite(
                expected_revision=0,
                treatment="expense",
                explanation="synthetic car allocation",
                allocations=[s.Split(category_id=car_id, amount=Decimal("-12.34"))],
            ),
        )
    command = [sys.executable, "-m", "alembic", "downgrade", "60d4897ea0af"]
    subprocess.run(  # noqa: S603 - fixed Alembic argv; guarded disposable database
        command,
        env=env,
        cwd=ROOT,
        check=True,
        capture_output=True,
        timeout=120,
    )
    try:
        with Session(postgres_engine) as session:
            assert session.get(m.Category, car_id) is not None
            assert session.get(m.Category, bike_id) is None
            classification = service.require(session, m.Classification, tx_id)
            assert service.classification_out(session, classification).allocations == [
                s.Split(category_id=car_id, amount=Decimal("-12.34"))
            ]
    finally:
        upgrade_isolated_database(DB_URL)
    with Session(postgres_engine) as session:
        assert session.get(m.Category, car_id) is not None
        assert session.get(m.Category, bike_id) is not None


def test_donations_and_memberships_downgrade_preserves_referenced_categories(
    postgres_engine: Engine,
) -> None:
    assert DB_URL is not None
    donations_id = uuid.uuid5(uuid.NAMESPACE_URL, "penge:household:expense:Donations")
    clubs_id = uuid.uuid5(uuid.NAMESPACE_URL, "penge:household:expense:Leisure/Club memberships")
    env = {**os.environ, "DATABASE_URL": DB_URL}
    _ensure_seeded_category(postgres_engine, donations_id, env)
    label = f"Synthetic charity {uuid.uuid4()}"
    account = str(uuid.uuid4())
    sync(postgres_engine, account, [booked(str(uuid.uuid4()), label=label)])
    with Session(postgres_engine) as session, session.begin():
        tx_id = session.scalar(
            select(m.SourceTransaction.id).where(m.SourceTransaction.counterparty == label)
        )
        assert tx_id is not None
        service.save_classification(
            session,
            tx_id,
            s.ClassificationWrite(
                expected_revision=0,
                treatment="expense",
                explanation="synthetic donation allocation",
                allocations=[s.Split(category_id=donations_id, amount=Decimal("-12.34"))],
            ),
        )
    command = [sys.executable, "-m", "alembic", "downgrade", "c884a9b4adca"]
    subprocess.run(  # noqa: S603 - fixed Alembic argv; guarded disposable database
        command,
        env=env,
        cwd=ROOT,
        check=True,
        capture_output=True,
        timeout=120,
    )
    try:
        with Session(postgres_engine) as session:
            assert session.get(m.Category, donations_id) is not None
            assert session.get(m.Category, clubs_id) is None
    finally:
        upgrade_isolated_database(DB_URL)
    with Session(postgres_engine) as session:
        assert session.get(m.Category, donations_id) is not None
        assert session.get(m.Category, clubs_id) is not None


def test_transfer_pair_default_and_downgrade_roundtrip(
    postgres_engine: Engine,
    clean_postgres_database: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert DB_URL is not None
    monkeypatch.setenv("PENGE_HOUSEHOLD_ENABLED", "true")
    env = {**os.environ, "DATABASE_URL": DB_URL}
    label = f"Synthetic transfer {uuid.uuid4()}"
    acct_a = str(uuid.uuid4())
    acct_b = str(uuid.uuid4())
    debit_tx = Transaction.model_validate(
        {
            "entry_reference": str(uuid.uuid4()),
            "transaction_amount": {"amount": "450.00", "currency": "EUR"},
            "credit_debit_indicator": "DBIT",
            "status": "BOOK",
            "booking_date": "2026-06-01",
            "creditor": {"name": label},
            "remittance_information": ["Umbuchung"],
        }
    )
    credit_tx = Transaction.model_validate(
        {
            "entry_reference": str(uuid.uuid4()),
            "transaction_amount": {"amount": "450.00", "currency": "EUR"},
            "credit_debit_indicator": "CRDT",
            "status": "BOOK",
            "booking_date": "2026-06-01",
            "debtor": {"name": label},
            "remittance_information": ["Umbuchung"],
        }
    )
    sync(postgres_engine, acct_a, [debit_tx])
    sync(postgres_engine, acct_b, [credit_tx])
    with Session(postgres_engine) as session:
        rows: list[m.Classification] = list(
            session.scalars(
                select(m.Classification)
                .join(
                    m.SourceTransaction, m.SourceTransaction.id == m.Classification.transaction_id
                )
                .where(m.SourceTransaction.counterparty == label)
            ).all()
        )
        assert len(rows) == 2
        assert all(
            row.treatment == "transfer"
            and row.provenance == "default"
            and row.default_source == "transfer_pair"
            for row in rows
        )
        tx_ids = [row.transaction_id for row in rows]

    command = [sys.executable, "-m", "alembic", "downgrade", "7588128af8c9"]
    subprocess.run(  # noqa: S603 - fixed Alembic argv; guarded disposable database
        command,
        env=env,
        cwd=ROOT,
        check=True,
        capture_output=True,
        timeout=120,
    )
    try:
        with Session(postgres_engine) as session:
            for tx_id in tx_ids:
                assert session.get(m.Classification, tx_id) is None
    finally:
        upgrade_isolated_database(DB_URL)
