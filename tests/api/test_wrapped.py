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
        {"id": "acct-cash", "name": "Example Checking", "provider": "gls", "kind": "checking"},
        {
            "id": "acct-etf",
            "name": "Example ETF Depot",
            "provider": "nordnet",
            "kind": "aktiedepot",
        },
        {"id": "acct-home", "name": "Example Home", "provider": "manual", "kind": "real_estate"},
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

    # Cashflow: 100k income - 34k spending = 66k surplus -> 66.0% savings rate
    assert resp.cashflow.total_income.eur == Decimal("100000.00")
    assert resp.cashflow.net_spending.eur == Decimal("34000.00")
    assert resp.cashflow.savings_rate_pct == Decimal("66.0")

    # PayPal payment detail overrides generic processor label
    merchant_labels = {m.label for m in resp.spending_dna.top_merchants_by_spend}
    assert "Online Shop Co" in merchant_labels
    assert "PayPal Europe" not in merchant_labels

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
    assert resp.headline.end_net_worth.eur == Decimal("0.00")
    assert resp.cashflow.savings_rate_pct is None
    assert resp.dk_benchmarks == []
    assert resp.watchouts == []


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
        lambda: [{"id": "a1", "name": "Demo Account", "provider": "gls", "kind": "checking"}],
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
