"""Pydantic response models for the annual Penge Wrapped summary (ADR-0080).

All monetary values are reported in EUR and DKK in parallel using exact
``Decimal`` types. Unavailable currency valuations remain explicit ``None``
rather than partial subtotals. Public Denmark household benchmarks carry
explicit source table identifiers and reference years so comparisons stay
auditable.
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class _WrappedModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class WrappedMoneyPair(_WrappedModel):
    """Exact monetary amount reported in EUR and DKK in parallel."""

    eur: Decimal | None = None
    dkk: Decimal | None = None


class WrappedSparklinePoint(_WrappedModel):
    """One sampled point in the annual net-worth sparkline."""

    as_of: date
    eur: Decimal | None = None
    dkk: Decimal | None = None


class WrappedHeadline(_WrappedModel):
    """Hero net-worth trajectory for the wrapped year."""

    start_date: date | None = None
    end_date: date | None = None
    start_net_worth: WrappedMoneyPair
    end_net_worth: WrappedMoneyPair
    net_worth_delta: WrappedMoneyPair
    net_worth_delta_eur_pct: Decimal | None = None
    net_worth_delta_dkk_pct: Decimal | None = None
    peak_date: date | None = None
    peak_net_worth: WrappedMoneyPair
    sparkline: list[WrappedSparklinePoint] = Field(default_factory=list)


class WrappedAccountHighlight(_WrappedModel):
    """One notable account return performer for the year."""

    account_id: str
    name: str
    provider: str
    kind: str
    end_value: WrappedMoneyPair
    twr_eur_pct: Decimal | None = None
    twr_dkk_pct: Decimal | None = None


class WrappedAssetClassSlice(_WrappedModel):
    """Year-end balance share for one reporting asset class."""

    asset_class: str
    balance: WrappedMoneyPair
    share_pct: Decimal


class WrappedWealthEngine(_WrappedModel):
    """Breakdown of savings contributions vs. market appreciation."""

    net_contributions: WrappedMoneyPair
    market_gain: WrappedMoneyPair
    twr_eur_pct: Decimal | None = None
    twr_dkk_pct: Decimal | None = None
    invested_twr_eur_pct: Decimal | None = None
    invested_twr_dkk_pct: Decimal | None = None
    market_months_of_spending: Decimal | None = None
    best_account: WrappedAccountHighlight | None = None
    asset_classes: list[WrappedAssetClassSlice] = Field(default_factory=list)


class WrappedMonthlySpend(_WrappedModel):
    """One calendar month's net spending and income."""

    month: int = Field(ge=1, le=12)
    spending: WrappedMoneyPair
    income: WrappedMoneyPair


class WrappedCashflow(_WrappedModel):
    """Annual household income, net spending, surplus, and monthly rhythm."""

    total_income: WrappedMoneyPair
    net_spending: WrappedMoneyPair
    surplus: WrappedMoneyPair
    savings_rate_pct: Decimal | None = None
    avg_monthly_spending: WrappedMoneyPair
    peak_spending_month: WrappedMonthlySpend | None = None
    leanest_spending_month: WrappedMonthlySpend | None = None
    monthly: list[WrappedMonthlySpend] = Field(default_factory=list)


class WrappedCategoryRank(_WrappedModel):
    """One top net spending category for the year."""

    category_id: str
    name: str
    parent_name: str | None = None
    amount: WrappedMoneyPair
    share_pct: Decimal | None = None
    tx_count: int


class WrappedMerchantRank(_WrappedModel):
    """One top expense merchant/counterparty by spend or visit count."""

    label: str
    amount: WrappedMoneyPair
    tx_count: int


class WrappedBiggestDay(_WrappedModel):
    """Single day with the highest net classified spending."""

    day: date
    amount: WrappedMoneyPair
    tx_count: int
    top_label: str | None = None


class WrappedSpendingDna(_WrappedModel):
    """Spending personality metrics: categories, merchants, cadence, currencies."""

    top_categories: list[WrappedCategoryRank] = Field(default_factory=list)
    most_frequent_category: WrappedCategoryRank | None = None
    top_merchants_by_spend: list[WrappedMerchantRank] = Field(default_factory=list)
    most_visited_merchant: WrappedMerchantRank | None = None
    biggest_spending_day: WrappedBiggestDay | None = None
    busiest_weekday: int | None = Field(
        default=None,
        ge=0,
        le=6,
        description="ISO weekday index (0=Monday .. 6=Sunday) with most expense transactions.",
    )
    busiest_weekday_tx_count: int = 0
    eur_spending_share_pct: Decimal | None = None
    dkk_spending_share_pct: Decimal | None = None


WrappedAchievementCode = Literal[
    "savings_superstar",
    "market_outearned_contributions",
    "net_worth_milestone",
    "double_digit_twr",
    "low_housing_burden",
    "high_classification_hygiene",
]


class WrappedAchievement(_WrappedModel):
    """Dynamically earned highlight badge grounded in year metrics."""

    code: WrappedAchievementCode
    value: Decimal
    unit: Literal["pct", "eur", "dkk", "months"]
    secondary_value: Decimal | None = None


WrappedBenchmarkId = Literal[
    "dk_net_worth_vs_median",
    "dk_net_worth_vs_mean",
    "dk_savings_rate",
    "dk_annual_spending",
    "dk_groceries_share",
    "dk_housing_share",
]


class WrappedDkBenchmark(_WrappedModel):
    """Comparison against a published Danmarks Statistik household metric."""

    id: WrappedBenchmarkId
    household_value: Decimal
    benchmark_value: Decimal
    unit: Literal["dkk", "pct"]
    ratio: Decimal | None = None
    delta: Decimal
    direction: Literal["higher_is_better", "lower_is_better", "informational"]
    source_table: str
    reference_year: int


WrappedWatchoutCode = Literal[
    "cash_drag",
    "food_dining_spike",
    "pkv_reimbursement_gap",
    "subscription_creep",
    "shopping_concentration",
    "fee_and_tax_drag",
    "unclassified_residual",
    "single_account_concentration",
]


class WrappedWatchout(_WrappedModel):
    """Candid risk or inefficiency signal detected from the year's numbers."""

    code: WrappedWatchoutCode
    severity: Literal["high", "medium", "info"]
    amount: WrappedMoneyPair | None = None
    share_pct: Decimal | None = None
    count: int | None = None
    months: Decimal | None = None
    label: str | None = None


class WrappedAnnualResponse(_WrappedModel):
    """Complete data-driven annual Penge Wrapped payload for one calendar year."""

    year: int
    available_years: list[int]
    as_of: date | None = None
    coverage_days: int
    transaction_count: int
    classified_volume_pct: Decimal | None = None
    headline: WrappedHeadline
    wealth_engine: WrappedWealthEngine
    cashflow: WrappedCashflow
    spending_dna: WrappedSpendingDna
    achievements: list[WrappedAchievement] = Field(default_factory=list)
    dk_benchmarks: list[WrappedDkBenchmark] = Field(default_factory=list)
    watchouts: list[WrappedWatchout] = Field(default_factory=list)
