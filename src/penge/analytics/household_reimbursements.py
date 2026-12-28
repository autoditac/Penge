"""Cumulative and annual reimbursement tracking for pass-through household categories.

Designed for categories with delayed, multi-payer reimbursements (such as
private health insurance + Beihilfe medical expenses), where bank debits
(``expense``) and reimbursements (``refund``) on the same expense category
often land weeks or months apart and across calendar-year boundaries.
"""

from __future__ import annotations

import re
import unicodedata
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import date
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
from penge.analytics.household_drivers import CurrencyPercentPair, shift_months

ReimbursementItemKind = Literal["expense", "reimbursement"]

_TENTH = Decimal("0.1")
_HUNDRED = Decimal(100)
_UNKNOWN_LABEL = "Unknown"
_DEFAULT_LEDGER_LIMIT = 500
_LEGAL_SUFFIX_RE = re.compile(
    r"""
    (?:[\s,-]+
        (?:
            a\.?\s*g\.?
            |v\.?\s*v\.?\s*a\.?\s*g\.?
            |e\.?\s*v\.?
            |gmbh(?:\s*&\s*co\.?\s*kg)?
            |mbh
            |ag
            |se
            |ohg
            |kg
            |a/s
            |aps
        )
    )+\s*$
    """,
    re.IGNORECASE | re.VERBOSE,
)
_COMPOUND_FUGEN_S_RE = re.compile(r"versicherung[\s-]*s?[\s-]*verein")
_NON_ALNUM_RE = re.compile(r"[^\w]+")


@dataclass(frozen=True)
class ReimbursementPayerSummary:
    """Reimbursements grouped by a single payer (e.g. Beihilfe or Debeka)."""

    payer: str
    amount: CurrencyPair
    share_of_expenses_pct: CurrencyPercentPair
    share_of_reimbursements_pct: CurrencyPercentPair
    transaction_count: int


@dataclass(frozen=True)
class ReimbursementPeriodTotals:
    """Gross expenses, reimbursements, open advance, and payer breakdown."""

    gross_expenses: CurrencyPair
    total_reimbursements: CurrencyPair
    open_advance: CurrencyPair
    reimbursement_rate_pct: CurrencyPercentPair
    expense_count: int
    reimbursement_count: int
    payers: tuple[ReimbursementPayerSummary, ...]


@dataclass(frozen=True)
class ReimbursementYearSummary:
    """Calendar-year reimbursement summary."""

    year: int
    totals: ReimbursementPeriodTotals


@dataclass(frozen=True)
class ReimbursementMonthlyPoint:
    """Monthly flows and cumulative running open advance."""

    month: date
    gross_expenses: CurrencyPair
    reimbursements: CurrencyPair
    cumulative_gross_expenses: CurrencyPair
    cumulative_reimbursements: CurrencyPair
    cumulative_open_advance: CurrencyPair


@dataclass(frozen=True)
class ReimbursementLedgerItem:
    """Single expense or reimbursement line belonging to the selected categories."""

    transaction_id: str
    value_date: date
    kind: ReimbursementItemKind
    payer_or_provider: str
    description: str | None
    counterparty: str | None
    category_id: str
    category_name: str
    amount_native: Decimal
    currency: str
    amount_reporting: CurrencyPair


@dataclass(frozen=True)
class ReimbursementsReport:
    """Complete reimbursement tracking projection."""

    since: date
    until: date
    category_ids: tuple[str, ...]
    totals: ReimbursementPeriodTotals
    years: tuple[ReimbursementYearSummary, ...]
    monthly: tuple[ReimbursementMonthlyPoint, ...]
    items: tuple[ReimbursementLedgerItem, ...]
    total_items: int


@dataclass
class _PayerAccumulator:
    display_name: str
    amount: _MetricAccumulator = field(default_factory=_MetricAccumulator)
    transaction_ids: set[str] = field(default_factory=set)


@dataclass
class _PeriodAccumulator:
    gross_expenses: _MetricAccumulator = field(default_factory=_MetricAccumulator)
    reimbursements: _MetricAccumulator = field(default_factory=_MetricAccumulator)
    expense_tx_ids: set[str] = field(default_factory=set)
    reimbursement_tx_ids: set[str] = field(default_factory=set)
    payers: dict[str, _PayerAccumulator] = field(default_factory=dict)

    def add_expense(
        self,
        transaction_id: str,
        eur: Decimal | None,
        dkk: Decimal | None,
    ) -> None:
        self.gross_expenses.add(eur, dkk)
        self.expense_tx_ids.add(transaction_id)

    def add_reimbursement(
        self,
        transaction_id: str,
        payer_key: str,
        payer_label: str,
        eur: Decimal | None,
        dkk: Decimal | None,
    ) -> None:
        self.reimbursements.add(eur, dkk)
        self.reimbursement_tx_ids.add(transaction_id)
        payer = self.payers.get(payer_key)
        if payer is None:
            payer = _PayerAccumulator(display_name=payer_label)
            self.payers[payer_key] = payer
        elif _label_rank(payer_label) < _label_rank(payer.display_name):
            payer.display_name = payer_label
        payer.amount.add(eur, dkk)
        payer.transaction_ids.add(transaction_id)

    def finish(self) -> ReimbursementPeriodTotals:
        gross = self.gross_expenses.finish()
        reimb = self.reimbursements.finish()
        open_advance = _subtract_pairs(gross, reimb)
        rate = _ratio_pct_pair(reimb, gross)
        payer_rows = [
            ReimbursementPayerSummary(
                payer=payer.display_name,
                amount=(amount := payer.amount.finish()),
                share_of_expenses_pct=_ratio_pct_pair(amount, gross),
                share_of_reimbursements_pct=_ratio_pct_pair(amount, reimb),
                transaction_count=len(payer.transaction_ids),
            )
            for payer in self.payers.values()
        ]
        rank_eur = reimb.eur.complete or (
            not reimb.dkk.complete and any(p.amount.eur.known_subtotal > 0 for p in payer_rows)
        )
        payer_rows.sort(
            key=lambda p: (
                -(p.amount.eur.known_subtotal if rank_eur else p.amount.dkk.known_subtotal),
                p.payer.casefold(),
            )
        )
        return ReimbursementPeriodTotals(
            gross_expenses=gross,
            total_reimbursements=reimb,
            open_advance=open_advance,
            reimbursement_rate_pct=rate,
            expense_count=len(self.expense_tx_ids),
            reimbursement_count=len(self.reimbursement_tx_ids),
            payers=tuple(payer_rows),
        )


def compute_reimbursements(
    transactions: Iterable[BankTransaction],
    categories: Iterable[Category],
    *,
    category_ids: Iterable[str],
    since: date,
    until: date,
    account_ids: frozenset[str] | None = None,
    entity_ids: frozenset[str] | None = None,
    ledger_limit: int = _DEFAULT_LEDGER_LIMIT,
) -> ReimbursementsReport:
    """Compute cumulative, yearly, and monthly reimbursement tracking metrics."""
    _validate_window(since, until)
    if ledger_limit < 1:
        raise HouseholdReportingError(f"ledger_limit must be positive: {ledger_limit}")

    category_list = tuple(categories)
    ancestors = _category_ancestors(category_list)
    category_by_id = {category.category_id: category for category in category_list}
    category_kinds = {category.category_id: category.kind for category in category_list}

    requested_ids = tuple(dict.fromkeys(category_ids))
    if not requested_ids:
        raise HouseholdReportingError("at least one expense category_id is required")
    selected_categories = _expand_expense_categories(requested_ids, ancestors, category_by_id)

    overall = _PeriodAccumulator()
    by_year: dict[int, _PeriodAccumulator] = defaultdict(_PeriodAccumulator)
    monthly_gross: dict[date, _MetricAccumulator] = defaultdict(_MetricAccumulator)
    monthly_reimb: dict[date, _MetricAccumulator] = defaultdict(_MetricAccumulator)
    ledger_items: list[ReimbursementLedgerItem] = []

    seen_transactions: set[str] = set()
    for transaction in transactions:
        _validate_transaction(transaction, ancestors, category_kinds)
        if transaction.transaction_id in seen_transactions:
            raise HouseholdReportingError(
                f"duplicate bank transaction id: {transaction.transaction_id}"
            )
        seen_transactions.add(transaction.transaction_id)
        if not (since <= transaction.value_date <= until):
            continue
        if account_ids is not None and transaction.account_id not in account_ids:
            continue
        if entity_ids is not None and transaction.entity_id not in entity_ids:
            continue

        matching = [
            allocation
            for allocation in transaction.allocations
            if allocation.category_id in selected_categories
            and allocation.treatment in (AllocationTreatment.EXPENSE, AllocationTreatment.REFUND)
        ]
        if not matching:
            continue

        _record_reimbursement_transaction(
            transaction=transaction,
            allocations=matching,
            category_by_id=category_by_id,
            overall=overall,
            by_year=by_year,
            monthly_gross=monthly_gross,
            monthly_reimb=monthly_reimb,
            ledger_items=ledger_items,
        )

    years = tuple(
        ReimbursementYearSummary(year=year, totals=by_year[year].finish())
        for year in sorted(by_year, reverse=True)
    )
    monthly = _build_monthly_series(monthly_gross, monthly_reimb, until=until)
    ledger_items.sort(key=lambda item: (item.value_date, item.transaction_id), reverse=True)

    return ReimbursementsReport(
        since=since,
        until=until,
        category_ids=requested_ids,
        totals=overall.finish(),
        years=years,
        monthly=monthly,
        items=tuple(ledger_items[:ledger_limit]),
        total_items=len(ledger_items),
    )


def _expand_expense_categories(
    requested_ids: Sequence[str],
    ancestors: dict[str, tuple[str, ...]],
    category_by_id: dict[str, Category],
) -> frozenset[str]:
    expanded: set[str] = set()
    for category_id in requested_ids:
        if category_id not in ancestors:
            raise HouseholdReportingError(f"unknown category id: {category_id}")
        if category_by_id[category_id].kind != "expense":
            raise HouseholdReportingError(
                f"reimbursement tracking requires expense categories, got: {category_id}"
            )
        expanded.update(_descendants(ancestors, category_id))
    return frozenset(expanded)


def _record_reimbursement_transaction(
    *,
    transaction: BankTransaction,
    allocations: Sequence[BankAllocation],
    category_by_id: dict[str, Category],
    overall: _PeriodAccumulator,
    by_year: dict[int, _PeriodAccumulator],
    monthly_gross: dict[date, _MetricAccumulator],
    monthly_reimb: dict[date, _MetricAccumulator],
    ledger_items: list[ReimbursementLedgerItem],
) -> None:
    tx_year = transaction.value_date.year
    tx_month = transaction.value_date.replace(day=1)
    payer_label = _normalize_label(transaction.counterparty, transaction.description)
    payer_key = _payer_key(payer_label)

    for allocation in allocations:
        category_id = allocation.category_id
        if category_id is None:
            continue
        category_name = category_by_id[category_id].name
        if allocation.treatment is AllocationTreatment.EXPENSE:
            abs_eur = _absolute_or_none(allocation.amount_eur)
            abs_dkk = _absolute_or_none(allocation.amount_dkk)
            overall.add_expense(transaction.transaction_id, abs_eur, abs_dkk)
            by_year[tx_year].add_expense(transaction.transaction_id, abs_eur, abs_dkk)
            monthly_gross[tx_month].add(abs_eur, abs_dkk)
            ledger_items.append(
                ReimbursementLedgerItem(
                    transaction_id=transaction.transaction_id,
                    value_date=transaction.value_date,
                    kind="expense",
                    payer_or_provider=payer_label,
                    description=transaction.description,
                    counterparty=transaction.counterparty,
                    category_id=category_id,
                    category_name=category_name,
                    amount_native=abs(allocation.amount_native),
                    currency=transaction.currency,
                    amount_reporting=_single_pair(abs_eur, abs_dkk),
                )
            )
        elif allocation.treatment is AllocationTreatment.REFUND:
            overall.add_reimbursement(
                transaction.transaction_id,
                payer_key,
                payer_label,
                allocation.amount_eur,
                allocation.amount_dkk,
            )
            by_year[tx_year].add_reimbursement(
                transaction.transaction_id,
                payer_key,
                payer_label,
                allocation.amount_eur,
                allocation.amount_dkk,
            )
            monthly_reimb[tx_month].add(allocation.amount_eur, allocation.amount_dkk)
            ledger_items.append(
                ReimbursementLedgerItem(
                    transaction_id=transaction.transaction_id,
                    value_date=transaction.value_date,
                    kind="reimbursement",
                    payer_or_provider=payer_label,
                    description=transaction.description,
                    counterparty=transaction.counterparty,
                    category_id=category_id,
                    category_name=category_name,
                    amount_native=allocation.amount_native,
                    currency=transaction.currency,
                    amount_reporting=_single_pair(allocation.amount_eur, allocation.amount_dkk),
                )
            )


def _build_monthly_series(
    monthly_gross: dict[date, _MetricAccumulator],
    monthly_reimb: dict[date, _MetricAccumulator],
    *,
    until: date,
) -> tuple[ReimbursementMonthlyPoint, ...]:
    active_months = set(monthly_gross) | set(monthly_reimb)
    if not active_months:
        return ()
    first_month = min(active_months)
    last_month = max(*active_months, until.replace(day=1))
    cum_gross = _MetricAccumulator()
    cum_reimb = _MetricAccumulator()
    points: list[ReimbursementMonthlyPoint] = []
    cursor = first_month
    while cursor <= last_month:
        g_pair = monthly_gross[cursor].finish() if cursor in monthly_gross else _zero_pair()
        r_pair = monthly_reimb[cursor].finish() if cursor in monthly_reimb else _zero_pair()
        _merge_pair_into(cum_gross, g_pair)
        _merge_pair_into(cum_reimb, r_pair)
        cg = cum_gross.finish()
        cr = cum_reimb.finish()
        points.append(
            ReimbursementMonthlyPoint(
                month=cursor,
                gross_expenses=g_pair,
                reimbursements=r_pair,
                cumulative_gross_expenses=cg,
                cumulative_reimbursements=cr,
                cumulative_open_advance=_subtract_pairs(cg, cr),
            )
        )
        cursor = shift_months(cursor, 1)
    return tuple(points)


def _normalize_label(counterparty: str | None, description: str | None) -> str:
    for candidate in (counterparty, description):
        if candidate is not None:
            cleaned = " ".join(candidate.split())
            if cleaned:
                return cleaned
    return _UNKNOWN_LABEL


def _payer_key(label: str) -> str:
    """Canonical grouping key folding punctuation, hyphens, and legal-form variants."""
    text = unicodedata.normalize("NFKC", label).casefold()
    text = _LEGAL_SUFFIX_RE.sub("", text)
    text = _COMPOUND_FUGEN_S_RE.sub("versicherungsverein", text)
    compact = _NON_ALNUM_RE.sub("", text)
    return compact or label.casefold()


def _label_rank(label: str) -> tuple[int, int, str]:
    """Prefer mixed-case and non-hyphenated compound spellings deterministically."""
    return (int(label.isupper()), label.count("-"), label.casefold())


def _single_pair(eur: Decimal | None, dkk: Decimal | None) -> CurrencyPair:
    acc = _MetricAccumulator()
    acc.add(eur, dkk)
    return acc.finish()


def _zero_pair() -> CurrencyPair:
    zero = CurrencyAmount(
        amount=Decimal(0), known_subtotal=Decimal(0), complete=True, missing_count=0
    )
    return CurrencyPair(eur=zero, dkk=zero)


def _merge_pair_into(acc: _MetricAccumulator, pair: CurrencyPair) -> None:
    acc.eur.known_subtotal += pair.eur.known_subtotal
    acc.eur.missing_count += pair.eur.missing_count
    acc.dkk.known_subtotal += pair.dkk.known_subtotal
    acc.dkk.missing_count += pair.dkk.missing_count


def _ratio_pct_pair(numerator: CurrencyPair, denominator: CurrencyPair) -> CurrencyPercentPair:
    def one(num: CurrencyAmount, den: CurrencyAmount) -> Decimal | None:
        if (
            not num.complete
            or num.amount is None
            or not den.complete
            or den.amount is None
            or den.amount <= 0
        ):
            return None
        return ((num.amount / den.amount) * _HUNDRED).quantize(_TENTH, rounding=ROUND_HALF_UP)

    return CurrencyPercentPair(
        eur=one(numerator.eur, denominator.eur),
        dkk=one(numerator.dkk, denominator.dkk),
    )
