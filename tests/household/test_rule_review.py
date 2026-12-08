"""Correction-driven rule activation and atomic historical reapplication."""

from __future__ import annotations

import uuid
from decimal import Decimal

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from penge.household import defaults, service
from penge.household import models as m
from penge.household import schemas as s
from tests.household.fixtures import another_movement
from tests.household.test_service import classification_body, create_category


def test_activation_conflict_fallback_and_reactivation_without_merchant(
    session: Session,
    synthetic_sources: dict[str, uuid.UUID],
) -> None:
    category = create_category(session, "First choice")
    other = create_category(session, "New choice")
    grocery = defaults.root_category_id("expense", "Groceries")
    session.add(m.Category(id=grocery, name="Groceries", kind="expense"))
    first = synthetic_sources["gls"]
    second = another_movement(session, first, label="  SYNTHETIC  Market  ")
    historical = another_movement(session, first)
    unmatched = another_movement(session, first)
    near_match = another_movement(session, first, label="Synthetic Market 2")
    amount = Decimal("-12.34")
    service.require(session, m.SourceTransaction, historical).merchant_category_code = "5411"
    session.flush()
    assert service.apply_default(session, historical, defaults.ReferenceIndex())

    def effective(key: uuid.UUID) -> s.ClassificationOut:
        return service.classification_out(session, service.require(session, m.Classification, key))

    service.save_classification(session, first, classification_body(category, amount))
    service.save_classification(session, first, classification_body(category, amount, revision=1))
    manual = effective(first)
    assert effective(historical).default_source == "mcc"
    assert session.get(m.Classification, unmatched) is None
    assert session.scalar(select(m.Merchant)) is None

    # Rolling back the triggering correction also rolls back the rule, audit and history.
    with session.begin_nested() as correction:
        service.save_classification(session, second, classification_body(category, amount))
        assert effective(historical).provenance == "rule"
        correction.rollback()
    assert effective(historical).provenance == "default"
    assert session.get(m.Classification, second) is None
    assert session.get(m.Classification, unmatched) is None

    service.save_classification(session, second, classification_body(category, amount))
    for key in (historical, unmatched):
        assert effective(key).provenance == "rule"
        assert effective(key).allocations == [s.Split(category_id=category.id, amount=amount)]
    assert effective(historical).revision == 2
    assert session.get(m.Classification, near_match) is None
    assert session.get(m.Classification, synthetic_sources["ebank"]) is None
    assert session.get(m.Classification, synthetic_sources["lunar"]) is None

    service.save_classification(session, second, classification_body(other, amount, revision=1))
    fallback = effective(historical)
    assert (fallback.provenance, fallback.default_source, fallback.revision) == (
        "default",
        "mcc",
        3,
    )
    assert fallback.allocations == [s.Split(category_id=grocery, amount=amount)]
    assert session.get(m.Classification, unmatched) is None
    assert effective(first) == manual
    third = another_movement(session, first)
    service.save_classification(session, third, classification_body(other, amount))
    assert effective(historical).provenance == "rule"
    assert effective(historical).allocations[0].category_id == other.id
    assert effective(unmatched).allocations[0].category_id == other.id
    assert effective(unmatched).revision == 2  # clearing a rule must not recycle its revision
    assert effective(first) == manual
    actions = session.scalars(
        select(m.Audit.action).where(m.Audit.subject_id == historical).order_by(m.Audit.created_at)
    ).all()
    assert actions == ["default_apply", "rule_apply", "default_apply", "rule_apply"]


@pytest.mark.parametrize("label", ["PAYPAL Europe S.a.r.l. et Cie, S.C.A.", "   "])
def test_unusable_labels_do_not_learn(
    session: Session, synthetic_sources: dict[str, uuid.UUID], label: str
) -> None:
    category = create_category(session, "Synthetic expense")
    for _ in range(2):
        key = another_movement(session, synthetic_sources["gls"], label=label)
        service.save_classification(session, key, classification_body(category, Decimal("-12.34")))
    assert session.scalar(select(m.Rule)) is None


@pytest.mark.parametrize("treatment", ["refund", "transfer"])
def test_refunds_and_transfers_do_not_supply_evidence(
    session: Session, synthetic_sources: dict[str, uuid.UUID], treatment: s.Treatment
) -> None:
    category = create_category(session, "Synthetic expense")
    for _ in range(2):
        key = another_movement(session, synthetic_sources["gls"])
        if treatment == "refund":
            service.require(session, m.SourceTransaction, key).amount = Decimal("12.34")
            body = classification_body(category, Decimal("12.34"), treatment="refund")
        else:
            body = s.ClassificationWrite(
                expected_revision=0, treatment="transfer", explanation="internal transfer"
            )
        service.save_classification(session, key, body)
    assert session.scalar(select(m.Rule)) is None


def test_processor_only_label_never_becomes_a_confirmed_alias(session: Session) -> None:
    merchant = service.save_merchant(
        session,
        s.MerchantWrite(
            expected_revision=0,
            name="Synthetic Grocer",
            identity_kind="stable",
            confirmed=True,
        ),
    )
    with pytest.raises(service.HouseholdError, match="processor-only"):
        service.save_alias(
            session,
            s.AliasWrite(
                expected_revision=0,
                merchant_id=merchant.id,
                provider="gls",
                label="PAYPAL Europe S.a.r.l. et Cie, S.C.A.",
                confirmed=True,
            ),
        )
