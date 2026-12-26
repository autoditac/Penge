"""Default-first categorization (ADR-0060) on synthetic facts only."""

from __future__ import annotations

import json
import logging
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from decimal import Decimal
from functools import partial
from pathlib import Path
from typing import Literal

import pytest
from sqlalchemy import select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from penge.api.connections.config import ConnectionsConfig
from penge.household import cli, defaults, service
from penge.household import models as m
from penge.household import schemas as s
from penge.household.defaults import ReferenceIndex, Signals, clean_label, decide
from tests.household.fixtures import another_movement

EMPTY = ReferenceIndex()
ROOTS: dict[Literal["expense", "income"], tuple[str, ...]] = {
    "expense": (
        "Housing",
        "Groceries",
        "Dining",
        "Transport",
        "Children",
        "Health",
        "Insurance",
        "Shopping",
        "Leisure",
        "Travel",
        "Subscriptions",
        "Taxes/Fees",
        "Other",
    ),
    "income": ("Salary", "Benefits", "Interest/Dividends", "Other"),
}


debit = partial(Signals, Decimal("-12.34"))
credit = partial(Signals, Decimal("2500.00"))


# --------------------------------------------------------------------------- #
# Pure cascade
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(
    ("signals", "category", "source"),
    [
        (credit(bank_transaction_code="PMNT-RCDT-SALA"), "Salary", "bank_code"),
        (credit(bank_transaction_sub_code="INTR"), "Interest/Dividends", "bank_code"),
        (debit(bank_transaction_code="ACMT/MDOP/CHRG"), "Taxes/Fees", "bank_code"),
        (debit(merchant_category_code="5411"), "Groceries", "mcc"),
        (debit(merchant_category_code="5812"), "Dining", "mcc"),
        (debit(merchant_category_code="5912"), "Health", "mcc"),
        (debit(counterparty="Synthetic Wohnbau", description="Miete Juni"), "Housing", "keyword"),
        (credit(counterparty="Synthetic Employer", description="GEHALT 06"), "Salary", "keyword"),
    ],
)
def test_cascade_maps_unambiguous_signals(signals: Signals, category: str, source: str) -> None:
    decision = decide(signals, EMPTY)
    assert decision is not None
    assert (decision.category, decision.source) == (category, source)
    assert decision.explanation.startswith(
        f"default {source} (mapping v{defaults.MAPPING_VERSION}): "
    )


@pytest.mark.parametrize(
    "signals",
    [
        debit(merchant_category_code="6011"),
        debit(merchant_category_code="4829"),
        debit(merchant_category_code="7995"),
        debit(merchant_category_code="12AB"),
        credit(merchant_category_code="5411"),
        debit(bank_transaction_code="PMNT-RCDT-SALA"),
        debit(counterparty="Synthetic Store", description="purchase"),
        Signals(Decimal("0"), bank_transaction_code="CHRG"),
    ],
)
def test_cascade_leaves_unmapped_wrong_sign_and_zero_movements_unclassified(
    signals: Signals,
) -> None:
    assert decide(signals, EMPTY) is None


def test_bank_code_precedes_mcc_and_keywords() -> None:
    decision = decide(
        debit(
            bank_transaction_code="CHRG",
            merchant_category_code="5411",
            description="Miete",
        ),
        EMPTY,
    )
    assert decision is not None and decision.source == "bank_code"


@pytest.mark.parametrize(
    "label", ["PAYPAL EUROPE SARL ET CIE SCA", "PayPal Europe S.a.r.l. et Cie S.C.A"]
)
def test_processor_only_label_keeps_bank_code_but_skips_merchant_sources(label: str) -> None:
    reference = ReferenceIndex.build(uuid.uuid4(), [("PayPal", "brands/shop/supermarket")])
    transaction = m.SourceTransaction(
        amount=Decimal("-12.34"),
        counterparty=label,
        merchant_category_code="5411",
        description="Miete",
    )
    assert decide(service.default_signals(transaction), reference) is None
    transaction.bank_transaction_code = "CHRG"
    decision = decide(service.default_signals(transaction), reference)
    assert decision is not None and decision.source == "bank_code"


def test_ambiguous_keywords_are_skipped() -> None:
    assert decide(debit(description="Miete Versicherung"), EMPTY) is None


def test_unusable_category_falls_through_to_next_source() -> None:
    groceries = defaults.root_category_id("expense", "Groceries")
    decision = decide(
        debit(merchant_category_code="5411", description="Apotheke"),
        EMPTY,
        usable=lambda category_id: category_id != groceries,
    )
    assert decision is not None
    assert (decision.category, decision.source) == ("Health", "keyword")


@pytest.mark.parametrize(
    ("label", "cleaned"),
    [
        ("REWE Markt GmbH Fil. 1234", "rewe"),
        ("Netto A/S", "netto"),
        ("ALDI SAGT DANKE 042", "aldi"),
        ("Synthetic Bäckerei e.K.", "synthetic bäckerei"),
    ],
)
def test_clean_label_strips_legal_forms_store_numbers_and_noise(label: str, cleaned: str) -> None:
    assert clean_label(label) == cleaned


def test_reference_requires_one_mapped_category_path() -> None:
    reference = ReferenceIndex.build(
        uuid.uuid4(),
        [
            ("Synthetic Grocer", "brands/shop/supermarket"),
            ("Synthetic Grocer GmbH", "brands/shop/convenience"),
            ("Synthetic Twin", "brands/shop/supermarket"),
            ("Synthetic Twin", "brands/amenity/fast_food"),
            ("Synthetic Bank", "brands/amenity/bank"),
            ("X", "brands/shop/supermarket"),
        ],
    )
    decision = decide(debit(counterparty="SYNTHETIC GROCER FIL. 77"), reference)
    assert decision is not None
    assert (decision.category, decision.source) == ("Groceries", "reference")
    assert decide(debit(counterparty="Synthetic Twin"), reference) is None
    assert decide(debit(counterparty="Synthetic Bank"), reference) is None
    assert decide(debit(counterparty="X"), reference) is None
    assert decide(credit(counterparty="Synthetic Grocer"), reference) is None


def test_reference_matches_only_explicit_card_payment_descriptions() -> None:
    reference = ReferenceIndex.build(
        uuid.uuid4(),
        [
            ("ALDI", "brands/shop/supermarket"),
            ("Synthetic Fuel", "brands/amenity/fuel"),
        ],
    )
    for description in (
        "Kartenzahlung ALDI",
        "Kartenzahlung mit Karte: ALDI",
        "POS Zahlung ALDI Filiale Musterstadt 123",
    ):
        decision = decide(debit(description=description), reference)
        assert decision is not None
        assert (decision.category, decision.source) == ("Groceries", "reference")
        assert "card-payment description" in decision.explanation

    assert decide(debit(description="Überweisung ALDI"), reference) is None
    assert decide(debit(description="ALDI Kartenzahlung"), reference) is None
    assert decide(debit(description="Kartenzahlung Unbekannter Laden"), reference) is None
    assert (
        decide(
            debit(
                counterparty="PayPal Europe SARL ET CIE SCA",
                description="Kartenzahlung ALDI",
                processor_only=True,
            ),
            reference,
        )
        is None
    )


def test_reference_matches_brand_before_registered_store_operator_only() -> None:
    reference = ReferenceIndex.build(uuid.uuid4(), [("REWE", "brands/shop/supermarket")])
    exact_decision = decide(debit(counterparty="REWE Markt GmbH"), reference)
    decision = decide(debit(counterparty="REWE Hansen OHG"), reference)
    assert exact_decision is not None
    assert (exact_decision.category, exact_decision.source) == ("Groceries", "reference")
    assert decision is not None
    assert (decision.category, decision.source) == ("Groceries", "reference")
    assert decide(debit(counterparty="REWE Hansen"), reference) is None
    assert decide(debit(counterparty="REWE Bank"), reference) is None


@pytest.mark.parametrize("suffix", ["GbR", "e. K."])
def test_legal_suffix_does_not_count_toward_operator_limit(suffix: str) -> None:
    reference = ReferenceIndex.build(None, [("Synthetic Grocer", "brands/shop/supermarket")])
    operator = f"Alpha Beta Gamma {suffix}"
    decision = decide(debit(counterparty=f"Synthetic Grocer {operator}"), reference)
    assert decision is not None and decision.category == "Groceries"
    assert decide(debit(counterparty=f"Synthetic Grocer Delta {operator}"), reference) is None


def test_card_payment_prefers_full_store_name_over_shorter_alias() -> None:
    reference = ReferenceIndex.build(
        None,
        [("Synthetic", "brands/shop/supermarket"), ("Synthetic Store", "brands/shop/clothes")],
    )
    decision = decide(debit(description="Kartenzahlung Synthetic Store"), reference)
    assert decision is not None and decision.category == "Shopping"


@pytest.mark.parametrize(
    ("counterparty", "merchant"),
    [("Synthetic Twin", "Synthetic Fuel"), ("Synthetic Fuel", "Synthetic Twin")],
)
def test_ambiguous_alias_blocks_reference_from_either_field(
    counterparty: str, merchant: str
) -> None:
    reference = ReferenceIndex.build(
        None,
        [
            ("Synthetic Twin", "brands/shop/supermarket"),
            ("Synthetic Twin", "brands/amenity/fast_food"),
            ("Synthetic Fuel", "brands/amenity/fuel"),
        ],
    )
    signals = debit(counterparty=counterparty, description=f"Kartenzahlung {merchant}")
    assert decide(signals, reference) is None


def test_conflicting_counterparty_and_card_description_categories_are_ambiguous() -> None:
    reference = ReferenceIndex.build(
        uuid.uuid4(),
        [
            ("ALDI", "brands/shop/supermarket"),
            ("Synthetic Fuel", "brands/amenity/fuel"),
        ],
    )
    assert (
        decide(
            debit(counterparty="Synthetic Fuel", description="Kartenzahlung ALDI"),
            reference,
        )
        is None
    )


# --------------------------------------------------------------------------- #
# Service integration (SQLite projection)
# --------------------------------------------------------------------------- #


@pytest.fixture
def roots(session: Session) -> None:
    """Seed the uuid5 root categories the household migration creates."""
    for kind, names in ROOTS.items():
        for order, name in enumerate(names):
            session.add(
                m.Category(
                    id=defaults.root_category_id(kind, name),
                    name=name,
                    kind=kind,
                    sort_order=order,
                )
            )
    session.flush()


def set_facts(session: Session, key: uuid.UUID, **facts: str | None) -> None:
    transaction = session.get(m.SourceTransaction, key)
    assert transaction is not None
    for name, value in facts.items():
        setattr(transaction, name, value)
    session.flush()


def actions(session: Session, key: uuid.UUID) -> list[str]:
    return sorted(session.scalars(select(m.Audit.action).where(m.Audit.subject_id == key)))


@pytest.mark.usefixtures("roots")
def test_bank_sync_applies_default_and_recomputes_or_clears_on_change(
    session: Session, synthetic_sources: dict[str, uuid.UUID]
) -> None:
    key = synthetic_sources["gls"]
    set_facts(session, key, merchant_category_code="5411")
    assert service.on_bank_sync(session, inserted_ids=[key], changed_ids=[], reference=EMPTY) == 1
    record = service.require(session, m.Classification, key)
    out = service.classification_out(session, record)
    assert (out.provenance, out.default_source, out.treatment) == ("default", "mcc", "expense")
    assert out.allocations == [
        s.Split(
            category_id=defaults.root_category_id("expense", "Groceries"),
            amount=Decimal("-12.34"),
        )
    ]

    assert service.on_bank_sync(session, inserted_ids=[], changed_ids=[key], reference=EMPTY) == 0
    assert not service.apply_default(session, key, EMPTY)

    set_facts(session, key, merchant_category_code="5812")
    assert service.on_bank_sync(session, inserted_ids=[], changed_ids=[key], reference=EMPTY) == 1
    out = service.classification_out(session, record)
    assert out.allocations[0].category_id == defaults.root_category_id("expense", "Dining")
    assert out.revision == 2

    set_facts(session, key, merchant_category_code=None)
    assert service.on_bank_sync(session, inserted_ids=[], changed_ids=[key], reference=EMPTY) == 1
    assert session.get(m.Classification, key) is None
    assert (
        session.scalars(select(m.Allocation).where(m.Allocation.transaction_id == key)).all() == []
    )
    assert actions(session, key) == ["default_apply", "default_apply", "default_clear"]

    set_facts(session, key, merchant_category_code="5411")
    assert service.apply_default(session, key, EMPTY)
    assert service.require(session, m.Classification, key).revision > out.revision
    with pytest.raises(service.HouseholdError, match="revision conflict") as stale:
        service.save_classification(
            session,
            key,
            s.ClassificationWrite(
                expected_revision=out.revision, treatment="unclassified", explanation="stale edit"
            ),
        )
    assert stale.value.status == 409


@pytest.mark.usefixtures("roots")
def test_defaults_never_replace_manual_or_rule_decisions(
    session: Session, synthetic_sources: dict[str, uuid.UUID]
) -> None:
    key = synthetic_sources["gls"]
    set_facts(session, key, merchant_category_code="5411")
    other = defaults.root_category_id("expense", "Other")
    manual = service.save_classification(
        session,
        key,
        s.ClassificationWrite(
            expected_revision=0,
            treatment="expense",
            allocations=[s.Split(category_id=other, amount=Decimal("-12.34"))],
            explanation="synthetic human correction",
        ),
    )
    assert not service.apply_default(session, key, EMPTY)
    assert service.on_bank_sync(session, inserted_ids=[key], changed_ids=[], reference=EMPTY) == 0
    with pytest.raises(service.HouseholdError) as conflict:
        service.save_classification(
            session,
            key,
            s.ClassificationWrite(
                expected_revision=manual.revision,
                treatment="expense",
                allocations=[s.Split(category_id=other, amount=Decimal("-12.34"))],
                explanation="synthetic default",
            ),
            default_source="mcc",
        )
    assert conflict.value.status == 409
    assert manual.provenance == "manual" and manual.default_source is None


@pytest.mark.usefixtures("roots")
def test_active_rule_beats_default_on_insert(
    session: Session, synthetic_sources: dict[str, uuid.UUID]
) -> None:
    other = defaults.root_category_id("expense", "Other")
    first = synthetic_sources["gls"]
    for key in (first, another_movement(session, first)):
        service.save_classification(
            session,
            key,
            s.ClassificationWrite(
                expected_revision=0,
                treatment="expense",
                allocations=[s.Split(category_id=other, amount=Decimal("-12.34"))],
                explanation="synthetic human evidence",
            ),
        )
    key = another_movement(session, first)
    set_facts(session, key, merchant_category_code="5411")
    assert service.on_bank_sync(session, inserted_ids=[key], changed_ids=[], reference=EMPTY) == 1
    record = service.require(session, m.Classification, key)
    assert (record.provenance, record.default_source) == ("rule", None)
    assert not service.apply_default(session, key, EMPTY)


@pytest.mark.usefixtures("roots")
def test_defaults_do_not_learn_and_corrections_become_manual(
    session: Session, synthetic_sources: dict[str, uuid.UUID]
) -> None:
    for key in synthetic_sources.values():
        set_facts(session, key, merchant_category_code="5411")
    service.on_bank_sync(
        session, inserted_ids=list(synthetic_sources.values()), changed_ids=[], reference=EMPTY
    )
    assert session.scalars(select(m.Rule)).all() == []
    key = synthetic_sources["lunar"]
    record = service.require(session, m.Classification, key)
    corrected = service.save_classification(
        session,
        key,
        s.ClassificationWrite(
            expected_revision=record.revision,
            treatment="expense",
            allocations=[
                s.Split(
                    category_id=defaults.root_category_id("expense", "Dining"),
                    amount=Decimal("-12.34"),
                )
            ],
            explanation="synthetic correction",
        ),
    )
    assert (corrected.provenance, corrected.default_source) == ("manual", None)
    assert not service.apply_default(session, key, EMPTY)


@pytest.mark.usefixtures("roots")
def test_ineligible_movements_and_archived_categories_get_no_default(
    session: Session, synthetic_sources: dict[str, uuid.UUID]
) -> None:
    key = synthetic_sources["gls"]
    set_facts(session, key, merchant_category_code="5411")
    groceries = session.get(m.Category, defaults.root_category_id("expense", "Groceries"))
    assert groceries is not None
    groceries.archived = True
    session.flush()
    assert not service.apply_default(session, key, EMPTY)

    groceries.archived = False
    transaction = session.get(m.SourceTransaction, key)
    assert transaction is not None
    transaction.amount = Decimal("-12.345")
    session.flush()
    assert not service.apply_default(session, key, EMPTY)
    assert session.get(m.Classification, key) is None


# --------------------------------------------------------------------------- #
# Backfill command
# --------------------------------------------------------------------------- #


@pytest.fixture
def seeded_engine(engine: Engine) -> Iterator[Engine]:
    with Session(engine) as session, session.begin():
        for kind, names in ROOTS.items():
            for name in names:
                session.add(
                    m.Category(id=defaults.root_category_id(kind, name), name=name, kind=kind)
                )
        for index, (provider, mcc) in enumerate((("gls", "5411"), ("lunar", "6011"))):
            account = uuid.uuid4()
            session.add(m.Account(id=account, provider=provider, currency="EUR"))
            session.add(
                m.SourceTransaction(
                    id=uuid.uuid4(),
                    account_id=account,
                    ts=datetime(2026, 9, 1, 12, tzinfo=UTC),
                    amount=Decimal("-9.99"),
                    kind="card_payment",
                    counterparty=f"Synthetic Shop {index}",
                    merchant_category_code=mcc,
                )
            )
    yield engine


def test_backfill_dry_run_rolls_back_and_run_commits(seeded_engine: Engine, tmp_path: Path) -> None:
    config = ConnectionsConfig(
        enabled=True, redirect_url="https://penge.example.test/", refresh_state_dir=tmp_path
    )
    dry = cli.run(seeded_engine, dry_run=True, config=config)
    assert (dry.status, dry.dry_run, dry.considered, dry.written) == ("ok", True, 2, 1)
    assert dry.defaults_by_source == {"mcc": 1} and dry.without_default == 1
    with Session(seeded_engine) as session:
        assert session.scalars(select(m.Classification)).all() == []

    applied = cli.run(seeded_engine, dry_run=False, config=config)
    assert (applied.written, applied.defaults_by_source) == (1, {"mcc": 1})
    assert (tmp_path / "pending").exists()
    again = cli.run(seeded_engine, dry_run=False, config=config)
    assert (again.considered, again.written) == (2, 0)


def test_cli_refuses_when_household_is_disabled(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    root = logging.getLogger()
    monkeypatch.setattr(root, "handlers", list(root.handlers))
    monkeypatch.setattr(root, "level", root.level)
    monkeypatch.delenv("PENGE_HOUSEHOLD_ENABLED", raising=False)
    assert cli.main(["--dry-run"]) == 1
    summary = json.loads(capsys.readouterr().out)
    assert summary["error_code"] == "household_disabled" and summary["dry_run"] is True


# --------------------------------------------------------------------------- #
# German (EUR) health -> PKV & Beihilfe routing
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(
    ("signals", "expected_source"),
    [
        (debit(currency="EUR", merchant_category_code="5912"), "mcc"),
        (debit(currency="EUR", counterparty="Synthetic Apotheke"), "keyword"),
        (debit(currency="EUR", counterparty="PVS Rhein-Ruhr"), "keyword"),
        (debit(currency="EUR", counterparty="MVZ Musterstadt"), "keyword"),
        (debit(currency="EUR", counterparty="Labor Dr. Muster"), "keyword"),
        (debit(currency="EUR", counterparty="Zahnarzt Muster"), "keyword"),
    ],
)
def test_eur_health_expenses_route_to_pkv_subcategory(
    signals: Signals, expected_source: str
) -> None:
    decision = decide(signals, EMPTY)
    assert decision is not None
    assert decision.category_id == defaults.PKV_SUBCATEGORY_ID
    assert decision.effective_treatment == "expense"
    assert decision.source == expected_source
    assert "Health/Private medical (PKV & Beihilfe)" in decision.explanation


def test_eur_health_reference_routes_to_pkv_and_falls_back_when_archived() -> None:
    reference = ReferenceIndex.build(uuid.uuid4(), [("DocMorris", "brands/amenity/pharmacy")])
    sig = debit(currency="EUR", counterparty="DocMorris")
    decision = decide(sig, reference)
    assert decision is not None
    assert decision.category_id == defaults.PKV_SUBCATEGORY_ID
    assert decision.source == "reference"

    # When the PKV subcategory is archived/unavailable, fall back cleanly to Health root.
    fallback = decide(sig, reference, usable=lambda cid: cid != defaults.PKV_SUBCATEGORY_ID)
    assert fallback is not None
    assert fallback.category_id == defaults.root_category_id("expense", "Health")


@pytest.mark.parametrize(
    "signals",
    [
        debit(currency="DKK", merchant_category_code="5912"),
        debit(currency="DKK", counterparty="Synthetic Apotek"),
    ],
)
def test_dkk_health_expenses_stay_on_health_root(signals: Signals) -> None:
    decision = decide(signals, EMPTY)
    assert decision is not None
    assert decision.category_id == defaults.root_category_id("expense", "Health")


def test_eur_pkv_and_beihilfe_credits_classify_as_refunds_before_sala() -> None:
    beihilfe = credit(
        currency="EUR",
        bank_transaction_sub_code="SALA",
        counterparty="Synthetic Landesamt",
        description="Beihilfe Erstattung Bescheid 2026",
    )
    decision = decide(beihilfe, EMPTY)
    assert decision is not None
    assert decision.effective_treatment == "refund"
    assert decision.category_id == defaults.PKV_SUBCATEGORY_ID
    assert decision.source == "keyword"
    assert "refund -> Health/Private medical (PKV & Beihilfe)" in decision.explanation

    debeka_refund = credit(
        currency="EUR",
        counterparty="Debeka Krankenversicherungsverein",
        description="Leistungserstattung",
    )
    debeka_decision = decide(debeka_refund, EMPTY)
    assert debeka_decision is not None
    assert debeka_decision.effective_treatment == "refund"
    assert debeka_decision.category_id == defaults.PKV_SUBCATEGORY_ID

    # Regular SALA salary without Beihilfe stays Salary.
    salary = credit(
        currency="EUR",
        bank_transaction_sub_code="SALA",
        counterparty="Synthetic Landesamt",
        description="Bezuege 07/2026",
    )
    salary_decision = decide(salary, EMPTY)
    assert salary_decision is not None
    assert salary_decision.effective_treatment == "income"
    assert salary_decision.category == "Salary"

    # Debeka premium debit stays Insurance, not a medical refund.
    debeka_premium = debit(
        currency="EUR",
        counterparty="Debeka Krankenversicherungsverein",
        description="Beitrag 07/2026",
    )
    premium_decision = decide(debeka_premium, EMPTY)
    assert premium_decision is not None
    assert premium_decision.effective_treatment == "expense"
    assert premium_decision.category == "Insurance"

    # Non-medical Debeka credits (salary or Bausparkasse interest) stay income.
    debeka_salary = credit(
        currency="EUR",
        bank_transaction_sub_code="SALA",
        counterparty="Debeka Krankenversicherungsverein",
        description="Gehalt 07/2026",
    )
    debeka_salary_decision = decide(debeka_salary, EMPTY)
    assert debeka_salary_decision is not None
    assert debeka_salary_decision.effective_treatment == "income"
    assert debeka_salary_decision.category == "Salary"

    debeka_interest = credit(
        currency="EUR",
        bank_transaction_sub_code="INTR",
        counterparty="Debeka Bausparkasse",
        description="Zinsgutschrift 2026",
    )
    debeka_interest_decision = decide(debeka_interest, EMPTY)
    assert debeka_interest_decision is not None
    assert debeka_interest_decision.effective_treatment == "income"
    assert debeka_interest_decision.category == "Interest/Dividends"

    # When PKV is archived, Beihilfe tagged SALA falls back to Health refund (never Salary).
    health_root_id = defaults.root_category_id("expense", "Health")
    beihilfe_fallback = decide(
        beihilfe, EMPTY, usable=lambda cid: cid != defaults.PKV_SUBCATEGORY_ID
    )
    assert beihilfe_fallback is not None
    assert beihilfe_fallback.effective_treatment == "refund"
    assert beihilfe_fallback.category_id == health_root_id

    # When both PKV and Health root are unavailable, stay unclassified (never Salary).
    assert (
        decide(
            beihilfe,
            EMPTY,
            usable=lambda cid: cid not in (defaults.PKV_SUBCATEGORY_ID, health_root_id),
        )
        is None
    )


def test_apply_default_persists_pkv_expense_and_refund(
    session: Session, synthetic_sources: dict[str, uuid.UUID]
) -> None:
    session.add(
        m.Category(
            id=defaults.PKV_SUBCATEGORY_ID,
            name=defaults.PKV_SUBCATEGORY,
            kind="expense",
            parent_id=defaults.root_category_id("expense", "Health"),
            sort_order=0,
        )
    )
    session.flush()

    expense_key = synthetic_sources["gls"]
    set_facts(session, expense_key, counterparty="Synthetic Apotheke")
    assert service.apply_default(session, expense_key, EMPTY)
    expense_out = service.classification_out(
        session, service.require(session, m.Classification, expense_key)
    )
    assert expense_out.treatment == "expense"
    assert [a.category_id for a in expense_out.allocations] == [defaults.PKV_SUBCATEGORY_ID]

    refund_key = another_movement(session, expense_key, label="Synthetic Landesamt")
    refund_tx = session.get(m.SourceTransaction, refund_key)
    assert refund_tx is not None
    refund_tx.amount = Decimal("245.50")
    set_facts(
        session,
        refund_key,
        description="Beihilfe Erstattung",
        bank_transaction_sub_code="SALA",
    )
    assert service.apply_default(session, refund_key, EMPTY)
    refund_out = service.classification_out(
        session, service.require(session, m.Classification, refund_key)
    )
    assert refund_out.treatment == "refund"
    assert refund_out.allocations == [
        s.Split(category_id=defaults.PKV_SUBCATEGORY_ID, amount=Decimal("245.50"))
    ]
