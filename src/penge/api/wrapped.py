"""Pure computation of the annual Penge Wrapped summary (ADR-0080).

Takes already-fetched mart and household-report rows (with historical ECB
EUR/DKK conversions already applied by Postgres) and derives:

- Net-worth trajectory, Dec 31 opening anchor, sparkline, and peak date.
- Wealth engine: savings contributions vs. market gain, TWR, best account.
- Cashflow & savings rate across all 12 calendar months.
- Spending DNA: top categories, reconciled merchants, net daily peak, currency mix.
- Dynamically earned achievements (wins) and candid watch-outs (risks).
- Public Danmarks Statistik (DST) household benchmarks with explicit table
  citations and reference years.

Incomplete currency conversions or unknown external flows are propagated as
``None`` rather than rendered as partial totals or synthetic gains.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from datetime import date
from decimal import Decimal

from penge.analytics import ReturnPoint, chain_linked_twr
from penge.analytics.household import (
    AllocationTreatment,
    BankTransaction,
    Category,
    ReconciliationStatus,
    aggregate_bank_transactions,
    category_rollups,
    reconciliation_status,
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
from penge.household.defaults import PKV_SUBCATEGORY_ID
from penge.web.mask import mask_account_name

ZERO = Decimal("0")
HUNDRED = Decimal("100")
MONTHS_PER_YEAR = Decimal("12")
_Q2 = Decimal("0.01")
_Q1 = Decimal("0.1")

# Published Danmarks Statistik (DST) public reference benchmarks.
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
_MIN_ATTRIBUTED_DAY_RATIO = Decimal("0.90")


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


def _pair(eur: Decimal | None, dkk: Decimal | None) -> WrappedMoneyPair:
    return WrappedMoneyPair(
        eur=_q2(eur) if eur is not None else None,
        dkk=_q2(dkk) if dkk is not None else None,
    )


def _pct(numerator: Decimal | None, denominator: Decimal | None) -> Decimal | None:
    if numerator is None or denominator is None or denominator <= ZERO:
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


def _delta_pair(
    start: WrappedMoneyPair,
    end: WrappedMoneyPair,
) -> tuple[WrappedMoneyPair, Decimal | None, Decimal | None]:
    delta_eur = end.eur - start.eur if end.eur is not None and start.eur is not None else None
    delta_dkk = end.dkk - start.dkk if end.dkk is not None and start.dkk is not None else None
    eur_pct = (
        _q1((delta_eur / start.eur) * HUNDRED)
        if delta_eur is not None and start.eur is not None and start.eur > ZERO
        else None
    )
    dkk_pct = (
        _q1((delta_dkk / start.dkk) * HUNDRED)
        if delta_dkk is not None and start.dkk is not None and start.dkk > ZERO
        else None
    )
    return _pair(delta_eur, delta_dkk), eur_pct, dkk_pct


def _build_headline(
    net_worth_rows: Sequence[Mapping[str, object]],
    *,
    year: int,
) -> tuple[WrappedHeadline, int]:
    """Build headline net worth using prior Dec 31 as opening anchor when available."""
    prior_close_date = date(year - 1, 12, 31)
    opening_anchor: WrappedSparklinePoint | None = None
    in_year_points: list[WrappedSparklinePoint] = []

    for row in net_worth_rows:
        as_of = row.get("as_of")
        if not isinstance(as_of, date):
            continue
        eur = _opt_dec(row.get("balance_eur"))
        dkk = _opt_dec(row.get("balance_dkk"))
        pt = WrappedSparklinePoint(
            as_of=as_of,
            eur=_q2(eur) if eur is not None else None,
            dkk=_q2(dkk) if dkk is not None else None,
        )
        if as_of == prior_close_date:
            opening_anchor = pt
        elif as_of.year == year:
            in_year_points.append(pt)

    in_year_points.sort(key=lambda p: p.as_of)
    if not in_year_points:
        empty = _pair(None, None)
        return (
            WrappedHeadline(
                start_net_worth=empty,
                end_net_worth=empty,
                net_worth_delta=empty,
                peak_net_worth=empty,
            ),
            0,
        )

    first = opening_anchor if opening_anchor is not None else in_year_points[0]
    last = in_year_points[-1]
    eur_peaks = [p for p in in_year_points if p.eur is not None]
    dkk_peaks = [p for p in in_year_points if p.dkk is not None]
    peak_pt = (
        max(eur_peaks, key=lambda p: p.eur if p.eur is not None else ZERO)
        if eur_peaks
        else (
            max(dkk_peaks, key=lambda p: p.dkk if p.dkk is not None else ZERO)
            if dkk_peaks
            else None
        )
    )

    start_nw = _pair(first.eur, first.dkk)
    end_nw = _pair(last.eur, last.dkk)
    delta_nw, eur_pct, dkk_pct = _delta_pair(start_nw, end_nw)

    return (
        WrappedHeadline(
            start_date=first.as_of,
            end_date=last.as_of,
            start_net_worth=start_nw,
            end_net_worth=end_nw,
            net_worth_delta=delta_nw,
            net_worth_delta_eur_pct=eur_pct,
            net_worth_delta_dkk_pct=dkk_pct,
            peak_date=peak_pt.as_of if peak_pt is not None else None,
            peak_net_worth=_pair(peak_pt.eur, peak_pt.dkk)
            if peak_pt is not None
            else _pair(None, None),
            sparkline=_downsample_sparkline(in_year_points),
        ),
        len(in_year_points),
    )


def _is_unknown_flow_row(
    row: Mapping[str, object],
    suffix: str,
    *,
    begin: Decimal,
    end: Decimal,
    onboarding: Decimal,
    flow: Decimal,
) -> bool:
    return bool(row.get("is_pfa_handover")) or (
        row.get(f"return_factor_{suffix}") is None
        and begin + onboarding + flow > ZERO
        and end > ZERO
    )


def _twr_pct_from_rows(
    rows: Sequence[Mapping[str, object]],
    suffix: str,
    *,
    min_attributed_ratio: Decimal = Decimal("1"),
) -> Decimal | None:
    """Chain-link daily returns over verified days; fail closed on gaps or low attribution."""
    if not rows:
        return None
    factors: list[Decimal] = []
    attributed_days = 0
    prev_as_of: date | None = None
    prev_end: Decimal | None = None
    for row in rows:
        as_of = row.get("as_of")
        begin = _opt_dec(row.get(f"begin_mv_{suffix}"))
        end = _opt_dec(row.get(f"end_mv_{suffix}"))
        if not isinstance(as_of, date) or begin is None or end is None:
            return None
        if prev_as_of is not None and (as_of <= prev_as_of or begin != prev_end):
            return None
        prev_as_of = as_of
        prev_end = end
        flow = _dec(row.get(f"net_flow_{suffix}"))
        onboarding = _dec(row.get(f"onboarding_{suffix}"))
        point = ReturnPoint(
            as_of=as_of,
            begin_value=begin,
            end_value=end,
            net_flow=flow,
            onboarding=onboarding,
        )
        if point.denominator <= ZERO and point.end_value > ZERO:
            return None
        if _is_unknown_flow_row(
            row, suffix, begin=begin, end=end, onboarding=onboarding, flow=flow
        ):
            continue
        attributed_days += 1
        if point.factor is not None:
            factors.append(point.factor)
    if attributed_days == 0 or Decimal(attributed_days) / Decimal(len(rows)) < min_attributed_ratio:
        return None
    return _q2((chain_linked_twr(factors) - Decimal("1")) * HUNDRED)


_INVESTED_ASSET_CLASSES = frozenset({"security", "pension", "fund"})


def _aggregate_invested_day(
    *,
    day: date,
    day_rows: Sequence[Mapping[str, object]],
    suffix: str,
    by_class_prev: dict[str, tuple[date, Decimal]],
) -> tuple[ReturnPoint, bool] | None:
    """Combine one calendar day's invested asset-class rows into a composite ReturnPoint."""
    day_begin = ZERO
    day_end = ZERO
    day_flow = ZERO
    day_onboarding = ZERO
    day_unattributed = False
    for row in day_rows:
        cls = str(row.get("scope_key") or "")
        begin = _opt_dec(row.get(f"begin_mv_{suffix}"))
        end = _opt_dec(row.get(f"end_mv_{suffix}"))
        if begin is None or end is None:
            return None
        prev = by_class_prev.get(cls)
        if prev is not None and (day <= prev[0] or begin != prev[1]):
            return None
        by_class_prev[cls] = (day, end)
        flow = _dec(row.get(f"net_flow_{suffix}"))
        onboarding = _dec(row.get(f"onboarding_{suffix}"))
        # On a PFA source handover, capital reclassified into a newly appearing
        # asset class (e.g. pension -> fund) starts at begin=0 with zero flow
        # and positive end value; let _is_unknown_flow_row skip the day instead
        # of failing closed, while still rejecting corrupted flow/gap rows.
        is_handover_entry = (
            bool(row.get("is_pfa_handover"))
            and begin == ZERO
            and onboarding == ZERO
            and flow == ZERO
        )
        if not is_handover_entry and begin + onboarding + flow <= ZERO and end > ZERO:
            return None
        if _is_unknown_flow_row(
            row, suffix, begin=begin, end=end, onboarding=onboarding, flow=flow
        ):
            day_unattributed = True
        day_begin += begin
        day_end += end
        day_flow += flow
        day_onboarding += onboarding

    point = ReturnPoint(
        as_of=day,
        begin_value=day_begin,
        end_value=day_end,
        net_flow=day_flow,
        onboarding=day_onboarding,
    )
    if point.denominator <= ZERO and point.end_value > ZERO:
        return None
    return point, day_unattributed


def _invested_twr_pct_from_asset_classes(
    rows: Sequence[Mapping[str, object]],
    suffix: str,
    *,
    min_attributed_ratio: Decimal = Decimal("1"),
) -> Decimal | None:
    """Compute composite TWR across invested asset classes (securities, pension, funds).

    Excludes ``cash`` and ``real_estate`` so users can inspect pure investment
    performance alongside overall household net-worth TWR. Mirrors the same
    fail-closed valuation and verified-day attribution guards as
    ``_twr_pct_from_rows``.
    """
    by_day: dict[date, list[Mapping[str, object]]] = defaultdict(list)
    for row in rows:
        if str(row.get("scope_key") or "") not in _INVESTED_ASSET_CLASSES:
            continue
        as_of = row.get("as_of")
        if not isinstance(as_of, date):
            return None
        by_day[as_of].append(row)

    if not by_day:
        return None

    ordered_days = sorted(by_day.keys())
    by_class_prev: dict[str, tuple[date, Decimal]] = {}
    factors: list[Decimal] = []
    attributed_days = 0
    for day in ordered_days:
        aggregated = _aggregate_invested_day(
            day=day,
            day_rows=by_day[day],
            suffix=suffix,
            by_class_prev=by_class_prev,
        )
        if aggregated is None:
            return None
        point, day_unattributed = aggregated
        if day_unattributed:
            continue
        attributed_days += 1
        if point.factor is not None:
            factors.append(point.factor)

    if (
        attributed_days == 0
        or Decimal(attributed_days) / Decimal(len(ordered_days)) < min_attributed_ratio
    ):
        return None
    return _q2((chain_linked_twr(factors) - Decimal("1")) * HUNDRED)


def _sum_currency_flows_and_gains(
    rows: Sequence[Mapping[str, object]],
    suffix: str,
) -> tuple[Decimal | None, Decimal | None]:
    """Decompose value change into external flows vs market gain for one currency.

    Every row must have complete start/end valuations (missing valuations fail
    closed). Days flagged ``is_pfa_handover`` or positive-capital days with
    ``return_factor = None`` (unknown external flows, e.g. PFA product-total
    windows) are never attributed to market gain so pension contributions or
    source handovers cannot inflate investment growth. If fewer than 90% of
    rows have verified attribution, return ``(None, None)``.
    """
    if not rows:
        return None, None
    flow_total = ZERO
    gain_total = ZERO
    attributed_days = 0
    for row in rows:
        begin = _opt_dec(row.get(f"begin_mv_{suffix}"))
        end = _opt_dec(row.get(f"end_mv_{suffix}"))
        if begin is None or end is None:
            return None, None
        flow = _dec(row.get(f"net_flow_{suffix}"))
        onboarding = _dec(row.get(f"onboarding_{suffix}"))
        if _is_unknown_flow_row(
            row, suffix, begin=begin, end=end, onboarding=onboarding, flow=flow
        ):
            continue
        attributed_days += 1
        flow_total += flow
        gain_total += end - begin - onboarding - flow
    if (
        attributed_days == 0
        or Decimal(attributed_days) / Decimal(len(rows)) < _MIN_ATTRIBUTED_DAY_RATIO
    ):
        return None, None
    return flow_total, gain_total


def _find_best_account(
    *,
    account_returns_rows: Sequence[Mapping[str, object]],
    account_meta: Mapping[str, Mapping[str, object]],
    latest_acct_balance: Mapping[str, tuple[Decimal | None, Decimal | None]],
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
        end_eur, end_dkk = latest_acct_balance.get(aid, (None, None))
        if end_eur is None or end_eur < _MIN_BEST_ACCOUNT_EUR:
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
    latest_acct_balance: Mapping[str, tuple[Decimal | None, Decimal | None]],
    account_meta: Mapping[str, Mapping[str, object]],
    total_bal_eur: Decimal | None,
) -> tuple[str, Decimal, Decimal] | None:
    if total_bal_eur is None or total_bal_eur <= ZERO:
        return None
    top: tuple[str, Decimal, Decimal] | None = None
    for aid, (bal_eur, _bal_dkk) in latest_acct_balance.items():
        conc_meta = account_meta.get(aid)
        if conc_meta is None or bal_eur is None:
            continue
        kind = reporting_kind(str(conc_meta.get("kind") or ""))
        if _asset_class_for_kind(kind) == "real_estate":
            continue
        share = _pct(bal_eur, total_bal_eur) or ZERO
        if top is None or share > top[2]:
            top = (mask_account_name(str(conc_meta.get("name") or aid)), bal_eur, share)
    return top


def _aggregate_year_end_classes(
    *,
    year_end_balances: Sequence[Mapping[str, object]],
    account_meta: Mapping[str, Mapping[str, object]],
) -> tuple[
    dict[str, tuple[Decimal | None, Decimal | None]],
    list[WrappedAssetClassSlice],
    Decimal | None,
    Decimal | None,
    Decimal | None,
]:
    by_class_eur: dict[str, Decimal] = defaultdict(lambda: ZERO)
    by_class_dkk: dict[str, Decimal] = defaultdict(lambda: ZERO)
    latest_acct_balance: dict[str, tuple[Decimal | None, Decimal | None]] = {}
    eur_complete = bool(year_end_balances)
    dkk_complete = bool(year_end_balances)

    for row in year_end_balances:
        aid = str(row.get("account_id") or "")
        bal_eur = _opt_dec(row.get("balance_eur"))
        bal_dkk = _opt_dec(row.get("balance_dkk"))
        latest_acct_balance[aid] = (bal_eur, bal_dkk)
        meta = account_meta.get(aid, {})
        cls = _asset_class_for_kind(reporting_kind(str(meta.get("kind") or "")))
        if bal_eur is None:
            eur_complete = False
        else:
            by_class_eur[cls] += bal_eur
        if bal_dkk is None:
            dkk_complete = False
        else:
            by_class_dkk[cls] += bal_dkk

    total_bal_eur = sum(by_class_eur.values(), ZERO) if eur_complete else None
    asset_classes: list[WrappedAssetClassSlice] = []
    if eur_complete and total_bal_eur is not None:
        for cls, bal_eur in sorted(by_class_eur.items(), key=lambda kv: kv[1], reverse=True):
            dkk_val = by_class_dkk[cls] if dkk_complete else None
            if bal_eur == ZERO and (dkk_val is None or dkk_val == ZERO):
                continue
            asset_classes.append(
                WrappedAssetClassSlice(
                    asset_class=cls,
                    balance=_pair(bal_eur, dkk_val),
                    share_pct=_pct(bal_eur, total_bal_eur) or ZERO,
                )
            )

    cash_eur = by_class_eur["cash"] if eur_complete else None
    cash_dkk = by_class_dkk["cash"] if dkk_complete else None
    return latest_acct_balance, asset_classes, total_bal_eur, cash_eur, cash_dkk


def _build_wealth_engine(
    *,
    household_returns_rows: Sequence[Mapping[str, object]],
    asset_class_returns_rows: Sequence[Mapping[str, object]] = (),
    account_returns_rows: Sequence[Mapping[str, object]],
    accounts: Sequence[Mapping[str, object]],
    year_end_balances: Sequence[Mapping[str, object]],
    avg_monthly_spending_eur: Decimal | None,
) -> tuple[
    WrappedWealthEngine,
    Decimal | None,
    Decimal | None,
    tuple[str, Decimal, Decimal] | None,
]:
    """Return wealth engine summary, complete cash EUR/DKK, and top account share."""
    flow_eur, gain_eur = _sum_currency_flows_and_gains(household_returns_rows, "eur")
    flow_dkk, gain_dkk = _sum_currency_flows_and_gains(household_returns_rows, "dkk")
    market_months = (
        _q1(gain_eur / avg_monthly_spending_eur)
        if avg_monthly_spending_eur is not None
        and avg_monthly_spending_eur > ZERO
        and gain_eur is not None
        and gain_eur > ZERO
        else None
    )

    account_meta: dict[str, Mapping[str, object]] = {
        str(aid): a for a in accounts if (aid := a.get("account_id") or a.get("id")) is not None
    }
    latest_acct_balance, asset_classes, total_bal_eur, cash_eur, cash_dkk = (
        _aggregate_year_end_classes(
            year_end_balances=year_end_balances,
            account_meta=account_meta,
        )
    )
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
        twr_eur_pct=_twr_pct_from_rows(
            household_returns_rows,
            "eur",
            min_attributed_ratio=_MIN_ATTRIBUTED_DAY_RATIO,
        ),
        twr_dkk_pct=_twr_pct_from_rows(
            household_returns_rows,
            "dkk",
            min_attributed_ratio=_MIN_ATTRIBUTED_DAY_RATIO,
        ),
        invested_twr_eur_pct=_invested_twr_pct_from_asset_classes(
            asset_class_returns_rows,
            "eur",
            min_attributed_ratio=_MIN_ATTRIBUTED_DAY_RATIO,
        ),
        invested_twr_dkk_pct=_invested_twr_pct_from_asset_classes(
            asset_class_returns_rows,
            "dkk",
            min_attributed_ratio=_MIN_ATTRIBUTED_DAY_RATIO,
        ),
        market_months_of_spending=market_months,
        best_account=best_account,
        asset_classes=asset_classes,
    )
    return engine, cash_eur, cash_dkk, top_acct_conc


def _expense_counterparty_label(tx: BankTransaction) -> str:
    """Resolve merchant label using reconciled single-merchant PayPal details only."""
    if tx.payment_details:
        status = reconciliation_status(tx.amount_native, tx.payment_details)
        if status is ReconciliationStatus.RECONCILED:
            matched_merchants = {
                link.detail.merchant_name.strip()
                for link in tx.payment_details
                if link.detail.merchant_name and link.detail.merchant_name.strip()
            }
            if len(matched_merchants) == 1:
                return next(iter(matched_merchants))
    if tx.counterparty and tx.counterparty.strip():
        return tx.counterparty.strip()
    if tx.description and tx.description.strip():
        return tx.description.strip()[:48]
    return "Unknown"


def _accumulate_month_amount(
    totals: dict[int, Decimal],
    complete: dict[int, bool],
    month: int,
    amount: Decimal | None,
    *,
    delta_sign: int = 1,
    use_abs: bool = False,
) -> None:
    if amount is None:
        complete[month] = False
        return
    value = abs(amount) if use_abs else amount
    totals[month] += value if delta_sign >= 0 else -value


def _apply_allocation_to_month(
    *,
    treatment: AllocationTreatment,
    amount_native: Decimal,
    amount_eur: Decimal | None,
    amount_dkk: Decimal | None,
    month: int,
    spend_eur: dict[int, Decimal],
    spend_dkk: dict[int, Decimal],
    inc_eur: dict[int, Decimal],
    inc_dkk: dict[int, Decimal],
    spend_eur_ok: dict[int, bool],
    spend_dkk_ok: dict[int, bool],
    inc_eur_ok: dict[int, bool],
    inc_dkk_ok: dict[int, bool],
) -> None:
    is_income = treatment == AllocationTreatment.INCOME or (
        treatment == AllocationTreatment.UNCLASSIFIED and amount_native > ZERO
    )
    is_expense = treatment == AllocationTreatment.EXPENSE or (
        treatment == AllocationTreatment.UNCLASSIFIED and amount_native < ZERO
    )
    if is_income:
        _accumulate_month_amount(inc_eur, inc_eur_ok, month, amount_eur)
        _accumulate_month_amount(inc_dkk, inc_dkk_ok, month, amount_dkk)
    elif is_expense:
        _accumulate_month_amount(spend_eur, spend_eur_ok, month, amount_eur, use_abs=True)
        _accumulate_month_amount(spend_dkk, spend_dkk_ok, month, amount_dkk, use_abs=True)
    elif treatment == AllocationTreatment.REFUND:
        _accumulate_month_amount(
            spend_eur, spend_eur_ok, month, amount_eur, delta_sign=-1, use_abs=True
        )
        _accumulate_month_amount(
            spend_dkk, spend_dkk_ok, month, amount_dkk, delta_sign=-1, use_abs=True
        )


def _collect_monthly_and_coverage(
    year_txns: Sequence[BankTransaction],
    *,
    exclude_category_ids: frozenset[str] = frozenset(),
) -> tuple[list[WrappedMonthlySpend], Decimal | None]:
    spend_eur: dict[int, Decimal] = defaultdict(lambda: ZERO)
    spend_dkk: dict[int, Decimal] = defaultdict(lambda: ZERO)
    inc_eur: dict[int, Decimal] = defaultdict(lambda: ZERO)
    inc_dkk: dict[int, Decimal] = defaultdict(lambda: ZERO)
    spend_eur_ok: dict[int, bool] = defaultdict(lambda: True)
    spend_dkk_ok: dict[int, bool] = defaultdict(lambda: True)
    inc_eur_ok: dict[int, bool] = defaultdict(lambda: True)
    inc_dkk_ok: dict[int, bool] = defaultdict(lambda: True)
    classified_abs_eur = ZERO
    total_non_transfer_abs_eur = ZERO
    coverage_fx_complete = True

    for tx in year_txns:
        if not any(a.treatment == AllocationTreatment.TRANSFER for a in tx.allocations):
            if any(a.amount_eur is None for a in tx.allocations):
                coverage_fx_complete = False
            else:
                tx_abs_eur = sum((abs(a.amount_eur) for a in tx.allocations if a.amount_eur), ZERO)
                total_non_transfer_abs_eur += tx_abs_eur
                if tx.allocations and not any(
                    a.treatment == AllocationTreatment.UNCLASSIFIED for a in tx.allocations
                ):
                    classified_abs_eur += tx_abs_eur

        m_num = tx.value_date.month
        for alloc in tx.allocations:
            if alloc.category_id in exclude_category_ids:
                continue
            _apply_allocation_to_month(
                treatment=alloc.treatment,
                amount_native=alloc.amount_native,
                amount_eur=alloc.amount_eur,
                amount_dkk=alloc.amount_dkk,
                month=m_num,
                spend_eur=spend_eur,
                spend_dkk=spend_dkk,
                inc_eur=inc_eur,
                inc_dkk=inc_dkk,
                spend_eur_ok=spend_eur_ok,
                spend_dkk_ok=spend_dkk_ok,
                inc_eur_ok=inc_eur_ok,
                inc_dkk_ok=inc_dkk_ok,
            )

    monthly_list = [
        WrappedMonthlySpend(
            month=m_num,
            spending=_pair(
                spend_eur[m_num] if spend_eur_ok[m_num] else None,
                spend_dkk[m_num] if spend_dkk_ok[m_num] else None,
            ),
            income=_pair(
                inc_eur[m_num] if inc_eur_ok[m_num] else None,
                inc_dkk[m_num] if inc_dkk_ok[m_num] else None,
            ),
        )
        for m_num in range(1, 13)
    ]
    if not coverage_fx_complete:
        return monthly_list, None
    classified_pct = (
        _pct(classified_abs_eur, total_non_transfer_abs_eur)
        if total_non_transfer_abs_eur > ZERO
        else HUNDRED
    )
    return monthly_list, classified_pct


def _tx_expense_and_refund_totals(
    tx: BankTransaction,
    *,
    exclude_category_ids: frozenset[str] = frozenset(),
) -> tuple[Decimal, Decimal, Decimal, Decimal, bool]:
    expense_eur = ZERO
    expense_dkk = ZERO
    refund_eur = ZERO
    refund_dkk = ZERO
    fx_complete = True
    for alloc in tx.allocations:
        if alloc.category_id in exclude_category_ids:
            continue
        if alloc.treatment not in {AllocationTreatment.EXPENSE, AllocationTreatment.REFUND}:
            continue
        if alloc.amount_eur is None or alloc.amount_dkk is None:
            fx_complete = False
            continue
        if alloc.treatment == AllocationTreatment.EXPENSE:
            expense_eur += abs(alloc.amount_eur)
            expense_dkk += abs(alloc.amount_dkk)
        else:
            refund_eur += abs(alloc.amount_eur)
            refund_dkk += abs(alloc.amount_dkk)
    return expense_eur, expense_dkk, refund_eur, refund_dkk, fx_complete


def _collect_spending_habits(
    year_txns: Sequence[BankTransaction],
    *,
    exclude_category_ids: frozenset[str] = frozenset(),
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
    day_net_eur: dict[date, Decimal] = defaultdict(lambda: ZERO)
    day_net_dkk: dict[date, Decimal] = defaultdict(lambda: ZERO)
    day_purchase_cnt: dict[date, int] = defaultdict(int)
    day_top_tx: dict[date, tuple[Decimal, str]] = {}
    weekday_cnt: dict[int, int] = defaultdict(int)
    eur_native_spend = ZERO
    dkk_native_spend_eur = ZERO
    fx_complete_expenses = True

    for tx in year_txns:
        expense_eur, expense_dkk, refund_eur, refund_dkk, tx_fx_ok = _tx_expense_and_refund_totals(
            tx, exclude_category_ids=exclude_category_ids
        )
        fx_complete_expenses = fx_complete_expenses and tx_fx_ok
        if refund_eur > ZERO or refund_dkk > ZERO:
            day_net_eur[tx.value_date] -= refund_eur
            day_net_dkk[tx.value_date] -= refund_dkk
        if expense_eur <= ZERO:
            continue

        label = _expense_counterparty_label(tx)
        merchant_eur[label] += expense_eur
        merchant_dkk[label] += expense_dkk
        merchant_cnt[label] += 1
        day_net_eur[tx.value_date] += expense_eur
        day_net_dkk[tx.value_date] += expense_dkk
        day_purchase_cnt[tx.value_date] += 1
        prev_top = day_top_tx.get(tx.value_date)
        if prev_top is None or expense_eur > prev_top[0]:
            day_top_tx[tx.value_date] = (expense_eur, label)
        weekday_cnt[tx.value_date.weekday()] += 1
        ccy = tx.currency.upper()
        if ccy == "EUR":
            eur_native_spend += expense_eur
        elif ccy == "DKK":
            dkk_native_spend_eur += expense_eur

    merchants = [
        WrappedMerchantRank(
            label=lbl,
            amount=_pair(merchant_eur[lbl], merchant_dkk[lbl]),
            tx_count=merchant_cnt[lbl],
        )
        for lbl in merchant_eur
    ]
    positive_days = [d for d, amt in day_net_eur.items() if amt > ZERO]
    biggest_day: WrappedBiggestDay | None = None
    if positive_days:
        peak_day = max(positive_days, key=lambda d: day_net_eur[d])
        biggest_day = WrappedBiggestDay(
            day=peak_day,
            amount=_pair(day_net_eur[peak_day], day_net_dkk[peak_day]),
            tx_count=day_purchase_cnt[peak_day],
            top_label=day_top_tx[peak_day][1] if peak_day in day_top_tx else None,
        )
    busiest_wd = max(weekday_cnt, key=lambda w: weekday_cnt[w]) if weekday_cnt else None
    eur_share = (
        _pct(eur_native_spend, eur_native_spend + dkk_native_spend_eur)
        if fx_complete_expenses
        else None
    )
    return (
        sorted(merchants, key=lambda x: x.amount.eur or ZERO, reverse=True)[:5],
        max(merchants, key=lambda x: x.tx_count) if merchants else None,
        biggest_day,
        busiest_wd,
        weekday_cnt[busiest_wd] if busiest_wd is not None else 0,
        eur_share,
        _q1(HUNDRED - eur_share) if eur_share is not None else None,
    )


def _pkv_category_ids(categories: Sequence[Category]) -> frozenset[str]:
    """Return category IDs for PKV / Beihilfe pass-through medical categories and descendants."""
    pkv_seed_id = str(PKV_SUBCATEGORY_ID)
    direct = {
        cat.category_id
        for cat in categories
        if cat.category_id == pkv_seed_id
        or "pkv" in cat.name.casefold()
        or "beihilfe" in cat.name.casefold()
    }
    if not direct:
        return frozenset()
    result = set(direct)
    changed = True
    while changed:
        changed = False
        for cat in categories:
            if cat.parent_id in result and cat.category_id not in result:
                result.add(cat.category_id)
                changed = True
    return frozenset(result)


def _rank_categories_and_pkv(
    *,
    year_txns: Sequence[BankTransaction],
    categories: Sequence[Category],
    pkv_ids: frozenset[str],
    since: date,
    until: date,
    spend_eur: Decimal | None,
) -> tuple[
    list[WrappedCategoryRank],
    dict[str, tuple[Decimal | None, Decimal | None, int]],
    tuple[Decimal | None, Decimal | None],
]:
    full_rollups = category_rollups(year_txns, categories=categories, since=since, until=until)
    rollups = category_rollups(
        year_txns,
        categories=categories,
        since=since,
        until=until,
        exclude_category_ids=pkv_ids,
    )
    root_by_name: dict[str, tuple[Decimal | None, Decimal | None, int]] = {}
    ranked: list[WrappedCategoryRank] = []
    pkv_net_eur: Decimal | None = ZERO
    pkv_net_dkk: Decimal | None = ZERO

    for cat in categories:
        if cat.category_id in pkv_ids and cat.parent_id not in pkv_ids:
            full_rollup = full_rollups.get(cat.category_id)
            if full_rollup is not None:
                pkv_eur = full_rollup.totals.net_expenses.eur.amount
                pkv_dkk = full_rollup.totals.net_expenses.dkk.amount
                pkv_net_eur = (
                    None if pkv_net_eur is None or pkv_eur is None else pkv_net_eur + pkv_eur
                )
                pkv_net_dkk = (
                    None if pkv_net_dkk is None or pkv_dkk is None else pkv_net_dkk + pkv_dkk
                )
        if cat.kind != "expense" or cat.parent_id is not None:
            continue
        rollup = rollups.get(cat.category_id)
        if rollup is None:
            continue
        amt_eur = rollup.totals.net_expenses.eur.amount
        amt_dkk = rollup.totals.net_expenses.dkk.amount
        root_by_name[cat.name.casefold()] = (amt_eur, amt_dkk, rollup.transaction_count)
        if amt_eur is not None and amt_eur > ZERO:
            ranked.append(
                WrappedCategoryRank(
                    category_id=cat.category_id,
                    name=cat.name,
                    parent_name=None,
                    amount=_pair(amt_eur, amt_dkk),
                    share_pct=_pct(amt_eur, spend_eur),
                    tx_count=rollup.transaction_count,
                )
            )
    ranked.sort(key=lambda c: c.amount.eur or ZERO, reverse=True)
    return ranked, root_by_name, (pkv_net_eur, pkv_net_dkk)


def _build_cashflow_and_dna(
    *,
    year: int,
    transactions: Sequence[BankTransaction],
    categories: Sequence[Category],
) -> tuple[
    WrappedCashflow,
    WrappedSpendingDna,
    Decimal | None,
    dict[str, tuple[Decimal | None, Decimal | None, int]],
    tuple[Decimal | None, Decimal | None],
]:
    """Compute cashflow, spending DNA, classified %, root category map, and PKV net gap.

    Excludes PKV / Beihilfe pass-through medical allocations from spending totals,
    monthly bars, top categories, top merchants, and biggest spending day (matching
    the Household dashboard's default ``hidePkv`` view), while still computing the
    net PKV reimbursement gap separately for the watch-out check.
    """
    since = date(year, 1, 1)
    until = date(year, 12, 31)
    year_txns = [tx for tx in transactions if since <= tx.value_date <= until]
    pkv_ids = _pkv_category_ids(categories)

    report = aggregate_bank_transactions(
        year_txns,
        categories=categories,
        since=since,
        until=until,
        exclude_category_ids=pkv_ids,
    )

    income_eur = report.totals.income.eur.amount
    income_dkk = report.totals.income.dkk.amount
    spend_eur = report.totals.net_expenses.eur.amount
    spend_dkk = report.totals.net_expenses.dkk.amount
    surplus_eur = report.totals.surplus.eur.amount
    surplus_dkk = report.totals.surplus.dkk.amount

    monthly_list, classified_pct = _collect_monthly_and_coverage(
        year_txns, exclude_category_ids=pkv_ids
    )
    (
        top_merchants,
        most_visited,
        biggest_day,
        busiest_wd,
        busiest_wd_cnt,
        eur_share,
        dkk_share,
    ) = _collect_spending_habits(year_txns, exclude_category_ids=pkv_ids)

    complete_positive_months = [
        m for m in monthly_list if m.spending.eur is not None and m.spending.eur > ZERO
    ]
    savings_rate_pct = (
        _q1((surplus_eur / income_eur) * HUNDRED)
        if surplus_eur is not None and income_eur is not None and income_eur > ZERO
        else None
    )
    cashflow = WrappedCashflow(
        total_income=_pair(income_eur, income_dkk),
        net_spending=_pair(spend_eur, spend_dkk),
        surplus=_pair(surplus_eur, surplus_dkk),
        savings_rate_pct=savings_rate_pct,
        avg_monthly_spending=_pair(
            spend_eur / MONTHS_PER_YEAR if spend_eur is not None else None,
            spend_dkk / MONTHS_PER_YEAR if spend_dkk is not None else None,
        ),
        peak_spending_month=max(complete_positive_months, key=lambda m: m.spending.eur or ZERO)
        if complete_positive_months
        else None,
        leanest_spending_month=min(complete_positive_months, key=lambda m: m.spending.eur or ZERO)
        if complete_positive_months
        else None,
        monthly=monthly_list,
    )

    ranked_categories, root_by_name, pkv_net = _rank_categories_and_pkv(
        year_txns=year_txns,
        categories=categories,
        pkv_ids=pkv_ids,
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
    classified_volume_pct: Decimal | None,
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
        wealth_engine.market_gain.eur is not None
        and wealth_engine.net_contributions.eur is not None
        and wealth_engine.market_gain.eur > ZERO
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

    if headline.start_net_worth.eur is not None and headline.end_net_worth.eur is not None:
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

    twr_for_badge = (
        wealth_engine.invested_twr_eur_pct
        if wealth_engine.invested_twr_eur_pct is not None
        else wealth_engine.twr_eur_pct
    )
    if twr_for_badge is not None and twr_for_badge >= Decimal("10"):
        wins.append(
            WrappedAchievement(
                code="double_digit_twr",
                value=twr_for_badge,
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

    if classified_volume_pct is not None and classified_volume_pct >= Decimal("95"):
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

    if headline.end_net_worth.dkk is not None and headline.end_net_worth.dkk > ZERO:
        end_dkk = headline.end_net_worth.dkk
        benchmarks.append(
            WrappedDkBenchmark(
                id="dk_net_worth_vs_median",
                household_value=end_dkk,
                benchmark_value=DK_COUPLE_MEDIAN_NET_WORTH_DKK,
                unit="dkk",
                ratio=_q2(end_dkk / DK_COUPLE_MEDIAN_NET_WORTH_DKK),
                delta=_q2(end_dkk - DK_COUPLE_MEDIAN_NET_WORTH_DKK),
                direction="higher_is_better",
                source_table="Danmarks Statistik FORMUE11 (2x adult median)",
                reference_year=2025,
            )
        )
        benchmarks.append(
            WrappedDkBenchmark(
                id="dk_net_worth_vs_mean",
                household_value=end_dkk,
                benchmark_value=DK_COUPLE_MEAN_NET_WORTH_DKK,
                unit="dkk",
                ratio=_q2(end_dkk / DK_COUPLE_MEAN_NET_WORTH_DKK),
                delta=_q2(end_dkk - DK_COUPLE_MEAN_NET_WORTH_DKK),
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

    if cashflow.net_spending.dkk is not None and cashflow.net_spending.dkk > ZERO:
        spend_dkk = cashflow.net_spending.dkk
        benchmarks.append(
            WrappedDkBenchmark(
                id="dk_annual_spending",
                household_value=spend_dkk,
                benchmark_value=DK_ANNUAL_HOUSEHOLD_SPENDING_DKK,
                unit="dkk",
                ratio=_q2(spend_dkk / DK_ANNUAL_HOUSEHOLD_SPENDING_DKK),
                delta=_q2(spend_dkk - DK_ANNUAL_HOUSEHOLD_SPENDING_DKK),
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
    cash_eur: Decimal | None,
    cash_dkk: Decimal | None,
    root_by_name: Mapping[str, tuple[Decimal | None, Decimal | None, int]],
    pkv_net: tuple[Decimal | None, Decimal | None],
    fee_rows: Sequence[Mapping[str, object]],
    classified_volume_pct: Decimal | None,
    top_acct_conc: tuple[str, Decimal, Decimal] | None,
) -> list[WrappedWatchout]:
    watchouts: list[WrappedWatchout] = []
    spend_eur = cashflow.net_spending.eur
    avg_month_eur = cashflow.avg_monthly_spending.eur
    end_nw_eur = headline.end_net_worth.eur

    # 1. Cash drag
    if cash_eur is not None:
        cash_share = _pct(cash_eur, end_nw_eur)
        cash_months = (
            _q1(cash_eur / avg_month_eur)
            if avg_month_eur is not None and avg_month_eur > ZERO
            else None
        )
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
    if groc_eur is not None and din_eur is not None:
        food_eur = groc_eur + din_eur
        food_dkk = groc_dkk + din_dkk if groc_dkk is not None and din_dkk is not None else None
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
    if pkv_net[0] is not None and pkv_net[0] >= Decimal("3000"):
        watchouts.append(
            WrappedWatchout(
                code="pkv_reimbursement_gap",
                severity="high" if pkv_net[0] >= Decimal("6000") else "medium",
                amount=_pair(pkv_net[0], pkv_net[1]),
            )
        )

    # 4. Subscription creep
    sub_eur, sub_dkk, sub_cnt = root_by_name.get("subscriptions", (ZERO, ZERO, 0))
    if (
        sub_eur is not None and sub_eur >= Decimal("3000")
    ) or sub_cnt >= _SUBSCRIPTION_COUNT_THRESHOLD:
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
    if classified_volume_pct is not None:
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
    asset_class_returns_rows: Sequence[Mapping[str, object]] = (),
    account_returns_rows: Sequence[Mapping[str, object]],
    accounts: Sequence[Mapping[str, object]],
    year_end_balances: Sequence[Mapping[str, object]],
    transactions: Sequence[BankTransaction],
    categories: Sequence[Category],
    fee_rows: Iterable[Mapping[str, object]],
) -> WrappedAnnualResponse:
    """Assemble the complete, deterministic annual Wrapped response."""
    headline, coverage_days = _build_headline(net_worth_rows, year=year)
    cashflow, dna, classified_pct, root_by_name, pkv_net = _build_cashflow_and_dna(
        year=year,
        transactions=transactions,
        categories=categories,
    )
    wealth_engine, cash_eur, cash_dkk, top_acct_conc = _build_wealth_engine(
        household_returns_rows=household_returns_rows,
        asset_class_returns_rows=asset_class_returns_rows,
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
        coverage_days=coverage_days,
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
