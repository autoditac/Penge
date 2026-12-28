"""Unit tests for cumulative and annual reimbursement tracking (PKV & Beihilfe)."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest

from penge.analytics.household import (
    AllocationTreatment,
    BankAllocation,
    BankTransaction,
    Category,
    HouseholdReportingError,
)
from penge.analytics.household_reimbursements import compute_reimbursements

DKK_PER_EUR = Decimal("7.5")


def _tx(
    tx_id: str,
    value_date: date,
    category_id: str,
    amount_eur: Decimal | None,
    *,
    treatment: AllocationTreatment,
    counterparty: str,
    description: str = "Synthetic medical item",
) -> BankTransaction:
    fallback_native = (
        Decimal("50.00") if treatment is AllocationTreatment.REFUND else Decimal("-50.00")
    )
    native = amount_eur if amount_eur is not None else fallback_native
    dkk = amount_eur * DKK_PER_EUR if amount_eur is not None else None
    return BankTransaction(
        transaction_id=tx_id,
        value_date=value_date,
        account_id="acc-1",
        entity_id="member-1",
        amount_native=native,
        currency="EUR",
        description=description,
        counterparty=counterparty,
        allocations=(
            BankAllocation(
                category_id=category_id,
                treatment=treatment,
                amount_native=native,
                amount_eur=amount_eur,
                amount_dkk=dkk,
            ),
        ),
    )


def _categories() -> tuple[Category, ...]:
    return (
        Category(category_id="health", parent_id=None, kind="expense", name="Health"),
        Category(
            category_id="pkv",
            parent_id="health",
            kind="expense",
            name="PKV & Beihilfe (DE)",
        ),
        Category(category_id="otc", parent_id="health", kind="expense", name="Non-reimbursable"),
        Category(category_id="salary", parent_id=None, kind="income", name="Salary"),
    )


def test_tracks_cross_year_advances_and_groups_beihilfe_and_debeka_payers() -> None:
    categories = _categories()
    txs = [
        # Nov 2025: 1000 EUR doctor bill
        _tx(
            "exp-1",
            date(2025, 11, 10),
            "pkv",
            Decimal("-1000.00"),
            treatment=AllocationTreatment.EXPENSE,
            counterparty="DR. MUSTERMANN",
            description="Arztrechnung",
        ),
        # Dec 2025: Debeka reimburses 500 EUR
        _tx(
            "reimb-debeka-1",
            date(2025, 12, 5),
            "pkv",
            Decimal("500.00"),
            treatment=AllocationTreatment.REFUND,
            counterparty="Debeka Krankenversicherung",
            description="Leistungserstattung",
        ),
        # Jan 2026: Beihilfe reimburses 450 EUR for the Nov 2025 bill
        _tx(
            "reimb-beihilfe-1",
            date(2026, 1, 15),
            "pkv",
            Decimal("450.00"),
            treatment=AllocationTreatment.REFUND,
            counterparty="Beihilfestelle",
            description="Beihilfe Erstattung",
        ),
        # Jan 2026: 200 EUR pharmacy bill (still open!)
        _tx(
            "exp-2",
            date(2026, 1, 20),
            "pkv",
            Decimal("-200.00"),
            treatment=AllocationTreatment.EXPENSE,
            counterparty="STADT APOTHEKE",
            description="Rezept",
        ),
        # Non-reimbursable health expense should NOT pollute PKV report
        _tx(
            "otc-1",
            date(2026, 1, 22),
            "otc",
            Decimal("-35.00"),
            treatment=AllocationTreatment.EXPENSE,
            counterparty="DROGERIE",
        ),
    ]

    report = compute_reimbursements(
        txs,
        categories,
        category_ids=["pkv"],
        since=date(2025, 1, 1),
        until=date(2026, 1, 31),
    )

    assert report.totals.gross_expenses.eur.amount == Decimal("1200.00")
    assert report.totals.total_reimbursements.eur.amount == Decimal("950.00")
    assert report.totals.open_advance.eur.amount == Decimal("250.00")
    assert report.totals.reimbursement_rate_pct.eur == Decimal("79.2")
    assert report.totals.expense_count == 2
    assert report.totals.reimbursement_count == 2

    # Payers grouped and sorted by amount descending
    assert [p.payer for p in report.totals.payers] == [
        "Debeka Krankenversicherung",
        "Beihilfestelle",
    ]
    assert report.totals.payers[0].amount.eur.amount == Decimal("500.00")
    assert report.totals.payers[0].share_of_expenses_pct.eur == Decimal("41.7")
    assert report.totals.payers[1].amount.eur.amount == Decimal("450.00")
    assert report.totals.payers[1].share_of_expenses_pct.eur == Decimal("37.5")

    # Yearly breakdown (2026 first, then 2025)
    assert [y.year for y in report.years] == [2026, 2025]
    y2026, y2025 = report.years
    assert y2025.totals.gross_expenses.eur.amount == Decimal("1000.00")
    assert y2025.totals.total_reimbursements.eur.amount == Decimal("500.00")
    assert y2025.totals.open_advance.eur.amount == Decimal("500.00")
    # In 2026, Beihilfe reimbursement (450) > 2026 expenses (200) -> open_advance = -250
    assert y2026.totals.open_advance.eur.amount == Decimal("-250.00")

    # Monthly cumulative running advance:
    # 2025-11: +1000 | 2025-12: +500 | 2026-01: 500 + 200 - 450 = +250
    assert [m.month for m in report.monthly] == [
        date(2025, 11, 1),
        date(2025, 12, 1),
        date(2026, 1, 1),
    ]
    assert [m.cumulative_open_advance.eur.amount for m in report.monthly] == [
        Decimal("1000.00"),
        Decimal("500.00"),
        Decimal("250.00"),
    ]
    assert report.total_items == 4
    assert report.items[0].transaction_id == "exp-2"


def test_merges_payer_case_variants_and_propagates_missing_fx() -> None:
    categories = _categories()
    txs = [
        _tx(
            "exp-1",
            date(2026, 2, 1),
            "pkv",
            Decimal("-400.00"),
            treatment=AllocationTreatment.EXPENSE,
            counterparty="Arztpraxis",
        ),
        _tx(
            "r1",
            date(2026, 2, 10),
            "pkv",
            Decimal("200.00"),
            treatment=AllocationTreatment.REFUND,
            counterparty="DEBEKA",
        ),
        _tx(
            "r2",
            date(2026, 2, 15),
            "pkv",
            None,
            treatment=AllocationTreatment.REFUND,
            counterparty="Debeka",
        ),
    ]

    report = compute_reimbursements(
        txs,
        categories,
        category_ids=["pkv"],
        since=date(2026, 1, 1),
        until=date(2026, 2, 28),
    )

    assert len(report.totals.payers) == 1
    assert report.totals.payers[0].payer == "Debeka"
    assert report.totals.payers[0].transaction_count == 2
    assert report.totals.total_reimbursements.eur.complete is False
    assert report.totals.open_advance.eur.complete is False
    assert report.totals.reimbursement_rate_pct.eur is None


def test_merges_payer_hyphenation_fugen_s_and_legal_suffix_variants() -> None:
    categories = _categories()
    txs = [
        _tx(
            "exp-1",
            date(2026, 2, 1),
            "pkv",
            Decimal("-2000.00"),
            treatment=AllocationTreatment.EXPENSE,
            counterparty="Arztpraxis",
        ),
        _tx(
            "r-hyphen",
            date(2026, 2, 10),
            "pkv",
            Decimal("800.00"),
            treatment=AllocationTreatment.REFUND,
            counterparty="Debeka Kranken-Versicherung-Verein a.G",
        ),
        _tx(
            "r-compound",
            date(2026, 2, 18),
            "pkv",
            Decimal("200.00"),
            treatment=AllocationTreatment.REFUND,
            counterparty="Debeka Krankenversicherungsverein a. G.",
        ),
    ]

    report = compute_reimbursements(
        txs,
        categories,
        category_ids=["pkv"],
        since=date(2026, 1, 1),
        until=date(2026, 2, 28),
    )

    assert len(report.totals.payers) == 1
    payer = report.totals.payers[0]
    assert payer.payer == "Debeka Krankenversicherungsverein a. G."
    assert payer.amount.eur.amount == Decimal("1000.00")
    assert payer.share_of_expenses_pct.eur == Decimal("50.0")
    assert payer.transaction_count == 2


def test_preserves_distinct_legal_forms_and_handles_separators_and_ordering() -> None:
    categories = _categories()
    txs = [
        _tx(
            "exp-1",
            date(2026, 2, 1),
            "pkv",
            Decimal("-1000.00"),
            treatment=AllocationTreatment.EXPENSE,
            counterparty="Arztpraxis",
        ),
        _tx(
            "r-gmbh-1",
            date(2026, 2, 5),
            "pkv",
            Decimal("100.00"),
            treatment=AllocationTreatment.REFUND,
            counterparty="EXAMPLE_HEALTH GmbH.",
        ),
        _tx(
            "r-gmbh-2",
            date(2026, 2, 6),
            "pkv",
            Decimal("150.00"),
            treatment=AllocationTreatment.REFUND,
            counterparty="Example Health GmbH",
        ),
        _tx(
            "r-ag",
            date(2026, 2, 7),
            "pkv",
            Decimal("200.00"),
            treatment=AllocationTreatment.REFUND,
            counterparty="Example Health AG",
        ),
        _tx(
            "r-nbhyphen",
            date(2026, 2, 8),
            "pkv",
            Decimal("50.00"),
            treatment=AllocationTreatment.REFUND,
            counterparty="Debeka Kranken\u2011Versicherung\u2011Verein a.G",
        ),
        _tx(
            "r-compound",
            date(2026, 2, 9),
            "pkv",
            Decimal("75.00"),
            treatment=AllocationTreatment.REFUND,
            counterparty="Debeka Krankenversicherungsverein a. G.",
        ),
    ]

    forward = compute_reimbursements(
        txs, categories, category_ids=["pkv"], since=date(2026, 1, 1), until=date(2026, 2, 28)
    )
    reversed_report = compute_reimbursements(
        list(reversed(txs)),
        categories,
        category_ids=["pkv"],
        since=date(2026, 1, 1),
        until=date(2026, 2, 28),
    )

    assert [p.payer for p in forward.totals.payers] == [
        "Example Health GmbH",
        "Example Health AG",
        "Debeka Krankenversicherungsverein a. G.",
    ]
    assert [p.payer for p in reversed_report.totals.payers] == [
        p.payer for p in forward.totals.payers
    ]
    assert forward.totals.payers[0].amount.eur.amount == Decimal("250.00")
    assert forward.totals.payers[1].amount.eur.amount == Decimal("200.00")
    assert forward.totals.payers[2].amount.eur.amount == Decimal("125.00")


def test_rejects_income_or_missing_categories() -> None:
    with pytest.raises(HouseholdReportingError, match="at least one expense category_id"):
        compute_reimbursements(
            [],
            _categories(),
            category_ids=[],
            since=date(2026, 1, 1),
            until=date(2026, 12, 31),
        )
    with pytest.raises(HouseholdReportingError, match="requires expense categories"):
        compute_reimbursements(
            [],
            _categories(),
            category_ids=["salary"],
            since=date(2026, 1, 1),
            until=date(2026, 12, 31),
        )
