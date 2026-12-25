"""Outlier-resistant household expense drivers and monthly median baseline analytics.

Compares a current spending window (normalized to a monthly rate) against a
rolling multi-month median and interquartile range (P25-P75) strictly
preceding the current window. Months before ``history_start`` are never padded
with fabricated zeros, and missing FX conversions propagate completeness flags
without inventing values.
"""

from __future__ import annotations

import calendar
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal

from penge.analytics.household import (
    AllocationTreatment,
    BankAllocation,
    BankTransaction,
    Category,
    CurrencyAmount,
    CurrencyPair,
    HouseholdReportingError,
    _absolute_or_none,
    _category_ancestors,
    _descendants,
    _MetricAccumulator,
    _subtract_pairs,
    _validate_transaction,
    _validate_window,
)

DriverStatus = Literal[
    "one_off",
    "above_normal",
    "below_normal",
    "normal",
    "insufficient_history",
]

_CENT = Decimal("0.01")
_TENTH = Decimal("0.1")
_HUNDRED = Decimal(100)
_ONE_OFF_GROSS_SHARE = Decimal("0.60")
_ONE_OFF_EXCESS_SHARE = Decimal("0.50")
_ONE_OFF_MIN_ZERO_IQR_RATIO = Decimal("0.20")
_ONE_OFF_IQR_MULTIPLIER = Decimal("0.5")
_MIN_HISTORY_MONTHS_FOR_STATUS = 3
_MAX_BASELINE_MONTHS = 36
_MAX_SPARKLINE_MONTHS = 24
_MONTH_FRACTION_PRECISION = Decimal("0.0001")


@dataclass(frozen=True)
class CurrencyRate:
    """Single derived monthly rate or percentile in one reporting currency."""

    amount: Decimal | None
    complete: bool


@dataclass(frozen=True)
class CurrencyRatePair:
    """EUR and DKK derived values kept in parallel."""

    eur: CurrencyRate
    dkk: CurrencyRate


@dataclass(frozen=True)
class CurrencyPercentPair:
    """EUR and DKK percentage deltas (None when baseline <= 0 or incomplete)."""

    eur: Decimal | None
    dkk: Decimal | None


@dataclass(frozen=True)
class MonthlyExpensePoint:
    """One calendar month in a category's sparkline."""

    month: date
    net_expenses: CurrencyPair | None


@dataclass(frozen=True)
class TopExpenseTransaction:
    """Largest single gross expense allocation in the current window."""

    transaction_id: str
    value_date: date
    description: str | None
    counterparty: str | None
    amount: CurrencyPair
    share_of_gross_pct: CurrencyPercentPair


@dataclass(frozen=True)
class ExpenseDriverNode:
    """Hierarchical expense category with median baseline, delta, and outlier signal."""

    category_id: str
    parent_id: str | None
    name: str
    sort_order: int
    archived: bool
    transaction_count: int
    current_monthly: CurrencyRatePair
    baseline_median: CurrencyRatePair
    baseline_p25: CurrencyRatePair
    baseline_p75: CurrencyRatePair
    delta_monthly: CurrencyRatePair
    delta_pct: CurrencyPercentPair
    status: DriverStatus
    is_one_off: bool
    top_transaction: TopExpenseTransaction | None
    sparkline: tuple[MonthlyExpensePoint, ...]
    children: tuple[ExpenseDriverNode, ...]


@dataclass(frozen=True)
class ExpenseDriversSummary:
    """Headline run-rate vs. actual spending across all non-excluded expenses."""

    current_monthly: CurrencyRatePair
    current_ex_one_offs_monthly: CurrencyRatePair
    one_off_impact_monthly: CurrencyRatePair
    baseline_median: CurrencyRatePair
    baseline_p25: CurrencyRatePair
    baseline_p75: CurrencyRatePair
    delta_monthly: CurrencyRatePair
    delta_pct: CurrencyPercentPair


@dataclass(frozen=True)
class ExpenseDriversReport:
    """Complete expense-drivers calculation result."""

    since: date
    until: date
    months_in_window: Decimal
    baseline_since: date | None
    baseline_until: date | None
    baseline_month_count: int
    requested_baseline_months: int
    excluded_category_ids: tuple[str, ...]
    summary: ExpenseDriversSummary
    categories: tuple[ExpenseDriverNode, ...]


@dataclass
class _TxContribution:
    transaction: BankTransaction
    amount: _MetricAccumulator = field(default_factory=_MetricAccumulator)


@dataclass
class _DriverAccumulators:
    current_gross_by_cat: dict[str, _MetricAccumulator] = field(
        default_factory=lambda: defaultdict(_MetricAccumulator)
    )
    current_refunds_by_cat: dict[str, _MetricAccumulator] = field(
        default_factory=lambda: defaultdict(_MetricAccumulator)
    )
    current_tx_ids_by_cat: dict[str, set[str]] = field(default_factory=lambda: defaultdict(set))
    current_tx_gross_by_cat: dict[str, dict[str, _TxContribution]] = field(
        default_factory=lambda: defaultdict(dict)
    )
    monthly_gross_by_cat: dict[str, dict[date, _MetricAccumulator]] = field(
        default_factory=lambda: defaultdict(lambda: defaultdict(_MetricAccumulator))
    )
    monthly_refunds_by_cat: dict[str, dict[date, _MetricAccumulator]] = field(
        default_factory=lambda: defaultdict(lambda: defaultdict(_MetricAccumulator))
    )
    total_current_gross: _MetricAccumulator = field(default_factory=_MetricAccumulator)
    total_current_refunds: _MetricAccumulator = field(default_factory=_MetricAccumulator)
    total_monthly_gross: dict[date, _MetricAccumulator] = field(
        default_factory=lambda: defaultdict(_MetricAccumulator)
    )
    total_monthly_refunds: dict[date, _MetricAccumulator] = field(
        default_factory=lambda: defaultdict(_MetricAccumulator)
    )


@dataclass(frozen=True)
class _DriverContext:
    category_by_id: dict[str, Category]
    children_by_parent: dict[str | None, list[str]]
    accumulators: _DriverAccumulators
    baseline_month_starts: tuple[date, ...]
    sparkline_month_starts: tuple[date, ...]
    first_history_month: date | None
    months_in_window: Decimal


def shift_months(month_start: date, offset: int) -> date:
    """Shift a first-of-month date by ``offset`` calendar months."""
    total = (month_start.year * 12 + (month_start.month - 1)) + offset
    year, month_zero = divmod(total, 12)
    return date(year, month_zero + 1, 1)


def month_end(month_start: date) -> date:
    """Return the last calendar day of ``month_start``'s month."""
    _, last_day = calendar.monthrange(month_start.year, month_start.month)
    return month_start.replace(day=last_day)


def driver_fetch_since(
    *,
    since: date,
    until: date,
    baseline_months: int,
    sparkline_months: int = 12,
) -> date:
    """Earliest date required from the warehouse to compute baseline + sparkline."""
    _validate_window(since, until)
    baseline_start = shift_months(since.replace(day=1), -baseline_months)
    sparkline_start = shift_months(until.replace(day=1), -(sparkline_months - 1))
    return min(since, baseline_start, sparkline_start)


def compute_expense_drivers(
    transactions: Iterable[BankTransaction],
    categories: Iterable[Category],
    *,
    since: date,
    until: date,
    baseline_months: int = 12,
    sparkline_months: int = 12,
    history_start: date | None = None,
    account_ids: frozenset[str] | None = None,
    entity_ids: frozenset[str] | None = None,
    exclude_category_ids: frozenset[str] = frozenset(),
) -> ExpenseDriversReport:
    """Compute outlier-resistant expense drivers and 12M median baselines."""
    _validate_window(since, until)
    if baseline_months < 1 or baseline_months > _MAX_BASELINE_MONTHS:
        raise HouseholdReportingError(f"baseline_months out of range: {baseline_months}")
    if sparkline_months < 1 or sparkline_months > _MAX_SPARKLINE_MONTHS:
        raise HouseholdReportingError(f"sparkline_months out of range: {sparkline_months}")

    category_list = tuple(categories)
    ancestors = _category_ancestors(category_list)
    category_by_id = {category.category_id: category for category in category_list}
    category_kinds = {category.category_id: category.kind for category in category_list}
    excluded_set = _expand_excluded_categories(ancestors, exclude_category_ids)

    first_history_month = history_start.replace(day=1) if history_start is not None else None
    baseline_month_starts = _baseline_months(since, baseline_months, first_history_month)
    sparkline_month_starts = tuple(
        shift_months(until.replace(day=1), -offset)
        for offset in range(sparkline_months - 1, -1, -1)
    )
    active_months = frozenset(baseline_month_starts) | frozenset(sparkline_month_starts)

    accumulators = _accumulate_driver_facts(
        transactions=transactions,
        ancestors=ancestors,
        category_kinds=category_kinds,
        since=since,
        until=until,
        active_months=active_months,
        first_history_month=first_history_month,
        account_ids=account_ids,
        entity_ids=entity_ids,
        excluded_set=excluded_set,
    )
    children_by_parent: dict[str | None, list[str]] = defaultdict(list)
    for category in category_list:
        if category.kind == "expense" and category.category_id not in excluded_set:
            children_by_parent[category.parent_id].append(category.category_id)

    months_in_window = _months_in_window(since, until)
    context = _DriverContext(
        category_by_id=category_by_id,
        children_by_parent=children_by_parent,
        accumulators=accumulators,
        baseline_month_starts=baseline_month_starts,
        sparkline_month_starts=sparkline_month_starts,
        first_history_month=first_history_month,
        months_in_window=months_in_window,
    )
    root_nodes = tuple(
        sorted(
            (
                node
                for root_id in children_by_parent.get(None, [])
                if (node := _build_driver_node(context, root_id)) is not None
            ),
            key=_driver_sort_key,
        )
    )
    summary = _build_driver_summary(context, root_nodes)

    return ExpenseDriversReport(
        since=since,
        until=until,
        months_in_window=months_in_window,
        baseline_since=baseline_month_starts[0] if baseline_month_starts else None,
        baseline_until=month_end(baseline_month_starts[-1]) if baseline_month_starts else None,
        baseline_month_count=len(baseline_month_starts),
        requested_baseline_months=baseline_months,
        excluded_category_ids=tuple(sorted(exclude_category_ids)),
        summary=summary,
        categories=root_nodes,
    )


def _expand_excluded_categories(
    ancestors: dict[str, tuple[str, ...]],
    exclude_category_ids: frozenset[str],
) -> frozenset[str]:
    expanded: set[str] = set()
    for excluded_id in exclude_category_ids:
        if excluded_id not in ancestors:
            raise HouseholdReportingError(f"unknown excluded category id: {excluded_id}")
        expanded.update(_descendants(ancestors, excluded_id))
    return frozenset(expanded)


def _baseline_months(
    since: date,
    baseline_months: int,
    first_history_month: date | None,
) -> tuple[date, ...]:
    if first_history_month is None:
        return ()
    current_first_month = since.replace(day=1)
    raw = (shift_months(current_first_month, -offset) for offset in range(baseline_months, 0, -1))
    return tuple(month for month in raw if month >= first_history_month)


def _accumulate_driver_facts(
    *,
    transactions: Iterable[BankTransaction],
    ancestors: dict[str, tuple[str, ...]],
    category_kinds: dict[str, str | None],
    since: date,
    until: date,
    active_months: frozenset[date],
    first_history_month: date | None,
    account_ids: frozenset[str] | None,
    entity_ids: frozenset[str] | None,
    excluded_set: frozenset[str],
) -> _DriverAccumulators:
    acc = _DriverAccumulators()
    seen: set[str] = set()
    for transaction in transactions:
        _validate_transaction(transaction, ancestors, category_kinds)
        if transaction.transaction_id in seen:
            raise HouseholdReportingError(
                f"duplicate bank transaction id: {transaction.transaction_id}"
            )
        seen.add(transaction.transaction_id)
        if account_ids is not None and transaction.account_id not in account_ids:
            continue
        if entity_ids is not None and transaction.entity_id not in entity_ids:
            continue

        in_current = since <= transaction.value_date <= until
        tx_month = transaction.value_date.replace(day=1)
        in_monthly = (
            tx_month in active_months
            and first_history_month is not None
            and tx_month >= first_history_month
        )
        if not in_current and not in_monthly:
            continue

        for allocation in transaction.allocations:
            if not _is_included_expense_or_refund(allocation, excluded_set):
                continue
            _record_allocation(
                acc=acc,
                transaction=transaction,
                allocation=allocation,
                ancestors=ancestors,
                excluded_set=excluded_set,
                in_current=in_current,
                in_monthly=in_monthly,
                tx_month=tx_month,
            )
    return acc


def _record_allocation(
    *,
    acc: _DriverAccumulators,
    transaction: BankTransaction,
    allocation: BankAllocation,
    ancestors: dict[str, tuple[str, ...]],
    excluded_set: frozenset[str],
    in_current: bool,
    in_monthly: bool,
    tx_month: date,
) -> None:
    is_expense = allocation.treatment is AllocationTreatment.EXPENSE or (
        allocation.treatment is AllocationTreatment.UNCLASSIFIED and allocation.amount_native < 0
    )
    if is_expense:
        _record_expense_allocation(
            acc=acc,
            transaction=transaction,
            allocation=allocation,
            ancestors=ancestors,
            excluded_set=excluded_set,
            in_current=in_current,
            in_monthly=in_monthly,
            tx_month=tx_month,
        )
        return
    _record_refund_allocation(
        acc=acc,
        transaction=transaction,
        allocation=allocation,
        ancestors=ancestors,
        excluded_set=excluded_set,
        in_current=in_current,
        in_monthly=in_monthly,
        tx_month=tx_month,
    )


def _record_expense_allocation(
    *,
    acc: _DriverAccumulators,
    transaction: BankTransaction,
    allocation: BankAllocation,
    ancestors: dict[str, tuple[str, ...]],
    excluded_set: frozenset[str],
    in_current: bool,
    in_monthly: bool,
    tx_month: date,
) -> None:
    abs_eur = _absolute_or_none(allocation.amount_eur)
    abs_dkk = _absolute_or_none(allocation.amount_dkk)
    if in_current:
        acc.total_current_gross.add(abs_eur, abs_dkk)
    if in_monthly:
        acc.total_monthly_gross[tx_month].add(abs_eur, abs_dkk)
    if allocation.category_id is None:
        return
    for ancestor_id in ancestors[allocation.category_id]:
        if ancestor_id in excluded_set:
            continue
        if in_current:
            acc.current_gross_by_cat[ancestor_id].add(abs_eur, abs_dkk)
            acc.current_tx_ids_by_cat[ancestor_id].add(transaction.transaction_id)
            contrib = acc.current_tx_gross_by_cat[ancestor_id].get(transaction.transaction_id)
            if contrib is None:
                contrib = _TxContribution(transaction=transaction)
                acc.current_tx_gross_by_cat[ancestor_id][transaction.transaction_id] = contrib
            contrib.amount.add(abs_eur, abs_dkk)
        if in_monthly:
            acc.monthly_gross_by_cat[ancestor_id][tx_month].add(abs_eur, abs_dkk)


def _record_refund_allocation(
    *,
    acc: _DriverAccumulators,
    transaction: BankTransaction,
    allocation: BankAllocation,
    ancestors: dict[str, tuple[str, ...]],
    excluded_set: frozenset[str],
    in_current: bool,
    in_monthly: bool,
    tx_month: date,
) -> None:
    if in_current:
        acc.total_current_refunds.add(allocation.amount_eur, allocation.amount_dkk)
    if in_monthly:
        acc.total_monthly_refunds[tx_month].add(allocation.amount_eur, allocation.amount_dkk)
    if allocation.category_id is None:
        return
    for ancestor_id in ancestors[allocation.category_id]:
        if ancestor_id in excluded_set:
            continue
        if in_current:
            acc.current_refunds_by_cat[ancestor_id].add(
                allocation.amount_eur, allocation.amount_dkk
            )
            acc.current_tx_ids_by_cat[ancestor_id].add(transaction.transaction_id)
        if in_monthly:
            acc.monthly_refunds_by_cat[ancestor_id][tx_month].add(
                allocation.amount_eur, allocation.amount_dkk
            )


def _build_driver_node(context: _DriverContext, category_id: str) -> ExpenseDriverNode | None:
    acc = context.accumulators
    category = context.category_by_id[category_id]
    child_nodes = tuple(
        sorted(
            (
                node
                for child_id in context.children_by_parent.get(category_id, [])
                if (node := _build_driver_node(context, child_id)) is not None
            ),
            key=_driver_sort_key,
        )
    )
    current_gross = acc.current_gross_by_cat[category_id].finish()
    current_refunds = acc.current_refunds_by_cat[category_id].finish()
    current_net = _subtract_pairs(current_gross, current_refunds)

    baseline_pairs = [
        _subtract_pairs(
            acc.monthly_gross_by_cat[category_id][month].finish(),
            acc.monthly_refunds_by_cat[category_id][month].finish(),
        )
        for month in context.baseline_month_starts
    ]
    sparkline = tuple(
        MonthlyExpensePoint(
            month=month,
            net_expenses=(
                _subtract_pairs(
                    acc.monthly_gross_by_cat[category_id][month].finish(),
                    acc.monthly_refunds_by_cat[category_id][month].finish(),
                )
                if context.first_history_month is not None and month >= context.first_history_month
                else None
            ),
        )
        for month in context.sparkline_month_starts
    )

    has_activity = (
        bool(child_nodes)
        or bool(acc.current_tx_ids_by_cat[category_id])
        or _pair_has_activity(current_net)
        or any(_pair_has_activity(pair) for pair in baseline_pairs)
        or any(
            point.net_expenses is not None and _pair_has_activity(point.net_expenses)
            for point in sparkline
        )
    )
    if not has_activity:
        return None

    current_monthly = _divide_pair_to_rate(current_net, context.months_in_window)
    baseline_median = _quantile_pair(baseline_pairs, Decimal("0.5"))
    baseline_p25 = _quantile_pair(baseline_pairs, Decimal("0.25"))
    baseline_p75 = _quantile_pair(baseline_pairs, Decimal("0.75"))
    delta_monthly = _subtract_rate_pairs(current_monthly, baseline_median)
    delta_pct = _percent_delta_pair(delta_monthly, baseline_median)

    top_tx = _select_top_transaction(
        acc.current_tx_gross_by_cat[category_id].values(),
        category_gross=current_gross,
    )
    is_one_off = _detect_one_off(
        baseline_month_count=len(context.baseline_month_starts),
        current_monthly=current_monthly,
        baseline_median=baseline_median,
        baseline_p25=baseline_p25,
        baseline_p75=baseline_p75,
        delta_monthly=delta_monthly,
        months_in_window=context.months_in_window,
        top_transaction=top_tx,
    )
    status = _classify_status(
        baseline_month_count=len(context.baseline_month_starts),
        current_monthly=current_monthly,
        baseline_p25=baseline_p25,
        baseline_p75=baseline_p75,
        delta_monthly=delta_monthly,
        is_one_off=is_one_off,
    )
    return ExpenseDriverNode(
        category_id=category.category_id,
        parent_id=category.parent_id,
        name=category.name,
        sort_order=category.sort_order,
        archived=category.archived,
        transaction_count=len(acc.current_tx_ids_by_cat[category_id]),
        current_monthly=current_monthly,
        baseline_median=baseline_median,
        baseline_p25=baseline_p25,
        baseline_p75=baseline_p75,
        delta_monthly=delta_monthly,
        delta_pct=delta_pct,
        status=status,
        is_one_off=is_one_off,
        top_transaction=top_tx,
        sparkline=sparkline,
        children=child_nodes,
    )


def _build_driver_summary(
    context: _DriverContext,
    root_nodes: Sequence[ExpenseDriverNode],
) -> ExpenseDriversSummary:
    acc = context.accumulators
    total_current_net = _subtract_pairs(
        acc.total_current_gross.finish(),
        acc.total_current_refunds.finish(),
    )
    total_baseline_pairs = [
        _subtract_pairs(
            acc.total_monthly_gross[month].finish(),
            acc.total_monthly_refunds[month].finish(),
        )
        for month in context.baseline_month_starts
    ]
    total_current_monthly = _divide_pair_to_rate(total_current_net, context.months_in_window)
    total_baseline_median = _quantile_pair(total_baseline_pairs, Decimal("0.5"))
    total_baseline_p25 = _quantile_pair(total_baseline_pairs, Decimal("0.25"))
    total_baseline_p75 = _quantile_pair(total_baseline_pairs, Decimal("0.75"))
    total_delta_monthly = _subtract_rate_pairs(total_current_monthly, total_baseline_median)
    total_delta_pct = _percent_delta_pair(total_delta_monthly, total_baseline_median)

    one_off_acc = _MetricAccumulator()
    _collect_one_off_impacts(root_nodes, one_off_acc, seen_tx_ids=set())
    one_off_impact_monthly = _divide_pair_to_rate(one_off_acc.finish(), context.months_in_window)
    current_ex_one_offs_monthly = _subtract_rate_pairs(
        total_current_monthly, one_off_impact_monthly
    )
    return ExpenseDriversSummary(
        current_monthly=total_current_monthly,
        current_ex_one_offs_monthly=current_ex_one_offs_monthly,
        one_off_impact_monthly=one_off_impact_monthly,
        baseline_median=total_baseline_median,
        baseline_p25=total_baseline_p25,
        baseline_p75=total_baseline_p75,
        delta_monthly=total_delta_monthly,
        delta_pct=total_delta_pct,
    )


def _collect_one_off_impacts(
    nodes: Sequence[ExpenseDriverNode],
    acc: _MetricAccumulator,
    *,
    seen_tx_ids: set[str],
) -> None:
    """Include flagged descendants without double-counting ancestor/descendant overlap."""
    for node in nodes:
        if (
            node.is_one_off
            and node.top_transaction is not None
            and node.top_transaction.transaction_id not in seen_tx_ids
        ):
            seen_tx_ids.add(node.top_transaction.transaction_id)
            acc.add(
                node.top_transaction.amount.eur.amount,
                node.top_transaction.amount.dkk.amount,
            )
        if node.children:
            _collect_one_off_impacts(node.children, acc, seen_tx_ids=seen_tx_ids)


def _is_included_expense_or_refund(
    allocation: BankAllocation,
    excluded_category_ids: frozenset[str],
) -> bool:
    if allocation.category_id is not None and allocation.category_id in excluded_category_ids:
        return False
    if allocation.treatment in (AllocationTreatment.EXPENSE, AllocationTreatment.REFUND):
        return True
    return allocation.treatment is AllocationTreatment.UNCLASSIFIED and allocation.amount_native < 0


def _months_in_window(since: date, until: date) -> Decimal:
    """Sum the exact covered calendar fraction of every month spanned by ``since..until``."""
    if since.day == 1 and (until + timedelta(days=1)).day == 1:
        return Decimal((until.year - since.year) * 12 + (until.month - since.month) + 1)
    total = Decimal(0)
    month_cursor = since.replace(day=1)
    last_month = until.replace(day=1)
    while month_cursor <= last_month:
        overlap_start = max(since, month_cursor)
        overlap_end = min(until, month_end(month_cursor))
        covered_days = (overlap_end - overlap_start).days + 1
        _, month_days = calendar.monthrange(month_cursor.year, month_cursor.month)
        total += Decimal(covered_days) / Decimal(month_days)
        month_cursor = shift_months(month_cursor, 1)
    return total.quantize(_MONTH_FRACTION_PRECISION, rounding=ROUND_HALF_UP)


def _quantize_cent(value: Decimal) -> Decimal:
    return value.quantize(_CENT, rounding=ROUND_HALF_UP)


def _divide_pair_to_rate(pair: CurrencyPair, divisor: Decimal) -> CurrencyRatePair:
    def one(item: CurrencyAmount) -> CurrencyRate:
        if not item.complete or item.amount is None:
            return CurrencyRate(amount=None, complete=False)
        return CurrencyRate(amount=_quantize_cent(item.amount / divisor), complete=True)

    return CurrencyRatePair(eur=one(pair.eur), dkk=one(pair.dkk))


def _quantile(sorted_values: Sequence[Decimal], p: Decimal) -> Decimal:
    """Linearly interpolated percentile (PostgreSQL percentile_cont / Type 7)."""
    n = len(sorted_values)
    if n == 1:
        return _quantize_cent(sorted_values[0])
    pos = p * Decimal(n - 1)
    lo = int(pos)
    hi = min(lo + 1, n - 1)
    frac = pos - Decimal(lo)
    result = sorted_values[lo] + frac * (sorted_values[hi] - sorted_values[lo])
    return _quantize_cent(result)


def _quantile_pair(pairs: Sequence[CurrencyPair], p: Decimal) -> CurrencyRatePair:
    def one(values: Sequence[CurrencyAmount]) -> CurrencyRate:
        if not values or any(not item.complete or item.amount is None for item in values):
            return CurrencyRate(amount=None, complete=False)
        sorted_amounts = sorted(item.amount for item in values if item.amount is not None)
        return CurrencyRate(amount=_quantile(sorted_amounts, p), complete=True)

    return CurrencyRatePair(
        eur=one([pair.eur for pair in pairs]),
        dkk=one([pair.dkk for pair in pairs]),
    )


def _subtract_rate_pairs(
    left: CurrencyRatePair,
    right: CurrencyRatePair,
) -> CurrencyRatePair:
    def one(a: CurrencyRate, b: CurrencyRate) -> CurrencyRate:
        if not a.complete or not b.complete or a.amount is None or b.amount is None:
            return CurrencyRate(amount=None, complete=False)
        return CurrencyRate(amount=_quantize_cent(a.amount - b.amount), complete=True)

    return CurrencyRatePair(eur=one(left.eur, right.eur), dkk=one(left.dkk, right.dkk))


def _percent_delta_pair(
    delta: CurrencyRatePair,
    baseline: CurrencyRatePair,
) -> CurrencyPercentPair:
    def one(d: CurrencyRate, b: CurrencyRate) -> Decimal | None:
        if not d.complete or not b.complete or d.amount is None or b.amount is None:
            return None
        if b.amount <= 0:
            return None
        return ((d.amount / b.amount) * _HUNDRED).quantize(_TENTH, rounding=ROUND_HALF_UP)

    return CurrencyPercentPair(eur=one(delta.eur, baseline.eur), dkk=one(delta.dkk, baseline.dkk))


def _pair_has_activity(pair: CurrencyPair) -> bool:
    return (
        pair.eur.known_subtotal != 0
        or pair.dkk.known_subtotal != 0
        or pair.eur.missing_count > 0
        or pair.dkk.missing_count > 0
    )


def _share_pct(part: CurrencyAmount, whole: CurrencyAmount) -> Decimal | None:
    if (
        not part.complete
        or part.amount is None
        or not whole.complete
        or whole.amount is None
        or whole.amount <= 0
    ):
        return None
    return ((part.amount / whole.amount) * _HUNDRED).quantize(_TENTH, rounding=ROUND_HALF_UP)


def _select_top_transaction(
    contributions: Iterable[_TxContribution],
    *,
    category_gross: CurrencyPair,
) -> TopExpenseTransaction | None:
    materialized = [(contrib, contrib.amount.finish()) for contrib in contributions]
    if not materialized:
        return None
    rank_currency = _ranking_currency(category_gross, materialized)
    best: tuple[Decimal, TopExpenseTransaction] | None = None
    for contrib, pair in materialized:
        magnitude = pair.eur.known_subtotal if rank_currency == "eur" else pair.dkk.known_subtotal
        if magnitude <= 0:
            continue
        candidate = TopExpenseTransaction(
            transaction_id=contrib.transaction.transaction_id,
            value_date=contrib.transaction.value_date,
            description=contrib.transaction.description,
            counterparty=contrib.transaction.counterparty,
            amount=pair,
            share_of_gross_pct=CurrencyPercentPair(
                eur=_share_pct(pair.eur, category_gross.eur),
                dkk=_share_pct(pair.dkk, category_gross.dkk),
            ),
        )
        if best is None or magnitude > best[0]:
            best = (magnitude, candidate)
    return best[1] if best is not None else None


def _ranking_currency(
    category_gross: CurrencyPair,
    materialized: Sequence[tuple[_TxContribution, CurrencyPair]],
) -> Literal["eur", "dkk"]:
    if category_gross.eur.complete and category_gross.eur.amount is not None:
        return "eur"
    if category_gross.dkk.complete and category_gross.dkk.amount is not None:
        return "dkk"
    if any(pair.eur.known_subtotal > 0 for _, pair in materialized):
        return "eur"
    return "dkk"


def _detect_one_off(
    *,
    baseline_month_count: int,
    current_monthly: CurrencyRatePair,
    baseline_median: CurrencyRatePair,
    baseline_p25: CurrencyRatePair,
    baseline_p75: CurrencyRatePair,
    delta_monthly: CurrencyRatePair,
    months_in_window: Decimal,
    top_transaction: TopExpenseTransaction | None,
) -> bool:
    if baseline_month_count < _MIN_HISTORY_MONTHS_FOR_STATUS or top_transaction is None:
        return False
    selected = _pick_one_off_currency(
        current_monthly=current_monthly,
        baseline_median=baseline_median,
        baseline_p25=baseline_p25,
        baseline_p75=baseline_p75,
        delta_monthly=delta_monthly,
        top_transaction=top_transaction,
    )
    if selected is None:
        return False
    current, median, p25, p75, delta, top_amount, share_pct = selected
    if delta <= 0 or current <= p75:
        return False
    iqr = p75 - p25
    if iqr > 0:
        if current <= p75 + _ONE_OFF_IQR_MULTIPLIER * iqr:
            return False
    elif median > 0 and (delta / median) < _ONE_OFF_MIN_ZERO_IQR_RATIO:
        return False
    excess_total = delta * months_in_window
    return (
        share_pct / _HUNDRED
    ) >= _ONE_OFF_GROSS_SHARE and top_amount >= _ONE_OFF_EXCESS_SHARE * excess_total


def _pick_one_off_currency(
    *,
    current_monthly: CurrencyRatePair,
    baseline_median: CurrencyRatePair,
    baseline_p25: CurrencyRatePair,
    baseline_p75: CurrencyRatePair,
    delta_monthly: CurrencyRatePair,
    top_transaction: TopExpenseTransaction,
) -> tuple[Decimal, Decimal, Decimal, Decimal, Decimal, Decimal, Decimal] | None:
    for cur, med, p25, p75, d_rate, t_amt, share in (
        (
            current_monthly.eur,
            baseline_median.eur,
            baseline_p25.eur,
            baseline_p75.eur,
            delta_monthly.eur,
            top_transaction.amount.eur,
            top_transaction.share_of_gross_pct.eur,
        ),
        (
            current_monthly.dkk,
            baseline_median.dkk,
            baseline_p25.dkk,
            baseline_p75.dkk,
            delta_monthly.dkk,
            top_transaction.amount.dkk,
            top_transaction.share_of_gross_pct.dkk,
        ),
    ):
        if (
            cur.complete
            and cur.amount is not None
            and med.complete
            and med.amount is not None
            and p25.complete
            and p25.amount is not None
            and p75.complete
            and p75.amount is not None
            and d_rate.complete
            and d_rate.amount is not None
            and t_amt.complete
            and t_amt.amount is not None
            and share is not None
        ):
            return (
                cur.amount,
                med.amount,
                p25.amount,
                p75.amount,
                d_rate.amount,
                t_amt.amount,
                share,
            )
    return None


def _classify_status(
    *,
    baseline_month_count: int,
    current_monthly: CurrencyRatePair,
    baseline_p25: CurrencyRatePair,
    baseline_p75: CurrencyRatePair,
    delta_monthly: CurrencyRatePair,
    is_one_off: bool,
) -> DriverStatus:
    if baseline_month_count < _MIN_HISTORY_MONTHS_FOR_STATUS:
        return "insufficient_history"
    if is_one_off:
        return "one_off"
    for cur, p25, p75, delta in (
        (current_monthly.eur, baseline_p25.eur, baseline_p75.eur, delta_monthly.eur),
        (current_monthly.dkk, baseline_p25.dkk, baseline_p75.dkk, delta_monthly.dkk),
    ):
        if (
            cur.complete
            and cur.amount is not None
            and p25.complete
            and p25.amount is not None
            and p75.complete
            and p75.amount is not None
            and delta.complete
            and delta.amount is not None
        ):
            if cur.amount > p75.amount and delta.amount > 0:
                return "above_normal"
            if cur.amount < p25.amount and delta.amount < 0:
                return "below_normal"
            return "normal"
    return "insufficient_history"


def _driver_sort_key(node: ExpenseDriverNode) -> tuple[Decimal, Decimal, str]:
    abs_delta = (
        abs(node.delta_monthly.eur.amount)
        if node.delta_monthly.eur.complete and node.delta_monthly.eur.amount is not None
        else (
            abs(node.delta_monthly.dkk.amount)
            if node.delta_monthly.dkk.complete and node.delta_monthly.dkk.amount is not None
            else Decimal(-1)
        )
    )
    current = (
        node.current_monthly.eur.amount
        if node.current_monthly.eur.complete and node.current_monthly.eur.amount is not None
        else Decimal(0)
    )
    return (-abs_delta, -current, node.name.casefold())
