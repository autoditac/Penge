"""Typed response models for reconciled household income and expense reports."""

from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from enum import StrEnum
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, PlainSerializer, WithJsonSchema

from penge.analytics.household import PaymentEventKind, ReconciliationStatus


class HouseholdGranularity(StrEnum):
    """Supported report bucket sizes."""

    DAY = "day"
    MONTH = "month"
    YEAR = "year"


class HouseholdTreatment(StrEnum):
    """Bank-movement treatment used by the household projection."""

    INCOME = "income"
    EXPENSE = "expense"
    REFUND = "refund"
    TRANSFER = "transfer"
    EXCLUDED = "excluded"
    UNCLASSIFIED = "unclassified"


WireDecimal = Annotated[
    Decimal,
    PlainSerializer(lambda value: format(value, "f"), return_type=str, when_used="json"),
    WithJsonSchema(
        {"type": "string", "pattern": r"^(?!^[-+.]*$)[+-]?0*\d*\.?\d*$"},
        mode="serialization",
    ),
]
"""Decimal serialised in fixed-point notation (never ``0E-12``) for the WebUI contract."""


class _FrozenModel(BaseModel):
    """Immutable response model that rejects undeclared fields."""

    model_config = ConfigDict(frozen=True, extra="forbid")


class HouseholdReportFilters(_FrozenModel):
    """Canonical filters echoed by all household report reads."""

    since: date
    until: date
    granularity: HouseholdGranularity
    account_ids: list[str]
    entity_ids: list[str]
    category_id: str | None


class HouseholdCurrencyAmount(_FrozenModel):
    """Known subtotal and conversion completeness for one currency."""

    amount: WireDecimal | None
    known_subtotal: WireDecimal
    complete: bool
    missing_count: int


class HouseholdCurrencyPair(_FrozenModel):
    """Amounts in EUR and DKK without a hidden base currency."""

    eur: HouseholdCurrencyAmount
    dkk: HouseholdCurrencyAmount


class HouseholdReportTotals(_FrozenModel):
    """Explicit income, gross, refund, net-expense, and surplus measures."""

    income: HouseholdCurrencyPair
    gross_expenses: HouseholdCurrencyPair
    refunds: HouseholdCurrencyPair
    net_expenses: HouseholdCurrencyPair
    surplus: HouseholdCurrencyPair


class HouseholdReportWindow(_FrozenModel):
    """Totals for a concrete inclusive date window."""

    since: date
    until: date
    totals: HouseholdReportTotals


class HouseholdReportChange(_FrozenModel):
    """Current-window totals minus previous-window totals."""

    income: HouseholdCurrencyPair
    gross_expenses: HouseholdCurrencyPair
    refunds: HouseholdCurrencyPair
    net_expenses: HouseholdCurrencyPair
    surplus: HouseholdCurrencyPair


class HouseholdTrendPoint(_FrozenModel):
    """A clipped trend bucket with household totals."""

    period_start: date
    period_end: date
    totals: HouseholdReportTotals


class HouseholdReportCoverage(_FrozenModel):
    """Coverage, classification, and reconciliation counts for a report."""

    history_start: date | None
    history_completeness: Literal["unknown"]
    bank_transaction_count: int
    included_transaction_count: int
    unclassified_transaction_count: int
    unclassified_expense_count: int
    unclassified_expense_amount: HouseholdCurrencyPair
    transfer_excluded_count: int
    excluded_transaction_count: int
    classification_review_count: int
    source_snapshot_drift_count: int
    allocation_mismatch_count: int
    missing_fx_allocation_count: int
    payment_detail_link_count: int
    payment_detail_reconciled_count: int
    payment_detail_review_count: int
    payment_detail_stale_count: int
    payment_detail_unmatched_count: int


class HouseholdReportFreshness(_FrozenModel):
    """Observation and source freshness metadata for a report response."""

    report_generated_at: datetime
    latest_bank_booking_date: date | None
    latest_bank_import_at: datetime | None
    latest_fx_rate_date: date | None
    latest_payment_detail_sync_at: datetime | None


class HouseholdReportSummaryResponse(_FrozenModel):
    """Selected-window household totals, trend, comparison, and coverage."""

    filters: HouseholdReportFilters
    current: HouseholdReportWindow
    previous: HouseholdReportWindow
    change: HouseholdReportChange
    points: list[HouseholdTrendPoint]
    coverage: HouseholdReportCoverage
    freshness: HouseholdReportFreshness


class HouseholdCategoryNode(_FrozenModel):
    """Category hierarchy node with descendant-inclusive totals."""

    category_id: str
    parent_id: str | None
    name: str
    kind: Literal["expense", "income"]
    sort_order: int
    archived: bool
    revision: int
    transaction_count: int
    totals: HouseholdReportTotals
    children: list[HouseholdCategoryNode]


class HouseholdCategoryReportResponse(_FrozenModel):
    """Category hierarchy and rollups under the common report filters."""

    filters: HouseholdReportFilters
    categories: list[HouseholdCategoryNode]
    coverage: HouseholdReportCoverage
    freshness: HouseholdReportFreshness


class HouseholdReportAllocation(_FrozenModel):
    """One signed category split on a canonical bank transaction."""

    category_id: str | None
    category_name: str | None
    category_path: list[str]
    treatment: HouseholdTreatment
    amount_native: WireDecimal
    currency: str
    amount_reporting: HouseholdCurrencyPair


class HouseholdPaymentDetailLink(_FrozenModel):
    """Minimal, whitelisted PayPal enrichment attached to a bank movement."""

    detail_id: str
    external_reference: str | None
    reference: str | None
    merchant_name: str | None
    event_kind: PaymentEventKind
    source_amount: WireDecimal
    source_currency: str
    source_date: date | None
    merchant_category_code: str | None
    bank_code: str | None
    bank_sub_code: str | None
    bank_amount: WireDecimal
    bank_currency: str
    approved_detail_revision: int
    current_detail_revision: int
    reconciliation_status: ReconciliationStatus


class HouseholdReportTransaction(_FrozenModel):
    """One bank transaction with complete source amount and split drilldown."""

    transaction_id: str
    value_date: date
    account_id: str
    entity_id: str
    description: str | None
    counterparty: str | None
    merchant_name: str | None
    treatment: HouseholdTreatment
    signed_amount_native: WireDecimal
    currency: str
    amount_reporting: HouseholdCurrencyPair
    matching_split_amount_native: WireDecimal
    matching_split_amount_reporting: HouseholdCurrencyPair
    allocations: list[HouseholdReportAllocation]
    payment_details: list[HouseholdPaymentDetailLink]
    payment_reconciliation_status: ReconciliationStatus | None


class HouseholdReportTransactionsResponse(_FrozenModel):
    """Stable paginated bank transaction drilldown."""

    filters: HouseholdReportFilters
    search: str | None
    items: list[HouseholdReportTransaction]
    limit: int
    offset: int
    total: int


HouseholdDriverStatus = Literal[
    "one_off",
    "above_normal",
    "below_normal",
    "normal",
    "insufficient_history",
]


class HouseholdCurrencyRate(_FrozenModel):
    """Derived monthly rate or percentile in one reporting currency."""

    amount: WireDecimal | None
    complete: bool


class HouseholdCurrencyRatePair(_FrozenModel):
    """Derived EUR and DKK rates kept in parallel."""

    eur: HouseholdCurrencyRate
    dkk: HouseholdCurrencyRate


class HouseholdCurrencyPercentPair(_FrozenModel):
    """EUR and DKK percentage values (None when baseline <= 0 or incomplete)."""

    eur: WireDecimal | None
    dkk: WireDecimal | None


class HouseholdMonthlyExpensePoint(_FrozenModel):
    """One calendar month in a category's sparkline."""

    month: date
    net_expenses: HouseholdCurrencyPair | None


class HouseholdTopExpenseTransaction(_FrozenModel):
    """Largest single gross expense allocation in the current window."""

    transaction_id: str
    value_date: date
    description: str | None
    counterparty: str | None
    amount: HouseholdCurrencyPair
    share_of_gross_pct: HouseholdCurrencyPercentPair


class HouseholdExpenseDriverNode(_FrozenModel):
    """Hierarchical expense category with median baseline, delta, and outlier signal."""

    category_id: str
    parent_id: str | None
    name: str
    sort_order: int
    archived: bool
    transaction_count: int
    current_monthly: HouseholdCurrencyRatePair
    baseline_median: HouseholdCurrencyRatePair
    baseline_p25: HouseholdCurrencyRatePair
    baseline_p75: HouseholdCurrencyRatePair
    delta_monthly: HouseholdCurrencyRatePair
    delta_pct: HouseholdCurrencyPercentPair
    status: HouseholdDriverStatus
    is_one_off: bool
    top_transaction: HouseholdTopExpenseTransaction | None
    sparkline: list[HouseholdMonthlyExpensePoint]
    children: list[HouseholdExpenseDriverNode]


class HouseholdExpenseDriversSummary(_FrozenModel):
    """Headline run-rate vs. actual spending across non-excluded expenses."""

    current_monthly: HouseholdCurrencyRatePair
    current_ex_one_offs_monthly: HouseholdCurrencyRatePair
    one_off_impact_monthly: HouseholdCurrencyRatePair
    baseline_median: HouseholdCurrencyRatePair
    baseline_p25: HouseholdCurrencyRatePair
    baseline_p75: HouseholdCurrencyRatePair
    delta_monthly: HouseholdCurrencyRatePair
    delta_pct: HouseholdCurrencyPercentPair


class HouseholdExpenseDriversResponse(_FrozenModel):
    """Outlier-resistant expense drivers compared against a monthly median baseline."""

    filters: HouseholdReportFilters
    months_in_window: WireDecimal
    baseline_since: date | None
    baseline_until: date | None
    baseline_month_count: int
    requested_baseline_months: int
    excluded_category_ids: list[str]
    summary: HouseholdExpenseDriversSummary
    categories: list[HouseholdExpenseDriverNode]
    coverage: HouseholdReportCoverage
    freshness: HouseholdReportFreshness


class HouseholdReimbursementPayerSummary(_FrozenModel):
    """Reimbursements grouped by payer (e.g. Beihilfe or Debeka)."""

    payer: str
    amount: HouseholdCurrencyPair
    share_of_expenses_pct: HouseholdCurrencyPercentPair
    share_of_reimbursements_pct: HouseholdCurrencyPercentPair
    transaction_count: int


class HouseholdReimbursementPeriodTotals(_FrozenModel):
    """Gross expenses, reimbursements, open advance, and payer breakdown."""

    gross_expenses: HouseholdCurrencyPair
    total_reimbursements: HouseholdCurrencyPair
    open_advance: HouseholdCurrencyPair
    reimbursement_rate_pct: HouseholdCurrencyPercentPair
    expense_count: int
    reimbursement_count: int
    payers: list[HouseholdReimbursementPayerSummary]


class HouseholdReimbursementYearSummary(_FrozenModel):
    """Calendar-year reimbursement summary."""

    year: int
    totals: HouseholdReimbursementPeriodTotals


class HouseholdReimbursementMonthlyPoint(_FrozenModel):
    """Monthly flows and cumulative running open advance."""

    month: date
    gross_expenses: HouseholdCurrencyPair
    reimbursements: HouseholdCurrencyPair
    cumulative_gross_expenses: HouseholdCurrencyPair
    cumulative_reimbursements: HouseholdCurrencyPair
    cumulative_open_advance: HouseholdCurrencyPair


class HouseholdReimbursementLedgerItem(_FrozenModel):
    """Single expense or reimbursement line in the tracked categories."""

    transaction_id: str
    value_date: date
    kind: Literal["expense", "reimbursement"]
    payer_or_provider: str
    description: str | None
    counterparty: str | None
    category_id: str
    category_name: str
    amount_native: WireDecimal
    currency: str
    amount_reporting: HouseholdCurrencyPair


class HouseholdReimbursementsResponse(_FrozenModel):
    """Cumulative and annual reimbursement tracking report."""

    filters: HouseholdReportFilters
    category_ids: list[str]
    totals: HouseholdReimbursementPeriodTotals
    years: list[HouseholdReimbursementYearSummary]
    monthly: list[HouseholdReimbursementMonthlyPoint]
    items: list[HouseholdReimbursementLedgerItem]
    total_items: int
    coverage: HouseholdReportCoverage
    freshness: HouseholdReportFreshness
