"""Unit and route tests for the annual Penge Wrapped endpoint (ADR-0080)."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient

from penge.analytics.household import (
    AllocationTreatment,
    BankAllocation,
    BankTransaction,
    Category,
    PaymentDetail,
    PaymentDetailAllocation,
    PaymentEventKind,
)
from penge.api import data
from penge.api.app import create_app
from penge.api.wrapped import build_wrapped_response, resolve_default_wrapped_year
from penge.household.defaults import PKV_SUBCATEGORY_ID


def _make_categories() -> tuple[Category, ...]:
    return (
        Category("cat-sal", None, "income", "Salary", 1, False, 1),
        Category("cat-groc", None, "expense", "Groceries", 1, False, 1),
        Category("cat-din", None, "expense", "Dining", 2, False, 1),
        Category("cat-house", None, "expense", "Housing", 3, False, 1),
        Category("cat-shop", None, "expense", "Shopping", 4, False, 1),
        Category("cat-sub", None, "expense", "Subscriptions", 5, False, 1),
        Category("cat-health", None, "expense", "Health", 6, False, 1),
        Category(
            "cat-pkv",
            "cat-health",
            "expense",
            "Private medical (PKV & Beihilfe)",
            1,
            False,
            1,
        ),
    )


def _expense_tx(
    tx_id: str,
    day: date,
    cat_id: str,
    eur: str,
    *,
    counterparty: str = "Demo Merchant",
    currency: str = "EUR",
    paypal_merchant: str | None = None,
) -> BankTransaction:
    amt_eur = -Decimal(eur)
    amt_dkk = (amt_eur * Decimal("7.46")).quantize(Decimal("0.01"))
    native = amt_eur if currency == "EUR" else amt_dkk
    details: tuple[PaymentDetailAllocation, ...] = ()
    if paypal_merchant is not None:
        details = (
            PaymentDetailAllocation(
                detail=PaymentDetail(
                    detail_id=f"det-{tx_id}",
                    external_reference=f"ext-{tx_id}",
                    revision=1,
                    amount=native,
                    currency=currency,
                    event_kind=PaymentEventKind.PURCHASE,
                    merchant_name=paypal_merchant,
                    reference=None,
                    source_date=day,
                ),
                bank_amount=native,
                detail_revision=1,
                approved=True,
            ),
        )
    return BankTransaction(
        transaction_id=tx_id,
        value_date=day,
        account_id="acct-cash",
        entity_id="ent-1",
        amount_native=native,
        currency=currency,
        allocations=(
            BankAllocation(
                category_id=cat_id,
                treatment=AllocationTreatment.EXPENSE,
                amount_native=native,
                amount_eur=amt_eur,
                amount_dkk=amt_dkk,
            ),
        ),
        payment_details=details,
        description=counterparty,
        counterparty=counterparty,
    )


def _income_tx(tx_id: str, day: date, eur: str) -> BankTransaction:
    amt_eur = Decimal(eur)
    amt_dkk = (amt_eur * Decimal("7.46")).quantize(Decimal("0.01"))
    return BankTransaction(
        transaction_id=tx_id,
        value_date=day,
        account_id="acct-cash",
        entity_id="ent-1",
        amount_native=amt_eur,
        currency="EUR",
        allocations=(
            BankAllocation(
                category_id="cat-sal",
                treatment=AllocationTreatment.INCOME,
                amount_native=amt_eur,
                amount_eur=amt_eur,
                amount_dkk=amt_dkk,
            ),
        ),
        description="Monthly Salary",
        counterparty="Example Employer",
    )


def test_resolve_default_wrapped_year_prefers_latest_completed() -> None:
    assert resolve_default_wrapped_year([2027, 2026, 2025], today=date(2027, 1, 1)) == 2026
    assert resolve_default_wrapped_year([2027], today=date(2027, 1, 1)) == 2027
    assert resolve_default_wrapped_year([], today=date(2027, 1, 1)) == 2026


def test_build_wrapped_response_computes_metrics_benchmarks_wins_and_watchouts() -> None:
    categories = _make_categories()
    net_worth_rows = [
        {
            "as_of": date(2026, 1, 1),
            "balance_eur": Decimal("280000"),
            "balance_dkk": Decimal("2088800"),
        },
        {
            "as_of": date(2026, 6, 30),
            "balance_eur": Decimal("340000"),
            "balance_dkk": Decimal("2536400"),
        },
        {
            "as_of": date(2026, 11, 30),
            "balance_eur": Decimal("365000"),
            "balance_dkk": Decimal("2722900"),
        },
        {
            "as_of": date(2026, 12, 31),
            "balance_eur": Decimal("360000"),
            "balance_dkk": Decimal("2685600"),
        },
    ]
    household_returns_rows = [
        {
            "as_of": date(2026, 1, 2),
            "begin_mv_eur": Decimal("280000"),
            "end_mv_eur": Decimal("335000"),
            "onboarding_eur": Decimal("0"),
            "net_flow_eur": Decimal("20000"),
            "return_factor_eur": Decimal("1.1166667"),
            "begin_mv_dkk": Decimal("2088800"),
            "end_mv_dkk": Decimal("2499100"),
            "onboarding_dkk": Decimal("0"),
            "net_flow_dkk": Decimal("149200"),
            "return_factor_dkk": Decimal("1.1166667"),
        },
        {
            "as_of": date(2026, 12, 31),
            "begin_mv_eur": Decimal("335000"),
            "end_mv_eur": Decimal("360000"),
            "onboarding_eur": Decimal("0"),
            "net_flow_eur": Decimal("10000"),
            "return_factor_eur": Decimal("1.0434783"),
            "begin_mv_dkk": Decimal("2499100"),
            "end_mv_dkk": Decimal("2685600"),
            "onboarding_dkk": Decimal("0"),
            "net_flow_dkk": Decimal("74600"),
            "return_factor_dkk": Decimal("1.0434783"),
        },
    ]
    account_returns_rows = [
        {
            "scope_key": "acct-etf",
            "as_of": date(2026, 12, 31),
            "begin_mv_eur": Decimal("100000"),
            "end_mv_eur": Decimal("118000"),
            "onboarding_eur": Decimal("0"),
            "net_flow_eur": Decimal("0"),
            "return_factor_eur": Decimal("1.18"),
            "begin_mv_dkk": Decimal("746000"),
            "end_mv_dkk": Decimal("880280"),
            "onboarding_dkk": Decimal("0"),
            "net_flow_dkk": Decimal("0"),
            "return_factor_dkk": Decimal("1.18"),
        },
    ]
    accounts = [
        {
            "account_id": "acct-cash",
            "name": "Example Checking",
            "provider": "gls",
            "kind": "checking",
        },
        {
            "account_id": "acct-etf",
            "name": "Example ETF Depot",
            "provider": "nordnet",
            "kind": "aktiedepot",
        },
        {
            "account_id": "acct-home",
            "name": "Example Home",
            "provider": "manual",
            "kind": "real_estate",
        },
    ]
    year_end_balances = [
        {
            "account_id": "acct-cash",
            "balance_eur": Decimal("70000"),
            "balance_dkk": Decimal("522200"),
        },
        {
            "account_id": "acct-etf",
            "balance_eur": Decimal("150000"),
            "balance_dkk": Decimal("1119000"),
        },
        {
            "account_id": "acct-home",
            "balance_eur": Decimal("140000"),
            "balance_dkk": Decimal("1044400"),
        },
    ]

    txns = [
        _income_tx("inc-1", date(2026, 1, 30), "50000"),
        _income_tx("inc-2", date(2026, 7, 30), "50000"),
        _expense_tx(
            "exp-1",
            date(2026, 2, 10),
            "cat-groc",
            "9000",
            counterparty="Bio Market",
            currency="DKK",
        ),
        _expense_tx("exp-2", date(2026, 3, 12), "cat-din", "3000", counterparty="Cafe Nord"),
        _expense_tx(
            "exp-3",
            date(2026, 4, 15),
            "cat-house",
            "4000",
            counterparty="District Heating",
            currency="DKK",
        ),
        _expense_tx(
            "exp-4",
            date(2026, 5, 20),
            "cat-shop",
            "8000",
            counterparty="PayPal Europe",
            paypal_merchant="Online Shop Co",
        ),
        _expense_tx("exp-5", date(2026, 6, 18), "cat-sub", "3500", counterparty="Media Sub"),
        _expense_tx("exp-6", date(2026, 8, 5), "cat-pkv", "6500", counterparty="Clinic Example"),
    ]

    resp = build_wrapped_response(
        year=2026,
        available_years=[2026, 2025],
        net_worth_rows=net_worth_rows,
        household_returns_rows=household_returns_rows,
        account_returns_rows=account_returns_rows,
        accounts=accounts,
        year_end_balances=year_end_balances,
        transactions=txns,
        categories=categories,
        fee_rows=[{"fees_eur": Decimal("750"), "fees_dkk": Decimal("5595")}],
    )

    assert resp.year == 2026
    assert resp.available_years == [2026, 2025]
    assert resp.headline.start_net_worth.eur == Decimal("280000.00")
    assert resp.headline.end_net_worth.eur == Decimal("360000.00")
    assert resp.headline.peak_date == date(2026, 11, 30)
    assert resp.headline.net_worth_delta.eur == Decimal("80000.00")

    # Contributions = 30k, Market gain = 50k > 30k -> achievement earned
    assert resp.wealth_engine.net_contributions.eur == Decimal("30000.00")
    assert resp.wealth_engine.market_gain.eur == Decimal("50000.00")
    assert resp.wealth_engine.best_account is not None
    assert resp.wealth_engine.best_account.account_id == "acct-etf"
    assert resp.wealth_engine.best_account.twr_eur_pct == Decimal("18.00")
    assert {s.asset_class for s in resp.wealth_engine.asset_classes} == {
        "investments",
        "real_estate",
        "cash",
    }

    # Cashflow excludes PKV pass-through (exp-6: 6,500):
    # 100k income - 27.5k spending = 72.5k surplus -> 72.5% savings rate
    assert resp.cashflow.total_income.eur == Decimal("100000.00")
    assert resp.cashflow.net_spending.eur == Decimal("27500.00")
    assert resp.cashflow.savings_rate_pct == Decimal("72.5")

    # PayPal payment detail overrides generic processor label; PKV clinic is excluded from habits
    merchant_labels = {m.label for m in resp.spending_dna.top_merchants_by_spend}
    assert "Online Shop Co" in merchant_labels
    assert "PayPal Europe" not in merchant_labels
    assert "Clinic Example" not in merchant_labels
    assert resp.spending_dna.biggest_spending_day is not None
    assert resp.spending_dna.biggest_spending_day.top_label != "Clinic Example"

    # Achievements earned
    win_codes = {w.code for w in resp.achievements}
    assert {
        "savings_superstar",
        "market_outearned_contributions",
        "net_worth_milestone",
        "double_digit_twr",
        "low_housing_burden",
        "high_classification_hygiene",
    }.issubset(win_codes)

    # All 6 Danmarks Statistik benchmarks present
    bench_ids = {b.id for b in resp.dk_benchmarks}
    assert bench_ids == {
        "dk_net_worth_vs_median",
        "dk_net_worth_vs_mean",
        "dk_savings_rate",
        "dk_annual_spending",
        "dk_groceries_share",
        "dk_housing_share",
    }

    # Watchouts detected
    watchout_codes = {w.code for w in resp.watchouts}
    assert {
        "cash_drag",
        "food_dining_spike",
        "pkv_reimbursement_gap",
        "subscription_creep",
        "shopping_concentration",
        "fee_and_tax_drag",
        "single_account_concentration",
    }.issubset(watchout_codes)


def test_build_wrapped_response_handles_empty_year() -> None:
    resp = build_wrapped_response(
        year=2024,
        available_years=[],
        net_worth_rows=[],
        household_returns_rows=[],
        account_returns_rows=[],
        accounts=[],
        year_end_balances=[],
        transactions=[],
        categories=(),
        fee_rows=[],
    )
    assert resp.year == 2024
    assert resp.coverage_days == 0
    assert resp.headline.end_net_worth.eur is None
    assert resp.cashflow.savings_rate_pct is None
    assert resp.dk_benchmarks == []
    assert resp.watchouts == []


def test_wrapped_integrity_guards() -> None:
    """Regression tests for completeness, opening anchors, and net daily spend."""
    categories = _make_categories()

    # 1. Dec 31 prior-year opening anchor captures Jan 1 changes without inflating coverage_days.
    # 2. Separate EUR and DKK delta percentages when FX shifts across the year.
    net_worth_rows = [
        {
            "as_of": date(2025, 12, 31),
            "balance_eur": Decimal("100000"),
            "balance_dkk": Decimal("745000"),
        },
        {
            "as_of": date(2026, 1, 1),
            "balance_eur": Decimal("101000"),
            "balance_dkk": Decimal("752450"),
        },
        {
            "as_of": date(2026, 12, 31),
            "balance_eur": Decimal("110000"),
            "balance_dkk": Decimal("836000"),
        },
    ]
    # 3. Non-handover positive-capital row with return_factor=None (unknown PFA flows)
    #    comprising >10% of the window fails closed so pension contributions are never
    #    misclassified as market gain; strict TWR also fails closed.
    household_returns_rows = [
        {
            "as_of": date(2026, 6, 1),
            "begin_mv_eur": Decimal("100000"),
            "end_mv_eur": Decimal("105000"),
            "onboarding_eur": Decimal("0"),
            "net_flow_eur": Decimal("2000"),
            "return_factor_eur": Decimal("1.0294118"),
            "is_pfa_handover": False,
            "begin_mv_dkk": Decimal("746000"),
            "end_mv_dkk": Decimal("783300"),
            "onboarding_dkk": Decimal("0"),
            "net_flow_dkk": Decimal("14920"),
            "return_factor_dkk": Decimal("1.0294118"),
        },
        {
            "as_of": date(2026, 12, 30),
            "begin_mv_eur": Decimal("105000"),
            "end_mv_eur": Decimal("108000"),
            "onboarding_eur": Decimal("0"),
            "net_flow_eur": Decimal("0"),
            "return_factor_eur": None,
            "is_pfa_handover": False,
            "begin_mv_dkk": Decimal("783300"),
            "end_mv_dkk": Decimal("805680"),
            "onboarding_dkk": Decimal("0"),
            "net_flow_dkk": Decimal("0"),
            "return_factor_dkk": None,
        },
    ]

    # 4. Same-day refunded €1,000 purchase must NOT outrank another day's €200 expense.
    # 5. Unclassified €120 debit + €2,400 credit appear in January monthly totals.
    # 6. Unreconciled PayPal detail does not override bank counterparty.
    unreconciled_paypal = BankTransaction(
        transaction_id="tx-unrec",
        value_date=date(2026, 3, 5),
        account_id="acct-cash",
        entity_id="ent-1",
        amount_native=Decimal("-200.00"),
        currency="EUR",
        allocations=(
            BankAllocation(
                category_id="cat-shop",
                treatment=AllocationTreatment.EXPENSE,
                amount_native=Decimal("-200.00"),
                amount_eur=Decimal("-200.00"),
                amount_dkk=Decimal("-1492.00"),
            ),
        ),
        payment_details=(
            PaymentDetailAllocation(
                detail=PaymentDetail(
                    detail_id="det-stale",
                    external_reference="ext-stale",
                    revision=2,
                    amount=Decimal("-200.00"),
                    currency="EUR",
                    event_kind=PaymentEventKind.PURCHASE,
                    merchant_name="Stale Merchant",
                    source_date=date(2026, 3, 5),
                ),
                bank_amount=Decimal("-200.00"),
                detail_revision=1,  # revision mismatch -> stale!
                approved=True,
            ),
        ),
        description="PayPal Europe",
        counterparty="PayPal Europe",
    )
    refund_same_day = BankTransaction(
        transaction_id="tx-ref-1000",
        value_date=date(2026, 2, 10),
        account_id="acct-cash",
        entity_id="ent-1",
        amount_native=Decimal("1000.00"),
        currency="EUR",
        allocations=(
            BankAllocation(
                category_id="cat-shop",
                treatment=AllocationTreatment.REFUND,
                amount_native=Decimal("1000.00"),
                amount_eur=Decimal("1000.00"),
                amount_dkk=Decimal("7460.00"),
            ),
        ),
        description="Refund",
        counterparty="Store A",
    )
    unclassified_jan_debit = BankTransaction(
        transaction_id="tx-unc-deb",
        value_date=date(2026, 1, 15),
        account_id="acct-cash",
        entity_id="ent-1",
        amount_native=Decimal("-120.00"),
        currency="EUR",
        allocations=(
            BankAllocation(
                category_id=None,
                treatment=AllocationTreatment.UNCLASSIFIED,
                amount_native=Decimal("-120.00"),
                amount_eur=Decimal("-120.00"),
                amount_dkk=Decimal("-895.20"),
            ),
        ),
        description="Unclassified Debit",
        counterparty="Unknown Debit",
    )
    unclassified_jan_credit = BankTransaction(
        transaction_id="tx-unc-crd",
        value_date=date(2026, 1, 20),
        account_id="acct-cash",
        entity_id="ent-1",
        amount_native=Decimal("2400.00"),
        currency="EUR",
        allocations=(
            BankAllocation(
                category_id=None,
                treatment=AllocationTreatment.UNCLASSIFIED,
                amount_native=Decimal("2400.00"),
                amount_eur=Decimal("2400.00"),
                amount_dkk=Decimal("17904.00"),
            ),
        ),
        description="Unclassified Credit",
        counterparty="Unknown Credit",
    )

    resp = build_wrapped_response(
        year=2026,
        available_years=[2026],
        net_worth_rows=net_worth_rows,
        household_returns_rows=household_returns_rows,
        account_returns_rows=[],
        accounts=[],
        year_end_balances=[],
        transactions=[
            _expense_tx(
                "tx-buy-1000", date(2026, 2, 10), "cat-shop", "1000", counterparty="Store A"
            ),
            refund_same_day,
            unreconciled_paypal,
            unclassified_jan_debit,
            unclassified_jan_credit,
        ],
        categories=categories,
        fee_rows=[],
    )

    # Dec 31 anchor used; coverage_days counts only 2026 days (2)
    assert resp.coverage_days == 2
    assert resp.headline.start_date == date(2025, 12, 31)
    assert resp.headline.net_worth_delta.eur == Decimal("10000.00")
    assert resp.headline.net_worth_delta_eur_pct == Decimal("10.0")
    assert resp.headline.net_worth_delta_dkk_pct == Decimal("12.2")

    # Unknown-flow day exceeds 10% threshold -> strict TWR and flow/gain attribution fail closed
    assert resp.wealth_engine.twr_eur_pct is None
    assert resp.wealth_engine.net_contributions.eur is None
    assert resp.wealth_engine.market_gain.eur is None
    assert "market_outearned_contributions" not in {a.code for a in resp.achievements}

    # Unclassified Jan movements appear in January monthly totals & average divides by 12
    assert resp.cashflow.monthly[0].spending.eur == Decimal("120.00")
    assert resp.cashflow.monthly[0].income.eur == Decimal("2400.00")
    assert resp.cashflow.net_spending.eur == Decimal("320.00")
    assert resp.cashflow.avg_monthly_spending.eur == Decimal("26.67")

    # Refunded €1,000 day nets to €0, so March 5 (€200) is biggest day
    assert resp.spending_dna.biggest_spending_day is not None
    assert resp.spending_dna.biggest_spending_day.day == date(2026, 3, 5)
    assert resp.spending_dna.biggest_spending_day.amount.eur == Decimal("200.00")

    # Stale PayPal detail ignored -> keeps bank counterparty
    labels = {m.label for m in resp.spending_dna.top_merchants_by_spend}
    assert "Stale Merchant" not in labels
    assert "PayPal Europe" in labels


def test_wrapped_incomplete_fx_suppresses_rates_and_benchmarks() -> None:
    categories = _make_categories()
    missing_fx_tx = BankTransaction(
        transaction_id="tx-no-fx",
        value_date=date(2026, 4, 1),
        account_id="acct-cash",
        entity_id="ent-1",
        amount_native=Decimal("-500.00"),
        currency="DKK",
        allocations=(
            BankAllocation(
                category_id="cat-groc",
                treatment=AllocationTreatment.EXPENSE,
                amount_native=Decimal("-500.00"),
                amount_eur=None,
                amount_dkk=Decimal("-500.00"),
            ),
        ),
        description="Missing FX",
        counterparty="Shop",
    )
    resp = build_wrapped_response(
        year=2026,
        available_years=[2026],
        net_worth_rows=[
            {"as_of": date(2026, 12, 31), "balance_eur": None, "balance_dkk": None},
        ],
        household_returns_rows=[],
        account_returns_rows=[],
        accounts=[],
        year_end_balances=[],
        transactions=[_income_tx("inc-1", date(2026, 1, 30), "5000"), missing_fx_tx],
        categories=categories,
        fee_rows=[],
    )
    assert resp.headline.end_net_worth.eur is None
    assert resp.cashflow.net_spending.eur is None
    assert resp.cashflow.savings_rate_pct is None
    assert resp.classified_volume_pct is None
    assert "dk_net_worth_vs_median" not in {b.id for b in resp.dk_benchmarks}
    assert "dk_savings_rate" not in {b.id for b in resp.dk_benchmarks}


def test_wrapped_trailing_pfa_window_excludes_unattributed_days() -> None:
    """A small trailing unknown-flow window (<10% of days) is excluded without misattribution."""
    verified_days: list[dict[str, object]] = []
    cur_eur = Decimal("100000")
    cur_dkk = Decimal("746000")
    for day in range(1, 21):
        end_eur = cur_eur + Decimal("300")
        end_dkk = cur_dkk + Decimal("2238")
        verified_days.append(
            {
                "as_of": date(2026, 1, day),
                "begin_mv_eur": cur_eur,
                "end_mv_eur": end_eur,
                "onboarding_eur": Decimal("0"),
                "net_flow_eur": Decimal("100"),
                "return_factor_eur": end_eur / (cur_eur + Decimal("100")),
                "is_pfa_handover": False,
                "begin_mv_dkk": cur_dkk,
                "end_mv_dkk": end_dkk,
                "onboarding_dkk": Decimal("0"),
                "net_flow_dkk": Decimal("746"),
                "return_factor_dkk": end_dkk / (cur_dkk + Decimal("746")),
            }
        )
        cur_eur = end_eur
        cur_dkk = end_dkk
    trailing_unattributed = [
        {
            "as_of": date(2026, 12, 22),
            "begin_mv_eur": cur_eur,
            "end_mv_eur": Decimal("115000"),
            "onboarding_eur": Decimal("0"),
            "net_flow_eur": Decimal("-500"),
            "return_factor_eur": None,
            "is_pfa_handover": True,
            "begin_mv_dkk": cur_dkk,
            "end_mv_dkk": Decimal("857900"),
            "onboarding_dkk": Decimal("0"),
            "net_flow_dkk": Decimal("-3730"),
            "return_factor_dkk": None,
        },
        {
            "as_of": date(2026, 12, 30),
            "begin_mv_eur": Decimal("115000"),
            "end_mv_eur": Decimal("118000"),
            "onboarding_eur": Decimal("0"),
            "net_flow_eur": Decimal("0"),
            "return_factor_eur": None,
            "is_pfa_handover": False,
            "begin_mv_dkk": Decimal("857900"),
            "end_mv_dkk": Decimal("880280"),
            "onboarding_dkk": Decimal("0"),
            "net_flow_dkk": Decimal("0"),
            "return_factor_dkk": None,
        },
    ]
    partial_account_rows = [
        {"scope_key": "acct-pfa", **row} for row in [*verified_days, *trailing_unattributed]
    ]
    resp = build_wrapped_response(
        year=2026,
        available_years=[2026],
        net_worth_rows=[],
        household_returns_rows=[*verified_days, *trailing_unattributed],
        account_returns_rows=partial_account_rows,
        accounts=[
            {
                "account_id": "acct-pfa",
                "name": "Example Pension",
                "provider": "pfa",
                "kind": "livrente",
            }
        ],
        year_end_balances=[
            {
                "account_id": "acct-pfa",
                "balance_eur": Decimal("118000"),
                "balance_dkk": Decimal("880280"),
            }
        ],
        transactions=[],
        categories=(),
        fee_rows=[],
    )
    # 20 of 22 days (90.9% >= 90%) have verified attribution:
    # flows = 20 * 100 = 2,000; gain = 20 * 200 = 4,000; TWR chains the 20 verified days only.
    # Neither the Dec 22 handover (+9,500) nor the Dec 30 unknown-flow jump (+3,000) leaks in.
    assert resp.wealth_engine.twr_eur_pct is not None
    assert Decimal("3.50") < resp.wealth_engine.twr_eur_pct < Decimal("4.50")
    assert resp.wealth_engine.twr_dkk_pct == resp.wealth_engine.twr_eur_pct
    assert resp.wealth_engine.net_contributions.eur == Decimal("2000.00")
    assert resp.wealth_engine.market_gain.eur == Decimal("4000.00")
    # Single-account best_account ranking still requires 100% attributed days.
    assert resp.wealth_engine.best_account is None


def test_wrapped_twr_dormant_zero_and_handover_data_gap() -> None:
    """Dormant attributed series return 0.00%; positive-value gaps on handover still fail closed."""
    dormant_rows = [
        {
            "as_of": date(2026, 1, 1),
            "begin_mv_eur": Decimal("0"),
            "end_mv_eur": Decimal("0"),
            "onboarding_eur": Decimal("0"),
            "net_flow_eur": Decimal("0"),
            "return_factor_eur": None,
            "is_pfa_handover": False,
            "begin_mv_dkk": Decimal("0"),
            "end_mv_dkk": Decimal("0"),
            "onboarding_dkk": Decimal("0"),
            "net_flow_dkk": Decimal("0"),
            "return_factor_dkk": None,
        }
    ]
    dormant_resp = build_wrapped_response(
        year=2026,
        available_years=[2026],
        net_worth_rows=[],
        household_returns_rows=dormant_rows,
        account_returns_rows=[],
        accounts=[],
        year_end_balances=[],
        transactions=[],
        categories=(),
        fee_rows=[],
    )
    assert dormant_resp.wealth_engine.twr_eur_pct == Decimal("0.00")

    # Handover row with non-positive capital at risk but positive end value is a data gap -> None.
    gap_rows = [
        {
            "as_of": date(2026, 1, day),
            "begin_mv_eur": Decimal("100"),
            "end_mv_eur": Decimal("100"),
            "onboarding_eur": Decimal("0"),
            "net_flow_eur": Decimal("0"),
            "return_factor_eur": Decimal("1"),
            "is_pfa_handover": False,
            "begin_mv_dkk": Decimal("746"),
            "end_mv_dkk": Decimal("746"),
            "onboarding_dkk": Decimal("0"),
            "net_flow_dkk": Decimal("0"),
            "return_factor_dkk": Decimal("1"),
        }
        for day in range(1, 11)
    ] + [
        {
            "as_of": date(2026, 1, 11),
            "begin_mv_eur": Decimal("100"),
            "end_mv_eur": Decimal("120"),
            "onboarding_eur": Decimal("0"),
            "net_flow_eur": Decimal("-100"),
            "return_factor_eur": None,
            "is_pfa_handover": True,
            "begin_mv_dkk": Decimal("746"),
            "end_mv_dkk": Decimal("895.20"),
            "onboarding_dkk": Decimal("0"),
            "net_flow_dkk": Decimal("-746"),
            "return_factor_dkk": None,
        }
    ]
    gap_resp = build_wrapped_response(
        year=2026,
        available_years=[2026],
        net_worth_rows=[],
        household_returns_rows=gap_rows,
        account_returns_rows=[],
        accounts=[],
        year_end_balances=[],
        transactions=[],
        categories=(),
        fee_rows=[],
    )
    assert gap_resp.wealth_engine.twr_eur_pct is None


def test_wrapped_excludes_mixed_split_and_renamed_pkv_by_stable_id() -> None:
    """Mixed PKV/ordinary splits and renamed PKV categories (by stable ID) stay excluded."""
    pkv_id = str(PKV_SUBCATEGORY_ID)
    categories = (
        Category(category_id="cat-groc", name="Groceries", kind="expense", parent_id=None),
        Category(category_id="cat-health", name="Health", kind="expense", parent_id=None),
        Category(
            category_id=pkv_id,
            name="Medical advances",  # renamed: no "PKV" or "Beihilfe" in name!
            kind="expense",
            parent_id="cat-health",
        ),
        Category(
            category_id="cat-pkv-child",
            name="Hospital stays",
            kind="expense",
            parent_id=pkv_id,
        ),
    )
    mixed_split_tx = BankTransaction(
        transaction_id="tx-mixed-split",
        value_date=date(2026, 4, 10),
        account_id="acct-cash",
        entity_id="ent-1",
        amount_native=Decimal("-100.00"),
        currency="EUR",
        allocations=(
            BankAllocation(
                category_id=pkv_id,
                treatment=AllocationTreatment.EXPENSE,
                amount_native=Decimal("-60.00"),
                amount_eur=Decimal("-60.00"),
                amount_dkk=Decimal("-447.60"),
            ),
            BankAllocation(
                category_id="cat-groc",
                treatment=AllocationTreatment.EXPENSE,
                amount_native=Decimal("-40.00"),
                amount_eur=Decimal("-40.00"),
                amount_dkk=Decimal("-298.40"),
            ),
        ),
        description="Pharmacy & Snacks",
        counterparty="Apotheke Plus",
    )
    child_pkv_tx = _expense_tx(
        "tx-pkv-child",
        date(2026, 4, 12),
        "cat-pkv-child",
        "4000",
        counterparty="Clinic Child",
    )
    resp = build_wrapped_response(
        year=2026,
        available_years=[2026],
        net_worth_rows=[],
        household_returns_rows=[],
        account_returns_rows=[],
        accounts=[],
        year_end_balances=[],
        transactions=[mixed_split_tx, child_pkv_tx],
        categories=categories,
        fee_rows=[],
    )
    # Only the 40 EUR Groceries leg counts in spending, monthly totals, merchants, and daily peak.
    assert resp.cashflow.net_spending.eur == Decimal("40.00")
    assert resp.cashflow.monthly[3].spending.eur == Decimal("40.00")
    assert resp.spending_dna.biggest_spending_day is not None
    assert resp.spending_dna.biggest_spending_day.amount.eur == Decimal("40.00")
    assert [m.label for m in resp.spending_dna.top_merchants_by_spend] == ["Apotheke Plus"]
    assert resp.spending_dna.top_merchants_by_spend[0].amount.eur == Decimal("40.00")
    # The full 4,060 EUR PKV gap (60 + 4,000 child) still triggers the PKV watch-out.
    pkv_watchouts = [w for w in resp.watchouts if w.code == "pkv_reimbursement_gap"]
    assert len(pkv_watchouts) == 1
    assert pkv_watchouts[0].amount is not None
    assert pkv_watchouts[0].amount.eur == Decimal("4060.00")


def test_build_wrapped_response_computes_invested_twr_excluding_cash_and_real_estate() -> None:
    """Invested TWR combines securities/pension/funds while ignoring cash & real estate."""
    # Household total TWR is diluted (~4.0%) by flat real estate + cash,
    # whereas securities (+15%) + pension (+10%) produce ~12.5% invested TWR.
    household_rows = [
        {
            "as_of": date(2026, 1, 2),
            "begin_mv_eur": Decimal("500000"),
            "end_mv_eur": Decimal("520000"),
            "onboarding_eur": Decimal("0"),
            "net_flow_eur": Decimal("0"),
            "return_factor_eur": Decimal("1.04"),
            "begin_mv_dkk": Decimal("3730000"),
            "end_mv_dkk": Decimal("3879200"),
            "onboarding_dkk": Decimal("0"),
            "net_flow_dkk": Decimal("0"),
            "return_factor_dkk": Decimal("1.04"),
        },
    ]
    asset_class_rows = [
        {
            "scope_key": "security",
            "as_of": date(2026, 1, 2),
            "begin_mv_eur": Decimal("100000"),
            "end_mv_eur": Decimal("115000"),
            "onboarding_eur": Decimal("0"),
            "net_flow_eur": Decimal("0"),
            "return_factor_eur": Decimal("1.15"),
            "begin_mv_dkk": Decimal("746000"),
            "end_mv_dkk": Decimal("857900"),
            "onboarding_dkk": Decimal("0"),
            "net_flow_dkk": Decimal("0"),
            "return_factor_dkk": Decimal("1.15"),
        },
        {
            "scope_key": "pension",
            "as_of": date(2026, 1, 2),
            "begin_mv_eur": Decimal("100000"),
            "end_mv_eur": Decimal("110000"),
            "onboarding_eur": Decimal("0"),
            "net_flow_eur": Decimal("0"),
            "return_factor_eur": Decimal("1.10"),
            "begin_mv_dkk": Decimal("746000"),
            "end_mv_dkk": Decimal("820600"),
            "onboarding_dkk": Decimal("0"),
            "net_flow_dkk": Decimal("0"),
            "return_factor_dkk": Decimal("1.10"),
        },
        {
            "scope_key": "real_estate",
            "as_of": date(2026, 1, 2),
            "begin_mv_eur": Decimal("250000"),
            "end_mv_eur": Decimal("250000"),
            "onboarding_eur": Decimal("0"),
            "net_flow_eur": Decimal("0"),
            "return_factor_eur": Decimal("1.00"),
            "begin_mv_dkk": Decimal("1865000"),
            "end_mv_dkk": Decimal("1865000"),
            "onboarding_dkk": Decimal("0"),
            "net_flow_dkk": Decimal("0"),
            "return_factor_dkk": Decimal("1.00"),
        },
        {
            "scope_key": "cash",
            "as_of": date(2026, 1, 2),
            "begin_mv_eur": Decimal("50000"),
            "end_mv_eur": Decimal("45000"),
            "onboarding_eur": Decimal("0"),
            "net_flow_eur": Decimal("-5000"),
            "return_factor_eur": Decimal("1.00"),
            "begin_mv_dkk": Decimal("373000"),
            "end_mv_dkk": Decimal("335700"),
            "onboarding_dkk": Decimal("0"),
            "net_flow_dkk": Decimal("-37300"),
            "return_factor_dkk": Decimal("1.00"),
        },
    ]

    resp = build_wrapped_response(
        year=2026,
        available_years=[2026],
        net_worth_rows=[],
        household_returns_rows=household_rows,
        asset_class_returns_rows=asset_class_rows,
        account_returns_rows=[],
        accounts=[],
        year_end_balances=[],
        transactions=[],
        categories=_make_categories(),
        fee_rows=[],
    )

    assert resp.wealth_engine.twr_eur_pct == Decimal("4.00")
    assert resp.wealth_engine.invested_twr_eur_pct == Decimal("12.50")
    assert resp.wealth_engine.invested_twr_dkk_pct == Decimal("12.50")
    badge_codes = {a.code: a.value for a in resp.achievements}
    assert badge_codes["double_digit_twr"] == Decimal("12.50")

    # Mixed-class fail-closed guard: valid capital in security must not mask an
    # unexplained positive ending value in pension with nonpositive denominator.
    unexplained_rows = [
        asset_class_rows[0],
        {
            "scope_key": "pension",
            "as_of": date(2026, 1, 2),
            "begin_mv_eur": Decimal("0"),
            "end_mv_eur": Decimal("100000"),
            "onboarding_eur": Decimal("0"),
            "net_flow_eur": Decimal("0"),
            "return_factor_eur": None,
            "begin_mv_dkk": Decimal("0"),
            "end_mv_dkk": Decimal("746000"),
            "onboarding_dkk": Decimal("0"),
            "net_flow_dkk": Decimal("0"),
            "return_factor_dkk": None,
        },
    ]
    corrupted = build_wrapped_response(
        year=2026,
        available_years=[2026],
        net_worth_rows=[],
        household_returns_rows=household_rows,
        asset_class_returns_rows=unexplained_rows,
        account_returns_rows=[],
        accounts=[],
        year_end_balances=[],
        transactions=[],
        categories=_make_categories(),
        fee_rows=[],
    )
    assert corrupted.wealth_engine.invested_twr_eur_pct is None
    assert corrupted.wealth_engine.invested_twr_dkk_pct is None

    # Explicit PFA handover (pension -> fund with begin=0, end>0, is_pfa_handover=True)
    # skips the handover day without failing closed when >=90% of days are verified.
    handover_rows: list[dict[str, object]] = []
    sec_mv = Decimal("100000")
    pen_mv = Decimal("100000")
    for idx in range(1, 21):
        day = date(2026, 1, idx)
        next_sec = sec_mv * Decimal("1.005")
        next_pen = pen_mv * Decimal("1.005")
        if idx < 20:
            handover_rows.append(
                {
                    "scope_key": "security",
                    "as_of": day,
                    "begin_mv_eur": sec_mv,
                    "end_mv_eur": next_sec,
                    "onboarding_eur": Decimal("0"),
                    "net_flow_eur": Decimal("0"),
                    "return_factor_eur": Decimal("1.005"),
                    "begin_mv_dkk": sec_mv * Decimal("7.46"),
                    "end_mv_dkk": next_sec * Decimal("7.46"),
                    "onboarding_dkk": Decimal("0"),
                    "net_flow_dkk": Decimal("0"),
                    "return_factor_dkk": Decimal("1.005"),
                }
            )
            handover_rows.append(
                {
                    "scope_key": "pension",
                    "as_of": day,
                    "begin_mv_eur": pen_mv,
                    "end_mv_eur": next_pen,
                    "onboarding_eur": Decimal("0"),
                    "net_flow_eur": Decimal("0"),
                    "return_factor_eur": Decimal("1.005"),
                    "begin_mv_dkk": pen_mv * Decimal("7.46"),
                    "end_mv_dkk": next_pen * Decimal("7.46"),
                    "onboarding_dkk": Decimal("0"),
                    "net_flow_dkk": Decimal("0"),
                    "return_factor_dkk": Decimal("1.005"),
                }
            )
        else:
            handover_rows.append(
                {
                    "scope_key": "security",
                    "as_of": day,
                    "begin_mv_eur": sec_mv,
                    "end_mv_eur": next_sec,
                    "onboarding_eur": Decimal("0"),
                    "net_flow_eur": Decimal("0"),
                    "return_factor_eur": Decimal("1.005"),
                    "begin_mv_dkk": sec_mv * Decimal("7.46"),
                    "end_mv_dkk": next_sec * Decimal("7.46"),
                    "onboarding_dkk": Decimal("0"),
                    "net_flow_dkk": Decimal("0"),
                    "return_factor_dkk": Decimal("1.005"),
                }
            )
            handover_rows.append(
                {
                    "scope_key": "fund",
                    "as_of": day,
                    "begin_mv_eur": Decimal("0"),
                    "end_mv_eur": next_pen,
                    "onboarding_eur": Decimal("0"),
                    "net_flow_eur": Decimal("0"),
                    "return_factor_eur": None,
                    "is_pfa_handover": True,
                    "begin_mv_dkk": Decimal("0"),
                    "end_mv_dkk": next_pen * Decimal("7.46"),
                    "onboarding_dkk": Decimal("0"),
                    "net_flow_dkk": Decimal("0"),
                    "return_factor_dkk": None,
                }
            )
        sec_mv = next_sec
        pen_mv = next_pen

    handover_resp = build_wrapped_response(
        year=2026,
        available_years=[2026],
        net_worth_rows=[],
        household_returns_rows=household_rows,
        asset_class_returns_rows=handover_rows,
        account_returns_rows=[],
        accounts=[],
        year_end_balances=[],
        transactions=[],
        categories=_make_categories(),
        fee_rows=[],
    )
    # 19 verified days at +0.5%/day -> (1.005**19 - 1) * 100 = 9.94%; the day-20
    # handover valuation jump is excluded rather than counted as investment growth.
    assert handover_resp.wealth_engine.invested_twr_eur_pct == Decimal("9.94")
    assert handover_resp.wealth_engine.invested_twr_dkk_pct == Decimal("9.94")

    # A handover row with a corrupted flow wiping out capital at risk must still fail closed.
    corrupted_handover_rows = [
        *handover_rows[:-1],
        {
            **handover_rows[-1],
            "begin_mv_eur": Decimal("1000"),
            "net_flow_eur": Decimal("-1000"),
            "end_mv_eur": Decimal("1200"),
            "begin_mv_dkk": Decimal("7460"),
            "net_flow_dkk": Decimal("-7460"),
            "end_mv_dkk": Decimal("8952"),
        },
    ]
    corrupted_resp = build_wrapped_response(
        year=2026,
        available_years=[2026],
        net_worth_rows=[],
        household_returns_rows=household_rows,
        asset_class_returns_rows=corrupted_handover_rows,
        account_returns_rows=[],
        accounts=[],
        year_end_balances=[],
        transactions=[],
        categories=_make_categories(),
        fee_rows=[],
    )
    assert corrupted_resp.wealth_engine.invested_twr_eur_pct is None
    assert corrupted_resp.wealth_engine.invested_twr_dkk_pct is None


def test_wrapped_annual_route(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(data, "fetch_wrapped_years", lambda: [2026])
    monkeypatch.setattr(
        data,
        "fetch_net_worth_total",
        lambda **_kw: (
            [
                {
                    "as_of": date(2026, 12, 31),
                    "balance_eur": Decimal("120000"),
                    "balance_dkk": Decimal("895200"),
                }
            ],
            1,
        ),
    )
    monkeypatch.setattr(
        data,
        "fetch_net_worth",
        lambda **_kw: (
            [
                {
                    "account_id": "a1",
                    "balance_eur": Decimal("120000"),
                    "balance_dkk": Decimal("895200"),
                }
            ],
            1,
        ),
    )
    monkeypatch.setattr(data, "fetch_returns_window", lambda **_kw: [])
    monkeypatch.setattr(
        data,
        "fetch_accounts",
        lambda: [
            {"account_id": "a1", "name": "Demo Account", "provider": "gls", "kind": "checking"}
        ],
    )
    monkeypatch.setattr(data, "fetch_household_categories", lambda: [])
    monkeypatch.setattr(data, "fetch_household_default_accounts", lambda **_kw: [])
    monkeypatch.setattr(data, "fetch_fees", lambda **_kw: [])

    client = TestClient(create_app())
    r = client.get("/wrapped/annual?year=2026")
    assert r.status_code == 200
    payload = r.json()
    assert payload["year"] == 2026
    assert payload["available_years"] == [2026]
    assert Decimal(payload["headline"]["end_net_worth"]["eur"]) == Decimal("120000.00")
