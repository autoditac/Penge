"""Synthetic API journey (in-memory SQLite): hierarchy, exact split, audit."""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from decimal import Decimal
from typing import TYPE_CHECKING

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from penge.api.merchant_reference.store_models import ReferenceBase
from penge.household import models as m
from penge.household import schemas as s
from penge.household import service
from penge.household.models import Base, Category, Merchant
from tests.household.fixtures import another_movement, legacy_rule
from tests.household.test_api import household_client  # noqa: F401
from tests.household.test_service import (
    test_payment_detail_timestamp_comparison_normalizes_naive_utc as check_timestamp_comparison,
)
from tests.household.test_service import (
    test_payment_detail_upsert_is_idempotent_across_fresh_sessions as check_fresh_session_upsert,
)

if TYPE_CHECKING:
    from fastapi.testclient import TestClient
    from sqlalchemy.engine import Engine


@pytest.fixture
def engine() -> Iterator[Engine]:
    """Share one synthetic in-memory SQLite connection across API requests."""
    database = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(database)
    ReferenceBase.metadata.create_all(database)
    try:
        yield database
    finally:
        database.dispose()


def test_payment_detail_timestamp_regressions_in_memory(
    engine: Engine,
    session: Session,
    synthetic_sources: dict[str, uuid.UUID],
) -> None:
    """Exercise the foundation regressions without its file-backed engine fixture."""
    check_timestamp_comparison()
    check_fresh_session_upsert(engine, session, synthetic_sources)


def test_nested_category_split_and_audit_journey(
    household_client: TestClient,  # noqa: F811
    session: Session,
    synthetic_sources: dict[str, uuid.UUID],
) -> None:
    session.commit()
    root = household_client.post(
        "/household/categories",
        json={"expected_revision": 0, "name": "Synthetic Food", "kind": "expense"},
    ).json()
    child = household_client.post(
        "/household/categories",
        json={
            "expected_revision": 0,
            "name": "Synthetic Produce",
            "kind": "expense",
            "parent_id": root["id"],
        },
    ).json()
    assert child["parent_id"] == root["id"]

    path = f"/household/transactions/{synthetic_sources['gls']}/classification"
    saved = household_client.patch(
        path,
        json={
            "expected_revision": 0,
            "treatment": "expense",
            "allocations": [
                {"category_id": root["id"], "amount": "-2.00"},
                {"category_id": child["id"], "amount": "-10.34"},
            ],
            "explanation": "Synthetic exact split",
        },
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["source_amount"] == "-12.3400"

    bad = household_client.patch(
        path,
        json={
            "expected_revision": saved.json()["revision"],
            "treatment": "expense",
            "allocations": [{"category_id": root["id"], "amount": "-12.33"}],
            "explanation": "Synthetic non-conserving split",
        },
    )
    assert bad.status_code in {409, 422}, bad.text

    audit_response = household_client.get(
        "/household/audit", params={"subject_id": str(synthetic_sources["gls"])}
    )
    assert audit_response.status_code == 200, audit_response.text
    gls_audit = [
        event
        for event in audit_response.json()
        if event["subject_type"] == "classification"
        and event["subject_id"] == str(synthetic_sources["gls"])
        and event["action"] == "save"
        and event["after"]["revision"] == saved.json()["revision"]
    ]
    assert len(gls_audit) == 1
    assert gls_audit[0]["before"] is None
    undone = household_client.post(
        f"/household/transactions/{synthetic_sources['gls']}/undo",
        json={
            "expected_revision": saved.json()["revision"],
            "audit_id": gls_audit[0]["id"],
        },
    )
    assert undone.status_code == 200, undone.text
    restored = undone.json()
    assert restored["revision"] == saved.json()["revision"] + 1
    assert restored["treatment"] == "unclassified"
    assert restored["review_state"] == "unclassified"
    assert restored["provenance"] == "manual"
    assert restored["allocations"] == []
    assert restored["source_amount"] == saved.json()["source_amount"]


@pytest.mark.parametrize("concurrent_edit", [False, True])
def test_bulk_corrections_guard_selection_before_learning(
    household_client: TestClient,  # noqa: F811
    session: Session,
    synthetic_sources: dict[str, uuid.UUID],
    concurrent_edit: bool,
) -> None:
    first = synthetic_sources["gls"]
    selected = [first, another_movement(session, first), another_movement(session, first)]
    historical = another_movement(session, first)
    session.commit()
    category = household_client.post(
        "/household/categories",
        json={"expected_revision": 0, "name": "Synthetic groceries", "kind": "expense"},
    ).json()
    body = {
        "expected_revision": 0,
        "treatment": "expense",
        "allocations": [{"category_id": category["id"], "amount": "-12.34"}],
        "explanation": "Synthetic bulk correction",
    }
    if concurrent_edit:
        edit = household_client.patch(
            f"/household/transactions/{selected[-1]}/classification",
            json={"expected_revision": 0, "treatment": "excluded", "explanation": "Manual edit"},
        )
        assert edit.status_code == 200, edit.text
    response = household_client.patch(
        "/household/classifications",
        json=[{"transaction_id": str(key), "classification": body} for key in selected],
    )
    rows = [
        household_client.get(f"/household/transactions/{key}").json()["classification"]
        for key in [*selected, historical]
    ]
    if concurrent_edit:
        assert response.status_code == 409, response.text
        assert rows == [None, None, edit.json(), None]
        assert household_client.get("/household/rules").json() == []
    else:
        assert response.status_code == 200, response.text
        assert response.json() == len(selected)
        assert [row["provenance"] for row in rows] == ["manual", "manual", "manual", "rule"]
        assert all(
            row["revision"] == 1 and row["allocations"][0]["category_id"] == category["id"]
            for row in rows
        )


def test_rule_preview_requires_approval_and_preserves_manual_override(
    household_client: TestClient,  # noqa: F811
    session: Session,
    synthetic_sources: dict[str, uuid.UUID],
) -> None:
    session.commit()
    category_response = household_client.post(
        "/household/categories",
        json={"expected_revision": 0, "name": "Synthetic groceries", "kind": "expense"},
    )
    assert category_response.status_code == 201, category_response.text
    category_id = category_response.json()["id"]
    merchant_response = household_client.post(
        "/household/merchants",
        json={
            "expected_revision": 0,
            "name": "Synthetic Market",
            "identity_kind": "stable",
            "confirmed": True,
        },
    )
    assert merchant_response.status_code == 201, merchant_response.text
    merchant_id = merchant_response.json()["id"]
    for provider in synthetic_sources:
        alias = household_client.post(
            "/household/aliases",
            json={
                "expected_revision": 0,
                "merchant_id": merchant_id,
                "provider": provider,
                "label": "Synthetic Market",
                "confirmed": True,
            },
        )
        assert alias.status_code == 201, alias.text

    learned = household_client.patch(
        f"/household/transactions/{synthetic_sources['gls']}/classification",
        json={
            "expected_revision": 0,
            "treatment": "expense",
            "merchant_id": merchant_id,
            "identity_confirmed": True,
            "allocations": [{"category_id": category_id, "amount": "-12.34"}],
            "explanation": "Synthetic confirmed merchant correction",
        },
    )
    assert learned.status_code == 200, learned.text
    merchant = session.get(Merchant, uuid.UUID(merchant_id))
    category = session.get(Category, uuid.UUID(category_id))
    assert merchant and category
    legacy_rule(session, merchant, category)
    session.commit()
    rules = household_client.get("/household/rules", params={"merchant_id": merchant_id})
    assert rules.status_code == 200, rules.text
    [rule] = [row for row in rules.json() if row["state"] == "active"]
    preview = household_client.post(f"/household/rules/{rule['id']}/preview")
    assert preview.status_code == 201, preview.text
    assert {row["transaction_id"] for row in preview.json()["candidates"]} == {
        str(synthetic_sources["ebank"]),
        str(synthetic_sources["lunar"]),
    }
    for provider in ("ebank", "lunar"):
        unchanged = household_client.get(f"/household/transactions/{synthetic_sources[provider]}")
        assert unchanged.status_code == 200, unchanged.text
        assert unchanged.json()["classification"] is None

    manual = household_client.patch(
        f"/household/transactions/{synthetic_sources['ebank']}/classification",
        json={
            "expected_revision": 0,
            "treatment": "excluded",
            "explanation": "Synthetic protected human decision",
        },
    )
    assert manual.status_code == 200, manual.text
    stale = household_client.post(
        f"/household/previews/{preview.json()['id']}/apply", json={"approve": True}
    )
    assert stale.status_code == 409, stale.text
    unchanged = household_client.get(f"/household/transactions/{synthetic_sources['lunar']}")
    assert unchanged.json()["classification"] is None

    fresh = household_client.post(f"/household/rules/{rule['id']}/preview")
    assert fresh.status_code == 201, fresh.text
    assert [row["transaction_id"] for row in fresh.json()["candidates"]] == [
        str(synthetic_sources["lunar"])
    ]
    applied = household_client.post(
        f"/household/previews/{fresh.json()['id']}/apply", json={"approve": True}
    )
    assert applied.status_code == 200, applied.text
    assert applied.json()["applied"] is True
    protected = household_client.get(f"/household/transactions/{synthetic_sources['ebank']}")
    assert protected.json()["classification"] == manual.json()
    classified = household_client.get(f"/household/transactions/{synthetic_sources['lunar']}")
    assert classified.json()["classification"]["provenance"] == "rule"
    assert classified.json()["classification"]["allocations"] == [
        {"category_id": category_id, "amount": "-12.3400"}
    ]


def test_paypal_bidirectional_suggestions_and_search_before_pagination(
    household_client: TestClient,  # noqa: F811
    engine: Engine,
    synthetic_sources: dict[str, uuid.UUID],
) -> None:
    gls_key = synthetic_sources["gls"]
    ebank_key = synthetic_sources["ebank"]
    with Session(engine) as session, session.begin():
        gls_tx = session.get(m.SourceTransaction, gls_key)
        ebank_tx = session.get(m.SourceTransaction, ebank_key)
        assert gls_tx is not None and ebank_tx is not None
        # Push the PayPal bank movement behind a newer row to verify pre-pagination search.
        gls_tx.counterparty = "PayPal Europe S.a.r.l. et Cie S.C.A"
        gls_tx.description = "1055282765843/PP.6260.PP/., Ihr Einkauf bei"
        gls_tx.amount = Decimal("-19.95")
        gls_tx.ts = datetime(2026, 12, 18, 10, tzinfo=UTC)
        ebank_tx.ts = datetime(2026, 12, 20, 10, tzinfo=UTC)
        detail = service.upsert_payment_detail(
            session,
            s.PaymentDetailWrite(
                provider="paypal",
                source_account_id="DE:synthetic-paypal",
                external_id="pp-ext-1",
                ts=datetime(2026, 12, 16, tzinfo=UTC),
                amount=Decimal("-19.95"),
                currency="EUR",
                merchant_name="Example Bookshop",
                reference=None,
                event_kind="unknown",
            ),
        )
        detail_id = detail.id
        detail_revision = detail.revision

    # Searching by PayPal merchant name finds the older bank row before limit=1 pagination.
    found = household_client.get(
        "/household/transactions", params={"search": "Bookshop", "limit": 1}
    )
    assert found.status_code == 200, found.text
    rows = found.json()
    assert len(rows) == 1
    assert rows[0]["transaction_id"] == str(gls_key)
    assert rows[0]["suggested_payment_detail"]["merchant_name"] == "Example Bookshop"

    # A second eligible PayPal debit with the same amount/window breaks 1:1 uniqueness.
    with Session(engine) as session, session.begin():
        gls_tx = session.get(m.SourceTransaction, gls_key)
        assert gls_tx is not None
        second_tx = m.SourceTransaction(
            id=uuid.uuid4(),
            account_id=gls_tx.account_id,
            ts=datetime(2026, 12, 19, 10, tzinfo=UTC),
            amount=Decimal("-19.95"),
            kind="debit",
            counterparty="PayPal Europe S.a.r.l. et Cie S.C.A",
            description="Second purchase",
        )
        session.add(second_tx)
        second_key = second_tx.id

    ambiguous_first = household_client.get(f"/household/transactions/{gls_key}")
    ambiguous_second = household_client.get(f"/household/transactions/{second_key}")
    assert ambiguous_first.json()["suggested_payment_detail"] is None
    assert ambiguous_second.json()["suggested_payment_detail"] is None
    assert (
        household_client.get("/household/transactions", params={"search": "Bookshop"}).json() == []
    )

    # Explicitly approving the link makes the bank row searchable by linked PayPal merchant.
    category_id = household_client.post(
        "/household/categories",
        json={"expected_revision": 0, "name": "Books", "kind": "expense"},
    ).json()["id"]
    approved = household_client.patch(
        f"/household/transactions/{gls_key}/classification",
        json={
            "expected_revision": 0,
            "treatment": "expense",
            "allocations": [{"category_id": category_id, "amount": "-19.95"}],
            "detail_links": [
                {
                    "detail_id": str(detail_id),
                    "detail_revision": detail_revision,
                    "bank_amount": "-19.95",
                }
            ],
            "explanation": "Approved PayPal bookshop purchase",
        },
    )
    assert approved.status_code == 200, approved.text
    linked_search = household_client.get(
        "/household/transactions", params={"search": "Bookshop", "limit": 1}
    )
    assert linked_search.status_code == 200, linked_search.text
    assert [row["transaction_id"] for row in linked_search.json()] == [str(gls_key)]
