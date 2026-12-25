"""Unit tests for outlier-resistant household expense drivers and 12M median baselines."""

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
from penge.analytics.household_drivers import (
    compute_expense_drivers,
    driver_fetch_since,
    shift_months,
)

DKK_PER_EUR = Decimal("7.5")


def _tx(
    tx_id: str,
    value_date: date,
    category_id: str | None,
    amount_eur: Decimal | None,
    *,
    treatment: AllocationTreatment = AllocationTreatment.EXPENSE,
    description: str = "Synthetic purchase",
    account_id: str = "acc-1",
    entity_id: str = "member-1",
) -> BankTransaction:
    native = amount_eur if amount_eur is not None else Decimal("-10.00")
    dkk = amount_eur * DKK_PER_EUR if amount_eur is not None else None
    return BankTransaction(
        transaction_id=tx_id,
        value_date=value_date,
        account_id=account_id,
        entity_id=entity_id,
        amount_native=native,
        currency="EUR",
        description=description,
        counterparty=description.upper(),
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
        Category(category_id="groceries", parent_id=None, kind="expense", name="Groceries"),
        Category(category_id="transport", parent_id=None, kind="expense", name="Transport"),
        Category(category_id="car", parent_id="transport", kind="expense", name="Car"),
        Category(category_id="train", parent_id="transport", kind="expense", name="Train"),
        Category(category_id="health", parent_id=None, kind="expense", name="Health"),
        Category(category_id="pkv", parent_id="health", kind="expense", name="PKV & Beihilfe"),
        Category(category_id="salary", parent_id=None, kind="income", name="Salary"),
    )


def test_median_baseline_resists_single_historical_outlier_and_detects_current_one_off() -> None:
    categories = _categories()
    txs: list[BankTransaction] = []

    # 12 baseline months: 2025-10 .. 2026-09
    # Groceries: steady 400 EUR/mo in baseline -> climbs to 520 EUR/mo in Q4 (structural drift!)
    # Car (child of Transport): 100 EUR/mo for 11 months + one huge 2000 EUR repair in 2026-02
    # -> median stays 100 EUR/mo (not ~258 EUR mean!).
    # In Q4 (2026-10..2026-12): Car has 100 EUR/mo + one 1500 EUR repair -> flagged as one_off!
    for idx in range(12):
        month = shift_months(date(2025, 10, 1), idx)
        txs.append(_tx(f"g-base-{idx}", month.replace(day=10), "groceries", Decimal("-400.00")))
        txs.append(_tx(f"c-base-{idx}", month.replace(day=12), "car", Decimal("-100.00")))
        txs.append(_tx(f"t-base-{idx}", month.replace(day=15), "train", Decimal("-50.00")))
    txs.append(
        _tx(
            "c-hist-spike",
            date(2026, 2, 20),
            "car",
            Decimal("-2000.00"),
            description="Historical repair",
        )
    )

    # Current 3-month window: 2026-10-01 .. 2026-12-31
    for idx, month in enumerate((date(2026, 10, 1), date(2026, 11, 1), date(2026, 12, 1))):
        # Multiple smaller grocery visits totalling 520 EUR/mo (not a single one-off!)
        txs.append(_tx(f"g-cur-a-{idx}", month.replace(day=5), "groceries", Decimal("-260.00")))
        txs.append(_tx(f"g-cur-b-{idx}", month.replace(day=18), "groceries", Decimal("-260.00")))
        txs.append(_tx(f"c-cur-{idx}", month.replace(day=12), "car", Decimal("-100.00")))
        txs.append(_tx(f"t-cur-{idx}", month.replace(day=15), "train", Decimal("-50.00")))
    txs.append(
        _tx(
            "c-cur-oneoff",
            date(2026, 11, 22),
            "car",
            Decimal("-1500.00"),
            description="Brake overhaul",
        )
    )

    report = compute_expense_drivers(
        txs,
        categories,
        since=date(2026, 10, 1),
        until=date(2026, 12, 31),
        baseline_months=12,
        history_start=date(2025, 10, 1),
    )

    assert report.months_in_window == Decimal(3)
    assert report.baseline_month_count == 12
    assert report.baseline_since == date(2025, 10, 1)
    assert report.baseline_until == date(2026, 9, 30)

    # Sorted by absolute EUR delta: Transport (+500/mo) first, Groceries (+120/mo) second.
    assert [node.category_id for node in report.categories] == ["transport", "groceries"]

    transport = report.categories[0]
    assert transport.baseline_median.eur.amount == Decimal("150.00")
    assert transport.current_monthly.eur.amount == Decimal("650.00")
    assert transport.delta_monthly.eur.amount == Decimal("500.00")
    assert transport.is_one_off is True
    assert transport.status == "one_off"
    assert transport.top_transaction is not None
    assert transport.top_transaction.description == "Brake overhaul"
    assert transport.top_transaction.share_of_gross_pct.eur == Decimal("76.9")

    # Child breakdown under Transport: Car drove +500/mo, Train stayed flat at 0.
    assert [child.category_id for child in transport.children] == ["car", "train"]
    car = transport.children[0]
    assert car.baseline_median.eur.amount == Decimal("100.00")
    assert car.current_monthly.eur.amount == Decimal("600.00")
    assert car.is_one_off is True
    train = transport.children[1]
    assert train.delta_monthly.eur.amount == Decimal("0.00")
    assert train.status == "normal"

    groceries = report.categories[1]
    assert groceries.baseline_median.eur.amount == Decimal("400.00")
    assert groceries.current_monthly.eur.amount == Decimal("520.00")
    assert groceries.delta_monthly.eur.amount == Decimal("120.00")
    assert groceries.delta_pct.eur == Decimal("30.0")
    assert groceries.is_one_off is False
    assert groceries.status == "above_normal"

    # Headline summary separates one-off impact (1500 / 3 = 500 EUR/mo) from steady run rate!
    assert report.summary.baseline_median.eur.amount == Decimal("550.00")
    assert report.summary.current_monthly.eur.amount == Decimal("1170.00")
    assert report.summary.one_off_impact_monthly.eur.amount == Decimal("500.00")
    assert report.summary.current_ex_one_offs_monthly.eur.amount == Decimal("670.00")
    assert report.summary.baseline_median.dkk.amount == Decimal("4125.00")


def test_excludes_passthrough_subcategory_and_never_pads_before_history_start() -> None:
    categories = _categories()
    txs = [
        # History starts 2026-07-05 -> only 3 baseline months (Jul, Aug, Sep), NOT 12!
        _tx("g-jul", date(2026, 7, 5), "groceries", Decimal("-300.00")),
        _tx("g-aug", date(2026, 8, 5), "groceries", Decimal("-320.00")),
        _tx("g-sep", date(2026, 9, 5), "groceries", Decimal("-340.00")),
        _tx("g-oct", date(2026, 10, 5), "groceries", Decimal("-310.00")),
        # Huge reimbursable PKV expense in October
        _tx("pkv-oct", date(2026, 10, 12), "pkv", Decimal("-1200.00"), description="Doctor"),
        # Regular health expense
        _tx("h-oct", date(2026, 10, 15), "health", Decimal("-40.00"), description="OTC"),
    ]

    report = compute_expense_drivers(
        txs,
        categories,
        since=date(2026, 10, 1),
        until=date(2026, 10, 31),
        baseline_months=12,
        history_start=date(2026, 7, 5),
        exclude_category_ids=frozenset({"pkv"}),
    )

    assert report.baseline_month_count == 3
    assert report.baseline_since == date(2026, 7, 1)
    assert report.baseline_until == date(2026, 9, 30)
    assert report.excluded_category_ids == ("pkv",)
    # Total excludes the 1200 EUR PKV bill (310 + 40 = 350 EUR).
    assert report.summary.current_monthly.eur.amount == Decimal("350.00")
    health = next(node for node in report.categories if node.category_id == "health")
    assert health.current_monthly.eur.amount == Decimal("40.00")
    assert health.children == ()

    # Sparkline has 12 slots, with None for months before 2026-07-01.
    groceries = next(node for node in report.categories if node.category_id == "groceries")
    assert len(groceries.sparkline) == 12
    assert groceries.sparkline[0].net_expenses is None
    assert groceries.sparkline[-1].net_expenses is not None
    assert groceries.sparkline[-1].net_expenses.eur.amount == Decimal("310.00")


def test_missing_fx_propagates_incompleteness_without_fabricating_zeros() -> None:
    categories = _categories()
    txs = [
        _tx("g-1", date(2026, 8, 5), "groceries", Decimal("-200.00")),
        _tx("g-2", date(2026, 9, 5), "groceries", None),
        _tx("g-3", date(2026, 10, 5), "groceries", Decimal("-250.00")),
    ]
    report = compute_expense_drivers(
        txs,
        categories,
        since=date(2026, 10, 1),
        until=date(2026, 10, 31),
        baseline_months=3,
        history_start=date(2026, 8, 1),
    )
    groceries = report.categories[0]
    assert groceries.current_monthly.eur.complete is True
    assert groceries.baseline_median.eur.complete is False
    assert groceries.baseline_median.eur.amount is None
    assert groceries.delta_monthly.eur.complete is False
    assert groceries.status == "insufficient_history"


def test_rejects_unknown_excluded_category() -> None:
    with pytest.raises(HouseholdReportingError, match="unknown excluded category"):
        compute_expense_drivers(
            [],
            _categories(),
            since=date(2026, 10, 1),
            until=date(2026, 10, 31),
            exclude_category_ids=frozenset({"does-not-exist"}),
        )


def test_driver_fetch_since_covers_baseline_and_sparkline() -> None:
    assert driver_fetch_since(
        since=date(2026, 10, 1),
        until=date(2026, 12, 31),
        baseline_months=12,
        sparkline_months=12,
    ) == date(2025, 10, 1)


def test_recurring_bill_inside_normal_range_is_not_flagged_as_one_off() -> None:
    categories = _categories()
    txs = [
        _tx("b1", date(2026, 7, 10), "groceries", Decimal("-90.00")),
        _tx("b2", date(2026, 8, 10), "groceries", Decimal("-100.00")),
        _tx("b3", date(2026, 9, 10), "groceries", Decimal("-110.00")),
        _tx("cur", date(2026, 10, 10), "groceries", Decimal("-101.00")),
    ]
    report = compute_expense_drivers(
        txs,
        categories,
        since=date(2026, 10, 1),
        until=date(2026, 10, 31),
        baseline_months=3,
        history_start=date(2026, 7, 1),
    )
    groceries = report.categories[0]
    assert groceries.is_one_off is False
    assert groceries.status == "normal"
    assert report.summary.one_off_impact_monthly.eur.amount == Decimal("0.00")


def test_flagged_descendant_contributes_to_headline_when_parent_is_diluted() -> None:
    categories = _categories()
    txs: list[BankTransaction] = []
    for idx in range(3):
        m = shift_months(date(2026, 7, 1), idx)
        txs.append(_tx(f"c-b-{idx}", m.replace(day=5), "car", Decimal("-50.00")))
        txs.append(_tx(f"t-b-{idx}", m.replace(day=6), "train", Decimal("-500.00")))
    for idx in range(3):
        m = shift_months(date(2026, 10, 1), idx)
        txs.append(_tx(f"c-c-{idx}", m.replace(day=5), "car", Decimal("-50.00")))
        txs.append(_tx(f"t-c-{idx}", m.replace(day=6), "train", Decimal("-500.00")))
    # 1500 EUR Car repair is >60% of Car (90.9%) but diluted below 60% in Transport (47.6%).
    txs.append(_tx("car-repair", date(2026, 11, 10), "car", Decimal("-1500.00")))

    report = compute_expense_drivers(
        txs,
        categories,
        since=date(2026, 10, 1),
        until=date(2026, 12, 31),
        baseline_months=3,
        history_start=date(2026, 7, 1),
    )
    transport = report.categories[0]
    car = next(child for child in transport.children if child.category_id == "car")
    assert transport.is_one_off is False
    assert car.is_one_off is True
    assert report.summary.one_off_impact_monthly.eur.amount == Decimal("500.00")


def test_partial_month_normalizes_by_covered_calendar_fraction() -> None:
    categories = _categories()
    txs = [
        _tx("b1", date(2026, 6, 5), "groceries", Decimal("-300.00")),
        _tx("b2", date(2026, 7, 5), "groceries", Decimal("-300.00")),
        _tx("b3", date(2026, 8, 5), "groceries", Decimal("-300.00")),
        _tx("cur", date(2026, 9, 5), "groceries", Decimal("-150.00")),
    ]
    report = compute_expense_drivers(
        txs,
        categories,
        since=date(2026, 9, 1),
        until=date(2026, 9, 15),
        baseline_months=3,
        history_start=date(2026, 6, 1),
    )
    assert report.months_in_window == Decimal("0.5000")
    assert report.summary.current_monthly.eur.amount == Decimal("300.00")
    assert report.summary.delta_monthly.eur.amount == Decimal("0.00")


def test_missing_fx_with_three_baseline_months_returns_insufficient_and_retains_activity() -> None:
    categories = _categories()
    txs = [
        _tx("b1", date(2026, 7, 5), "groceries", None),
        _tx("b2", date(2026, 8, 5), "groceries", None),
        _tx("b3", date(2026, 9, 5), "groceries", None),
    ]
    report = compute_expense_drivers(
        txs,
        categories,
        since=date(2026, 10, 1),
        until=date(2026, 10, 31),
        baseline_months=3,
        history_start=date(2026, 7, 1),
    )
    assert len(report.categories) == 1
    assert report.categories[0].category_id == "groceries"
    assert report.categories[0].status == "insufficient_history"


def test_top_transaction_ranks_with_single_consistent_currency() -> None:
    categories = _categories()
    # Complete DKK totals, incomplete EUR on second tx:
    # tx-big: EUR 100 / DKK 750; tx-small: EUR None / DKK 150.
    # Consistent DKK ranking picks tx-big (750 > 150), NOT tx-small (150 vs 100).
    txs = [
        _tx("b1", date(2026, 7, 5), "groceries", Decimal("-20.00")),
        _tx("b2", date(2026, 8, 5), "groceries", Decimal("-20.00")),
        _tx("b3", date(2026, 9, 5), "groceries", Decimal("-20.00")),
        BankTransaction(
            transaction_id="tx-big",
            value_date=date(2026, 10, 5),
            account_id="acc-1",
            entity_id="member-1",
            amount_native=Decimal("-750.00"),
            currency="DKK",
            description="Big DKK purchase",
            counterparty="SHOP A",
            allocations=(
                BankAllocation(
                    category_id="groceries",
                    treatment=AllocationTreatment.EXPENSE,
                    amount_native=Decimal("-750.00"),
                    amount_eur=Decimal("-100.00"),
                    amount_dkk=Decimal("-750.00"),
                ),
            ),
        ),
        BankTransaction(
            transaction_id="tx-small",
            value_date=date(2026, 10, 10),
            account_id="acc-1",
            entity_id="member-1",
            amount_native=Decimal("-150.00"),
            currency="DKK",
            description="Small DKK purchase missing EUR",
            counterparty="SHOP B",
            allocations=(
                BankAllocation(
                    category_id="groceries",
                    treatment=AllocationTreatment.EXPENSE,
                    amount_native=Decimal("-150.00"),
                    amount_eur=None,
                    amount_dkk=Decimal("-150.00"),
                ),
            ),
        ),
    ]
    report = compute_expense_drivers(
        txs,
        categories,
        since=date(2026, 10, 1),
        until=date(2026, 10, 31),
        baseline_months=3,
        history_start=date(2026, 7, 1),
    )
    groceries = report.categories[0]
    assert groceries.top_transaction is not None
    assert groceries.top_transaction.transaction_id == "tx-big"
    assert groceries.is_one_off is True
