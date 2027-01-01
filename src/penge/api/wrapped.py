"""Pure computation of the annual Penge Wrapped summary (ADR-0080).

Takes already-fetched mart and household-report rows (with historical ECB
EUR/DKK conversions already applied by Postgres) and derives:

- Net-worth trajectory, sparkline, and peak date.
- Wealth engine: savings contributions vs. market gain, TWR, best account.
- Cashflow & savings rate across the 12 calendar months.
- Spending DNA: top categories, merchants, busiest weekday, currency mix.
- Dynamically earned achievements (wins) and candid watch-outs (risks).
- Public Danmarks Statistik (DST) household benchmarks with explicit table
  citations and reference years.

No SQL, no personal data, and no hardcoded FX rates live in this module.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from datetime import date
from decimal import Decimal

from penge.analytics import ReturnPoint, ReturnsError, twr_summary
from penge.analytics.household import (
    AllocationTreatment,
    BankTransaction,
    Category,
    aggregate_bank_transactions,
    category_rollups,
)
from penge.api.account_kinds import reporting_kind
from penge.api.wrapped_models import (
    WrappedAccountHighlight,
    WrappedAchievement,
    WrappedAnnualResponse,
    WrappedAssetClassSlice,
    WrappedBiggestDay,
    WrappedCashflow,
    WrappedCategoryRank,
    WrappedDkBenchmark,
    WrappedHeadline,
    WrappedMerchantRank,
    WrappedMoneyPair,
    WrappedMonthlySpend,
    WrappedSparklinePoint,
    WrappedSpendingDna,
    WrappedWatchout,
    WrappedWealthEngine,
)
from penge.web.mask import mask_account_name

ZERO = Decimal("0")
HUNDRED = Decimal("100")
TWO = Decimal("2")
_Q2 = Decimal("0.01")
_Q1 = Decimal("0.1")

# Published Danmarks Statistik (DST) public reference benchmarks.
# Individual 18+ wealth figures (FORMUE11, 2025) are scaled by 2 for a
# two-adult couple household benchmark; consumption shares and annual
# household spending come from Forbrugsundersoegelsen (FU02, 2024) and the
# national accounts household savings ratio (NAHO, 2024).
DK_COUPLE_MEDIAN_NET_WORTH_DKK = Decimal("1774000")  # 2 x 887,000 DKK (DST FORMUE11, 2025)
DK_COUPLE_MEAN_NET_WORTH_DKK = Decimal("4724000")  # 2 x 2,362,000 DKK (DST FORMUE11, 2025)
DK_SAVINGS_RATE_PCT = Decimal("13.0")  # Typical DK household savings rate (DST NAHO, 2024)
DK_ANNUAL_HOUSEHOLD_SPENDING_DKK = Decimal("377034")  # All DK households avg (DST FU02, 2024)
DK_GROCERIES_SHARE_PCT = Decimal("13.5")  # Food & non-alcoholic beverages share (DST FU02, 2024)
DK_HOUSING_SHARE_PCT = Decimal("31.0")  # Housing, water, electricity, heating (DST FU02, 2024)

_CASH_ACCOUNT_KINDS = frozenset({"checking", "savings", "opsparingskonto"})
_REAL_ESTATE_KINDS = frozenset({"real_estate"})
_PENSION_KINDS = frozenset({"ratepension", "livrente", "aldersopsparing", "pension"})
_MAX_SPARKLINE_POINTS = 52
_SUBSCRIPTION_COUNT_THRESHOLD = 100
_MIN_BEST_ACCOUNT_EUR = Decimal("500")


def _q2(value: Decimal) -> Decimal:
    return value.quantize(_Q2)


def _q1(value: Decimal) -> Decimal:
    return value.quantize(_Q1)


def _dec(value: object) -> Decimal:
    if isinstance(value, Decimal):
        return value
    if isinstance(value, int) and not isinstance(value, bool):
        return Decimal(value)
    return ZERO


def _opt_dec(value: object) -> Decimal | None:
    if isinstance(value, Decimal):
        return value
    if isinstance(value, int) and not isinstance(value, bool):
        return Decimal(value)
    return None


def _pair(eur: Decimal, dkk: Decimal) -> WrappedMoneyPair:
    return WrappedMoneyPair(eur=_q2(eur), dkk=_q2(dkk))


def _pct(numerator: Decimal, denominator: Decimal) -> Decimal | None:
    if denominator <= ZERO:
        return None
    return _q1((numerator / denominator) * HUNDRED)


def _asset_class_for_kind(kind: str) -> str:
    if kind in _CASH_ACCOUNT_KINDS:
        return "cash"
    if kind in _REAL_ESTATE_KINDS:
        return "real_estate"
    if kind in _PENSION_KINDS:
        return "pension"
    return "investments"


def _downsample_sparkline(
    points: Sequence[WrappedSparklinePoint],
) -> list[WrappedSparklinePoint]:
    if len(points) <= _MAX_SPARKLINE_POINTS:
        return list(points)
    step = (len(points) - 1) / (_MAX_SPARKLINE_POINTS - 1)
    indices = sorted({round(i * step) for i in range(_MAX_SPARKLINE_POINTS)})
    if indices[-1] != len(points) - 1:
        indices[-1] = len(points) - 1
    return [points[i] for i in indices]


def _build_headline(net_worth_rows: Sequence[Mapping[str, object]]) -> WrappedHeadline:
    points: list[WrappedSparklinePoint] = []
    for row in net_worth_rows:
        as_of = row.get("as_of")
        eur = _opt_dec(row.get("balance_eur"))
        dkk = _opt_dec(row.get("balance_dkk"))
        if not isinstance(as_of, date) or eur is None or dkk is None:
            continue
        points.append(WrappedSparklinePoint(as_of=as_of, eur=_q2(eur), dkk=_q2(dkk)))
    points.sort(key=lambda p: p.as_of)

    if not points:
        empty = _pair(ZERO, ZERO)
        return WrappedHeadline(
            start_net_worth=empty,
            end_net_worth=empty,
            net_worth_delta=empty,
            peak_net_worth=empty,
        )

    first = points[0]
    last = points[-1]
    peak = max(points, key=lambda p: p.eur)
    delta_eur = last.eur - first.eur
    delta_dkk = last.dkk - first.dkk
    delta_pct = _q1((delta_eur / first.eur) * HUNDRED) if first.eur > ZERO else None

    return WrappedHeadline(
        start_date=first.as_of,
        end_date=last.as_of,
        start_net_worth=_pair(first.eur, first.dkk),
        end_net_worth=_pair(last.eur, last.dkk),
        net_worth_delta=_pair(delta_eur, delta_dkk),
        net_worth_delta_pct=delta_pct,
        peak_date=peak.as_of,
        peak_net_worth=_pair(peak.eur, peak.dkk),
        sparkline=_downsample_sparkline(points),
    )


def _twr_pct_from_rows(rows: Sequence[Mapping[str, object]], suffix: str) -> Decimal | None:
    points: list[ReturnPoint] = []
    for row in rows:
        as_of = row.get("as_of")
        begin = _opt_dec(row.get(f"begin_mv_{suffix}"))
        end = _opt_dec(row.get(f"end_mv_{suffix}"))
        if not isinstance(as_of, date) or begin is None or end is None:
            continue
        flow = _dec(row.get(f"net_flow_{suffix}"))
        onboarding = _dec(row.get(f"onboarding_{suffix}"))
        if (
            row.get(f"return_factor_{suffix}") is None
            and begin + onboarding + flow > ZERO
            and end > ZERO
        ):
            return None
        points.append(
            ReturnPoint(
                as_of=as_of,
                begin_value=begin,
                end_value=end,
                net_flow=flow,
                onboarding=onboarding,
            )
        )
    if not points:
        return None
    try:
        summary = twr_summary(points)
    except ReturnsError:
        return None
    if summary.cumulative_return is None:
        return None
    return _q2(summary.cumulative_return * HUNDRED)


def _sum_household_flows_and_gains(
    rows: Sequence[Mapping[str, object]],
) -> tuple[Decimal, Decimal, Decimal, Decimal]:
    flow_eur = ZERO
    flow_dkk = ZERO
    gain_eur = ZERO
    gain_dkk = ZERO
    for row in rows:
        b_eur = _opt_dec(row.get("begin_mv_eur"))
        e_eur = _opt_dec(row.get("end_mv_eur"))
        if b_eur is not None and e_eur is not None:
            f_eur = _dec(row.get("net_flow_eur"))
            flow_eur += f_eur
            gain_eur += e_eur - b_eur - _dec(row.get("onboarding_eur")) - f_eur
        b_dkk = _opt_dec(row.get("begin_mv_dkk"))
        e_dkk = _opt_dec(row.get("end_mv_dkk"))
        if b_dkk is not None and e_dkk is not None:
            f_dkk = _dec(row.get("net_flow_dkk"))
            flow_dkk += f_dkk
            gain_dkk += e_dkk - b_dkk - _dec(row.get("onboarding_dkk")) - f_dkk
    return flow_eur, flow_dkk, gain_eur, gain_dkk


def _find_best_account(
    *,
    account_returns_rows: Sequence[Mapping[str, object]],
    account_meta: Mapping[str, Mapping[str, object]],
    latest_acct_balance: Mapping[str, tuple[Decimal, Decimal]],
) -> WrappedAccountHighlight | None:
    by_acct_rows: dict[str, list[Mapping[str, object]]] = defaultdict(list)
    for row in account_returns_rows:
        by_acct_rows[str(row.get("scope_key") or "")].append(row)

    best: WrappedAccountHighlight | None = None
    for aid, rows in by_acct_rows.items():
        acct_meta = account_meta.get(aid)
        if acct_meta is None:
            continue
        provider = str(acct_meta.get("provider") or "")
        kind = reporting_kind(str(acct_meta.get("kind") or ""))
        if _asset_class_for_kind(kind) in ("cash", "real_estate"):
            continue
        end_eur, end_dkk = latest_acct_balance.get(aid, (ZERO, ZERO))
        if end_eur < _MIN_BEST_ACCOUNT_EUR:
            continue
        acct_twr_eur = _twr_pct_from_rows(rows, "eur")
        if acct_twr_eur is None:
            continue
        candidate = WrappedAccountHighlight(
            account_id=aid,
            name=mask_account_name(str(acct_meta.get("name") or provider)),
            provider=provider,
            kind=kind,
            end_value=_pair(end_eur, end_dkk),
            twr_eur_pct=acct_twr_eur,
            twr_dkk_pct=_twr_pct_from_rows(rows, "dkk"),
        )
        if best is None or (best.twr_eur_pct is not None and acct_twr_eur > best.twr_eur_pct):
            best = candidate
    return best


def _find_top_account_concentration(
    *,
    latest_acct_balance: Mapping[str, tuple[Decimal, Decimal]],
    account_meta: Mapping[str, Mapping[str, object]],
    total_bal_eur: Decimal,
) -> tuple[str, Decimal, Decimal] | None:
    if total_bal_eur <= ZERO:
        return None
    top: tuple[str, Decimal, Decimal] | None = None
    for aid, (bal_eur, _bal_dkk) in latest_acct_balance.items():
        conc_meta = account_meta.get(aid)
        if conc_meta is None:
            continue
        kind = reporting_kind(str(conc_meta.get("kind") or ""))
        if _asset_class_for_kind(kind) == "real_estate":
            continue
        share = _pct(bal_eur, total_bal_eur) or ZERO
        if top is None or share > top[2]:
            top = (mask_account_name(str(conc_meta.get("name") or aid)), bal_eur, share)
    return top


def _build_wealth_engine(
    *,
    household_returns_rows: Sequence[Mapping[str, object]],
    account_returns_rows: Sequence[Mapping[str, object]],
    accounts: Sequence[Mapping[str, object]],
    year_end_balances: Sequence[Mapping[str, object]],
    avg_monthly_spending_eur: Decimal,
) -> tuple[
    WrappedWealthEngine,
    Decimal,
    Decimal,
    tuple[str, Decimal, Decimal] | None,
]:
    """Return wealth engine summary, cash EUR/DKK, and top non-real-estate account share."""
    flow_eur, flow_dkk, gain_eur, gain_dkk = _sum_household_flows_and_gains(household_returns_rows)
    market_months = (
        _q1(gain_eur / avg_monthly_spending_eur)
        if avg_monthly_spending_eur > ZERO and gain_eur > ZERO
        else None
    )

    account_meta: dict[str, Mapping[str, object]] = {
        str(a["id"]): a for a in accounts if a.get("id") is not None
    }
    by_class_eur: dict[str, Decimal] = defaultdict(lambda: ZERO)
    by_class_dkk: dict[str, Decimal] = defaultdict(lambda: ZERO)
    latest_acct_balance: dict[str, tuple[Decimal, Decimal]] = {}
    for row in year_end_balances:
        aid = str(row.get("account_id") or "")
        bal_eur = _dec(row.get("balance_eur"))
        bal_dkk = _dec(row.get("balance_dkk"))
        latest_acct_balance[aid] = (bal_eur, bal_dkk)
        meta = account_meta.get(aid, {})
        cls = _asset_class_for_kind(reporting_kind(str(meta.get("kind") or "")))
        by_class_eur[cls] += bal_eur
        by_class_dkk[cls] += bal_dkk

    total_bal_eur = sum(by_class_eur.values(), ZERO)
    asset_classes = [
        WrappedAssetClassSlice(
            asset_class=cls,
            balance=_pair(bal_eur, by_class_dkk[cls]),
            share_pct=_pct(bal_eur, total_bal_eur) or ZERO,
        )
        for cls, bal_eur in sorted(by_class_eur.items(), key=lambda kv: kv[1], reverse=True)
        if bal_eur != ZERO or by_class_dkk[cls] != ZERO
    ]

    best_account = _find_best_account(
        account_returns_rows=account_returns_rows,
        account_meta=account_meta,
        latest_acct_balance=latest_acct_balance,
    )
    top_acct_conc = _find_top_account_concentration(
        latest_acct_balance=latest_acct_balance,
        account_meta=account_meta,
        total_bal_eur=total_bal_eur,
    )

    engine = WrappedWealthEngine(
        net_contributions=_pair(flow_eur, flow_dkk),
        market_gain=_pair(gain_eur, gain_dkk),
        twr_eur_pct=_twr_pct_from_rows(household_returns_rows, "eur"),
        twr_dkk_pct=_twr_pct_from_rows(household_returns_rows, "dkk"),
        market_months_of_spending=market_months,
        best_account=best_account,
        asset_classes=asset_classes,
    )
    return engine, by_class_eur["cash"], by_class_dkk["cash"], top_acct_conc


def _expense_counterparty_label(tx: BankTransaction) -> str:
    if tx.payment_details:
        for link in tx.payment_details:
            if link.detail.merchant_name and link.detail.merchant_name.strip():
                return link.detail.merchant_name.strip()
    if tx.counterparty and tx.counterparty.strip():
        return tx.counterparty.strip()
    if tx.description and tx.description.strip():
        return tx.description.strip()[:48]
    return "Unknown"


def _collect_monthly_and_coverage(
    year_txns: Sequence[BankTransaction],
) -> tuple[list[WrappedMonthlySpend], Decimal]:
    monthly_spend_eur: dict[int, Decimal] = defaultdict(lambda: ZERO)
    monthly_spend_dkk: dict[int, Decimal] = defaultdict(lambda: ZERO)
    monthly_inc_eur: dict[int, Decimal] = defaultdict(lambda: ZERO)
    monthly_inc_dkk: dict[int, Decimal] = defaultdict(lambda: ZERO)
    classified_abs_eur = ZERO
    total_non_transfer_abs_eur = ZERO

    for tx in year_txns:
        if not any(a.treatment == AllocationTreatment.TRANSFER for a in tx.allocations):
            tx_abs_eur = sum(
                (abs(a.amount_eur) for a in tx.allocations if a.amount_eur is not None),
                ZERO,
            )
            total_non_transfer_abs_eur += tx_abs_eur
            if tx.allocations and not any(
                a.treatment == AllocationTreatment.UNCLASSIFIED for a in tx.allocations
            ):
                classified_abs_eur += tx_abs_eur

        m_num = tx.value_date.month
        for alloc in tx.allocations:
            a_eur = alloc.amount_eur if alloc.amount_eur is not None else ZERO
            a_dkk = alloc.amount_dkk if alloc.amount_dkk is not None else ZERO
            if alloc.treatment == AllocationTreatment.INCOME:
                monthly_inc_eur[m_num] += a_eur
                monthly_inc_dkk[m_num] += a_dkk
            elif alloc.treatment == AllocationTreatment.EXPENSE:
                monthly_spend_eur[m_num] += abs(a_eur)
                monthly_spend_dkk[m_num] += abs(a_dkk)
            elif alloc.treatment == AllocationTreatment.REFUND:
                monthly_spend_eur[m_num] -= abs(a_eur)
                monthly_spend_dkk[m_num] -= abs(a_dkk)

    monthly_list = [
        WrappedMonthlySpend(
            month=m_num,
            spending=_pair(monthly_spend_eur[m_num], monthly_spend_dkk[m_num]),
            income=_pair(monthly_inc_eur[m_num], monthly_inc_dkk[m_num]),
        )
        for m_num in range(1, 13)
    ]
    classified_pct = (
        _pct(classified_abs_eur, total_non_transfer_abs_eur)
        if total_non_transfer_abs_eur > ZERO
        else HUNDRED
    )
    return monthly_list, classified_pct if classified_pct is not None else HUNDRED


def _collect_spending_habits(
    year_txns: Sequence[BankTransaction],
) -> tuple[
    list[WrappedMerchantRank],
    WrappedMerchantRank | None,
    WrappedBiggestDay | None,
    int | None,
    int,
    Decimal | None,
    Decimal | None,
]:
    merchant_eur: dict[str, Decimal] = defaultdict(lambda: ZERO)
    merchant_dkk: dict[str, Decimal] = defaultdict(lambda: ZERO)
    merchant_cnt: dict[str, int] = defaultdict(int)
    day_eur: dict[date, Decimal] = defaultdict(lambda: ZERO)
    day_dkk: dict[date, Decimal] = defaultdict(lambda: ZERO)
    day_cnt: dict[date, int] = defaultdict(int)
    day_top_tx: dict[date, tuple[Decimal, str]] = {}
    weekday_cnt: dict[int, int] = defaultdict(int)
    eur_native_spend = ZERO
    dkk_native_spend_eur = ZERO

    for tx in year_txns:
        expense_eur = sum(
            (
                abs(a.amount_eur)
                for a in tx.allocations
                if a.treatment == AllocationTreatment.EXPENSE and a.amount_eur is not None
            ),
            ZERO,
        )
        expense_dkk = sum(
            (
                abs(a.amount_dkk)
                for a in tx.allocations
                if a.treatment == AllocationTreatment.EXPENSE and a.amount_dkk is not None
            ),
            ZERO,
        )
        if expense_eur <= ZERO:
            continue

        label = _expense_counterparty_label(tx)
        merchant_eur[label] += expense_eur
        merchant_dkk[label] += expense_dkk
        merchant_cnt[label] += 1
        day_eur[tx.value_date] += expense_eur
        day_dkk[tx.value_date] += expense_dkk
        day_cnt[tx.value_date] += 1
        prev_top = day_top_tx.get(tx.value_date)
        if prev_top is None or expense_eur > prev_top[0]:
            day_top_tx[tx.value_date] = (expense_eur, label)
        weekday_cnt[tx.value_date.weekday()] += 1
        if tx.currency.upper() == "EUR":
            eur_native_spend += expense_eur
        elif tx.currency.upper() == "DKK":
            dkk_native_spend_eur += expense_eur

    merchants = [
        WrappedMerchantRank(
            label=lbl,
            amount=_pair(merchant_eur[lbl], merchant_dkk[lbl]),
            tx_count=merchant_cnt[lbl],
        )
        for lbl in merchant_eur
    ]
    biggest_day: WrappedBiggestDay | None = None
    if day_eur:
        peak_day = max(day_eur, key=lambda d: day_eur[d])
        biggest_day = WrappedBiggestDay(
            day=peak_day,
            amount=_pair(day_eur[peak_day], day_dkk[peak_day]),
            tx_count=day_cnt[peak_day],
            top_label=day_top_tx[peak_day][1] if peak_day in day_top_tx else None,
        )
    busiest_wd = max(weekday_cnt, key=lambda w: weekday_cnt[w]) if weekday_cnt else None
    eur_share = _pct(eur_native_spend, eur_native_spend + dkk_native_spend_eur)
    return (
        sorted(merchants, key=lambda x: x.amount.eur, reverse=True)[:5],
        max(merchants, key=lambda x: x.tx_count) if merchants else None,
        biggest_day,
        busiest_wd,
        weekday_cnt[busiest_wd] if busiest_wd is not None else 0,
        eur_share,
        _q1(HUNDRED - eur_share) if eur_share is not None else None,
    )


def _rank_categories_and_pkv(
    *,
    year_txns: Sequence[BankTransaction],
    categories: Sequence[Category],
    since: date,
    until: date,
    spend_eur: Decimal,
) -> tuple[
    list[WrappedCategoryRank],
    dict[str, tuple[Decimal, Decimal, int]],
    tuple[Decimal, Decimal],
]:
    rollups = category_rollups(year_txns, categories=categories, since=since, until=until)
    root_by_name: dict[str, tuple[Decimal, Decimal, int]] = {}
    ranked: list[WrappedCategoryRank] = []
    pkv_net_eur = ZERO
    pkv_net_dkk = ZERO
    for cat in categories:
        rollup = rollups.get(cat.category_id)
        if rollup is None:
            continue
        amt_eur = rollup.totals.net_expenses.eur.known_subtotal
        amt_dkk = rollup.totals.net_expenses.dkk.known_subtotal
        if "pkv" in cat.name.casefold() or "beihilfe" in cat.name.casefold():
            pkv_net_eur += amt_eur
            pkv_net_dkk += amt_dkk
        if cat.kind != "expense" or cat.parent_id is not None:
            continue
        root_by_name[cat.name.casefold()] = (amt_eur, amt_dkk, rollup.transaction_count)
        if amt_eur > ZERO:
            ranked.append(
                WrappedCategoryRank(
                    category_id=cat.category_id,
                    name=cat.name,
                    parent_name=None,
                    amount=_pair(amt_eur, amt_dkk),
                    share_pct=_pct(amt_eur, spend_eur) or ZERO,
                    tx_count=rollup.transaction_count,
                )
            )
    ranked.sort(key=lambda c: c.amount.eur, reverse=True)
    return ranked, root_by_name, (pkv_net_eur, pkv_net_dkk)


def _build_cashflow_and_dna(
    *,
    year: int,
    transactions: Sequence[BankTransaction],
    categories: Sequence[Category],
) -> tuple[
    WrappedCashflow,
    WrappedSpendingDna,
    Decimal,
    dict[str, tuple[Decimal, Decimal, int]],
    tuple[Decimal, Decimal],
]:
    """Compute cashflow, spending DNA, classified %, root category map, and PKV net gap."""
    since = date(year, 1, 1)
    until = date(year, 12, 31)
    year_txns = [tx for tx in transactions if since <= tx.value_date <= until]
    report = aggregate_bank_transactions(
        year_txns,
        categories=categories,
        since=since,
        until=until,
    )

    income_eur = report.totals.income.eur.known_subtotal
    income_dkk = report.totals.income.dkk.known_subtotal
    spend_eur = report.totals.net_expenses.eur.known_subtotal
    spend_dkk = report.totals.net_expenses.dkk.known_subtotal
    surplus_eur = report.totals.surplus.eur.known_subtotal
    surplus_dkk = report.totals.surplus.dkk.known_subtotal

    monthly_list, classified_pct = _collect_monthly_and_coverage(year_txns)
    (
        top_merchants,
        most_visited,
        biggest_day,
        busiest_wd,
        busiest_wd_cnt,
        eur_share,
        dkk_share,
    ) = _collect_spending_habits(year_txns)

    active_months = [m for m in monthly_list if m.spending.eur > ZERO]
    denom_months = Decimal(len(active_months)) if active_months else Decimal(12)
    cashflow = WrappedCashflow(
        total_income=_pair(income_eur, income_dkk),
        net_spending=_pair(spend_eur, spend_dkk),
        surplus=_pair(surplus_eur, surplus_dkk),
        savings_rate_pct=_q1((surplus_eur / income_eur) * HUNDRED) if income_eur > ZERO else None,
        avg_monthly_spending=_pair(spend_eur / denom_months, spend_dkk / denom_months),
        peak_spending_month=max(active_months, key=lambda m: m.spending.eur)
        if active_months
        else None,
        leanest_spending_month=min(active_months, key=lambda m: m.spending.eur)
        if active_months
        else None,
        monthly=monthly_list,
    )

    ranked_categories, root_by_name, pkv_net = _rank_categories_and_pkv(
        year_txns=year_txns,
        categories=categories,
        since=since,
        until=until,
        spend_eur=spend_eur,
    )
    dna = WrappedSpendingDna(
        top_categories=ranked_categories[:6],
        most_frequent_category=max(ranked_categories, key=lambda c: c.tx_count)
        if ranked_categories
        else None,
        top_merchants_by_spend=top_merchants,
        most_visited_merchant=most_visited,
        biggest_spending_day=biggest_day,
        busiest_weekday=busiest_wd,
        busiest_weekday_tx_count=busiest_wd_cnt,
        eur_spending_share_pct=eur_share,
        dkk_spending_share_pct=dkk_share,
    )
    return cashflow, dna, classified_pct, root_by_name, pkv_net


def _build_achievements(
    *,
    headline: WrappedHeadline,
    wealth_engine: WrappedWealthEngine,
    cashflow: WrappedCashflow,
    classified_volume_pct: Decimal,
    housing_share_pct: Decimal | None,
) -> list[WrappedAchievement]:
    wins: list[WrappedAchievement] = []

    if cashflow.savings_rate_pct is not None and cashflow.savings_rate_pct >= Decimal("25"):
        wins.append(
            WrappedAchievement(
                code="savings_superstar",
                value=cashflow.savings_rate_pct,
                unit="pct",
            )
        )

    if (
        wealth_engine.market_gain.eur > ZERO
        and wealth_engine.market_gain.eur > wealth_engine.net_contributions.eur
    ):
        wins.append(
            WrappedAchievement(
                code="market_outearned_contributions",
                value=wealth_engine.market_gain.eur,
                unit="eur",
                secondary_value=wealth_engine.market_months_of_spending,
            )
        )

    start_step = int(headline.start_net_worth.eur // Decimal("100000"))
    end_step = int(headline.end_net_worth.eur // Decimal("100000"))
    if end_step > start_step and end_step >= 1:
        wins.append(
            WrappedAchievement(
                code="net_worth_milestone",
                value=Decimal(end_step * 100_000),
                unit="eur",
                secondary_value=headline.net_worth_delta.eur,
            )
        )

    if wealth_engine.twr_eur_pct is not None and wealth_engine.twr_eur_pct >= Decimal("10"):
        wins.append(
            WrappedAchievement(
                code="double_digit_twr",
                value=wealth_engine.twr_eur_pct,
                unit="pct",
            )
        )

    if housing_share_pct is not None and housing_share_pct <= Decimal("15"):
        wins.append(
            WrappedAchievement(
                code="low_housing_burden",
                value=housing_share_pct,
                unit="pct",
            )
        )

    if classified_volume_pct >= Decimal("95"):
        wins.append(
            WrappedAchievement(
                code="high_classification_hygiene",
                value=classified_volume_pct,
                unit="pct",
            )
        )

    return wins


def _build_dk_benchmarks(
    *,
    headline: WrappedHeadline,
    cashflow: WrappedCashflow,
    groceries_share_pct: Decimal | None,
    housing_share_pct: Decimal | None,
) -> list[WrappedDkBenchmark]:
    benchmarks: list[WrappedDkBenchmark] = []

    if headline.end_net_worth.dkk > ZERO:
        benchmarks.append(
            WrappedDkBenchmark(
                id="dk_net_worth_vs_median",
                household_value=headline.end_net_worth.dkk,
                benchmark_value=DK_COUPLE_MEDIAN_NET_WORTH_DKK,
                unit="dkk",
                ratio=_q2(headline.end_net_worth.dkk / DK_COUPLE_MEDIAN_NET_WORTH_DKK),
                delta=_q2(headline.end_net_worth.dkk - DK_COUPLE_MEDIAN_NET_WORTH_DKK),
                direction="higher_is_better",
                source_table="Danmarks Statistik FORMUE11 (2x adult median)",
                reference_year=2025,
            )
        )
        benchmarks.append(
            WrappedDkBenchmark(
                id="dk_net_worth_vs_mean",
                household_value=headline.end_net_worth.dkk,
                benchmark_value=DK_COUPLE_MEAN_NET_WORTH_DKK,
                unit="dkk",
                ratio=_q2(headline.end_net_worth.dkk / DK_COUPLE_MEAN_NET_WORTH_DKK),
                delta=_q2(headline.end_net_worth.dkk - DK_COUPLE_MEAN_NET_WORTH_DKK),
                direction="higher_is_better",
                source_table="Danmarks Statistik FORMUE11 (2x adult mean)",
                reference_year=2025,
            )
        )

    if cashflow.savings_rate_pct is not None:
        benchmarks.append(
            WrappedDkBenchmark(
                id="dk_savings_rate",
                household_value=cashflow.savings_rate_pct,
                benchmark_value=DK_SAVINGS_RATE_PCT,
                unit="pct",
                ratio=_q2(cashflow.savings_rate_pct / DK_SAVINGS_RATE_PCT),
                delta=_q1(cashflow.savings_rate_pct - DK_SAVINGS_RATE_PCT),
                direction="higher_is_better",
                source_table="Danmarks Statistik NAHO",
                reference_year=2024,
            )
        )

    if cashflow.net_spending.dkk > ZERO:
        benchmarks.append(
            WrappedDkBenchmark(
                id="dk_annual_spending",
                household_value=cashflow.net_spending.dkk,
                benchmark_value=DK_ANNUAL_HOUSEHOLD_SPENDING_DKK,
                unit="dkk",
                ratio=_q2(cashflow.net_spending.dkk / DK_ANNUAL_HOUSEHOLD_SPENDING_DKK),
                delta=_q2(cashflow.net_spending.dkk - DK_ANNUAL_HOUSEHOLD_SPENDING_DKK),
                direction="informational",
                source_table="Danmarks Statistik FU02",
                reference_year=2024,
            )
        )

    if groceries_share_pct is not None:
        benchmarks.append(
            WrappedDkBenchmark(
                id="dk_groceries_share",
                household_value=groceries_share_pct,
                benchmark_value=DK_GROCERIES_SHARE_PCT,
                unit="pct",
                ratio=_q2(groceries_share_pct / DK_GROCERIES_SHARE_PCT),
                delta=_q1(groceries_share_pct - DK_GROCERIES_SHARE_PCT),
                direction="lower_is_better",
                source_table="Danmarks Statistik FU02",
                reference_year=2024,
            )
        )

    if housing_share_pct is not None:
        benchmarks.append(
            WrappedDkBenchmark(
                id="dk_housing_share",
                household_value=housing_share_pct,
                benchmark_value=DK_HOUSING_SHARE_PCT,
                unit="pct",
                ratio=_q2(housing_share_pct / DK_HOUSING_SHARE_PCT),
                delta=_q1(housing_share_pct - DK_HOUSING_SHARE_PCT),
                direction="lower_is_better",
                source_table="Danmarks Statistik FU02",
                reference_year=2024,
            )
        )

    return benchmarks


def _build_watchouts(
    *,
    headline: WrappedHeadline,
    cashflow: WrappedCashflow,
    cash_eur: Decimal,
    cash_dkk: Decimal,
    root_by_name: Mapping[str, tuple[Decimal, Decimal, int]],
    pkv_net: tuple[Decimal, Decimal],
    fee_rows: Sequence[Mapping[str, object]],
    classified_volume_pct: Decimal,
    top_acct_conc: tuple[str, Decimal, Decimal] | None,
) -> list[WrappedWatchout]:
    watchouts: list[WrappedWatchout] = []
    spend_eur = cashflow.net_spending.eur
    avg_month_eur = cashflow.avg_monthly_spending.eur
    end_nw_eur = headline.end_net_worth.eur

    # 1. Cash drag
    cash_share = _pct(cash_eur, end_nw_eur)
    cash_months = _q1(cash_eur / avg_month_eur) if avg_month_eur > ZERO else None
    if (cash_months is not None and cash_months >= Decimal("8")) or (
        cash_share is not None and cash_share >= Decimal("12")
    ):
        watchouts.append(
            WrappedWatchout(
                code="cash_drag",
                severity="high" if (cash_months or ZERO) >= Decimal("10") else "medium",
                amount=_pair(cash_eur, cash_dkk),
                share_pct=cash_share,
                months=cash_months,
            )
        )

    # 2. Food & dining combined spike
    groc_eur, groc_dkk, groc_cnt = root_by_name.get("groceries", (ZERO, ZERO, 0))
    din_eur, din_dkk, din_cnt = root_by_name.get("dining", (ZERO, ZERO, 0))
    food_eur = groc_eur + din_eur
    food_dkk = groc_dkk + din_dkk
    food_share = _pct(food_eur, spend_eur)
    if food_share is not None and food_share >= Decimal("22"):
        watchouts.append(
            WrappedWatchout(
                code="food_dining_spike",
                severity="high" if food_share >= Decimal("26") else "medium",
                amount=_pair(food_eur, food_dkk),
                share_pct=food_share,
                count=groc_cnt + din_cnt,
            )
        )

    # 3. PKV / Beihilfe net reimbursement gap
    if pkv_net[0] >= Decimal("3000"):
        watchouts.append(
            WrappedWatchout(
                code="pkv_reimbursement_gap",
                severity="high" if pkv_net[0] >= Decimal("6000") else "medium",
                amount=_pair(pkv_net[0], pkv_net[1]),
            )
        )

    # 4. Subscription creep
    sub_eur, sub_dkk, sub_cnt = root_by_name.get("subscriptions", (ZERO, ZERO, 0))
    if sub_eur >= Decimal("3000") or sub_cnt >= _SUBSCRIPTION_COUNT_THRESHOLD:
        watchouts.append(
            WrappedWatchout(
                code="subscription_creep",
                severity="medium",
                amount=_pair(sub_eur, sub_dkk),
                share_pct=_pct(sub_eur, spend_eur),
                count=sub_cnt,
            )
        )

    # 5. Shopping concentration
    shop_eur, shop_dkk, shop_cnt = root_by_name.get("shopping", (ZERO, ZERO, 0))
    shop_share = _pct(shop_eur, spend_eur)
    if shop_share is not None and shop_share >= Decimal("15"):
        watchouts.append(
            WrappedWatchout(
                code="shopping_concentration",
                severity="medium",
                amount=_pair(shop_eur, shop_dkk),
                share_pct=shop_share,
                count=shop_cnt,
            )
        )

    # 6. Investment + banking fees
    inv_fee_eur = sum((abs(_dec(r.get("fees_eur"))) for r in fee_rows), ZERO)
    inv_fee_dkk = sum((abs(_dec(r.get("fees_dkk"))) for r in fee_rows), ZERO)
    if inv_fee_eur >= Decimal("500"):
        watchouts.append(
            WrappedWatchout(
                code="fee_and_tax_drag",
                severity="info",
                amount=_pair(inv_fee_eur, inv_fee_dkk),
            )
        )

    # 7. Unclassified residual
    unclassified_pct = _q1(HUNDRED - classified_volume_pct)
    if unclassified_pct >= Decimal("3"):
        watchouts.append(
            WrappedWatchout(
                code="unclassified_residual",
                severity="medium" if unclassified_pct >= Decimal("10") else "info",
                share_pct=unclassified_pct,
            )
        )

    # 8. Single non-real-estate account concentration
    if top_acct_conc is not None and top_acct_conc[2] >= Decimal("35"):
        watchouts.append(
            WrappedWatchout(
                code="single_account_concentration",
                severity="info",
                share_pct=top_acct_conc[2],
                label=top_acct_conc[0],
            )
        )

    return watchouts


def resolve_default_wrapped_year(available_years: Sequence[int], *, today: date) -> int:
    """Pick the most recent completed year with data, or the latest available year."""
    if not available_years:
        return today.year - 1
    completed = [y for y in available_years if y < today.year]
    if completed:
        return max(completed)
    return max(available_years)


def build_wrapped_response(
    *,
    year: int,
    available_years: Sequence[int],
    net_worth_rows: Sequence[Mapping[str, object]],
    household_returns_rows: Sequence[Mapping[str, object]],
    account_returns_rows: Sequence[Mapping[str, object]],
    accounts: Sequence[Mapping[str, object]],
    year_end_balances: Sequence[Mapping[str, object]],
    transactions: Sequence[BankTransaction],
    categories: Sequence[Category],
    fee_rows: Iterable[Mapping[str, object]],
) -> WrappedAnnualResponse:
    """Assemble the complete, deterministic annual Wrapped response."""
    headline = _build_headline(net_worth_rows)
    cashflow, dna, classified_pct, root_by_name, pkv_net = _build_cashflow_and_dna(
        year=year,
        transactions=transactions,
        categories=categories,
    )
    wealth_engine, cash_eur, cash_dkk, top_acct_conc = _build_wealth_engine(
        household_returns_rows=household_returns_rows,
        account_returns_rows=account_returns_rows,
        accounts=accounts,
        year_end_balances=year_end_balances,
        avg_monthly_spending_eur=cashflow.avg_monthly_spending.eur,
    )

    spend_eur = cashflow.net_spending.eur
    groc_eur = root_by_name.get("groceries", (ZERO, ZERO, 0))[0]
    housing_eur = root_by_name.get("housing", (ZERO, ZERO, 0))[0]
    groceries_share = _pct(groc_eur, spend_eur)
    housing_share = _pct(housing_eur, spend_eur)

    achievements = _build_achievements(
        headline=headline,
        wealth_engine=wealth_engine,
        cashflow=cashflow,
        classified_volume_pct=classified_pct,
        housing_share_pct=housing_share,
    )
    dk_benchmarks = _build_dk_benchmarks(
        headline=headline,
        cashflow=cashflow,
        groceries_share_pct=groceries_share,
        housing_share_pct=housing_share,
    )
    watchouts = _build_watchouts(
        headline=headline,
        cashflow=cashflow,
        cash_eur=cash_eur,
        cash_dkk=cash_dkk,
        root_by_name=root_by_name,
        pkv_net=pkv_net,
        fee_rows=list(fee_rows),
        classified_volume_pct=classified_pct,
        top_acct_conc=top_acct_conc,
    )

    since = date(year, 1, 1)
    until = date(year, 12, 31)
    year_tx_count = sum(1 for tx in transactions if since <= tx.value_date <= until)

    return WrappedAnnualResponse(
        year=year,
        available_years=sorted(set(available_years), reverse=True),
        as_of=headline.end_date,
        coverage_days=len(net_worth_rows),
        transaction_count=year_tx_count,
        classified_volume_pct=classified_pct,
        headline=headline,
        wealth_engine=wealth_engine,
        cashflow=cashflow,
        spending_dna=dna,
        achievements=achievements,
        dk_benchmarks=dk_benchmarks,
        watchouts=watchouts,
    )
