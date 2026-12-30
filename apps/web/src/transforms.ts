/** Chart-series transforms from validated API payloads to ECharts inputs. */

import { i18n } from "./i18n";
import { parseDecimal } from "./money";
import type { Currency } from "./money";
import type {
  AccountOverviewSnapshot,
  AccountSummary,
  AllocationSlice,
  CashflowPoint,
  FeeYearRow,
  NetWorthPoint,
  NetWorthTotalPoint,
  ReturnsPoint,
} from "./api/schemas";

export type SeriesPoint = readonly [string, number];
export type ChartSeriesPoint = readonly [string, number | null];

/** Account balances in the global display currency or in each account's own currency. */
export type AccountDisplayMode = "display" | "account";

export type AccountBalanceSnapshot = {
  readonly accountId: string;
  readonly asOf: string;
  readonly balance: number;
  readonly comparisonAsOf: string | null;
  readonly change: number | null;
};

/** Shift a UTC calendar date back, clamping to the target month's last day. */
export function calendarMonthsAgo(isoDateValue: string, months: number): string {
  const date = new Date(`${isoDateValue}T00:00:00Z`);
  const targetMonth = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - months, 1));
  const lastTargetDay = new Date(
    Date.UTC(targetMonth.getUTCFullYear(), targetMonth.getUTCMonth() + 1, 0),
  ).getUTCDate();
  targetMonth.setUTCDate(Math.min(date.getUTCDate(), lastTargetDay));
  return targetMonth.toISOString().slice(0, 10);
}

/** Latest balance and absolute change from one calendar month ago.
 *
 * Pick both dates from native observations before selecting the display field.
 * Missing FX must not shift either date or substitute a native amount for a
 * converted one.
 */
export function accountBalanceSnapshots(
  snapshots: readonly AccountOverviewSnapshot[],
  mode: AccountDisplayMode,
  currency: Currency,
): ReadonlyMap<string, AccountBalanceSnapshot> {
  const balanceField =
    mode === "account" ? "balance_acct_ccy" : currency === "EUR" ? "balance_eur" : "balance_dkk";
  const comparisonField =
    mode === "account"
      ? "comparison_balance_acct_ccy"
      : currency === "EUR"
        ? "comparison_balance_eur"
        : "comparison_balance_dkk";
  const results = new Map<string, AccountBalanceSnapshot>();
  for (const snapshot of snapshots) {
    const balance = parseDecimal(snapshot[balanceField]);
    if (balance === null) {
      continue;
    }
    const comparisonBalance = parseDecimal(snapshot[comparisonField]);
    results.set(snapshot.account_id, {
      accountId: snapshot.account_id,
      asOf: snapshot.as_of,
      balance,
      comparisonAsOf: snapshot.comparison_as_of,
      change: comparisonBalance === null ? null : balance - comparisonBalance,
    });
  }
  return results;
}

/** Build one latest and one comparison observation per account for demo data,
 * mirroring `/accounts/overview`: the latest balance in `since..until`, compared
 * with the last one on or before `compare_to` (default: one month earlier). */
export function accountOverviewSnapshots(
  points: readonly NetWorthPoint[],
  window: {
    readonly since?: string;
    readonly until?: string;
    readonly compare_to?: string;
  } = {},
): AccountOverviewSnapshot[] {
  const byAccount = new Map<string, NetWorthPoint[]>();
  for (const point of points) {
    if (
      (window.since !== undefined && point.as_of < window.since) ||
      (window.until !== undefined && point.as_of > window.until)
    ) {
      continue;
    }
    const accountPoints = byAccount.get(point.account_id) ?? [];
    accountPoints.push(point);
    byAccount.set(point.account_id, accountPoints);
  }

  const snapshots: AccountOverviewSnapshot[] = [];
  for (const [accountId, accountPoints] of byAccount) {
    const sorted = [...accountPoints].sort((a, b) => a.as_of.localeCompare(b.as_of));
    const latest = sorted.findLast((point) => parseDecimal(point.balance_acct_ccy) !== null);
    if (latest === undefined) {
      continue;
    }
    const targetDate = window.compare_to ?? calendarMonthsAgo(latest.as_of, 1);
    const comparison = sorted.findLast(
      (point) => point.as_of <= targetDate && parseDecimal(point.balance_acct_ccy) !== null,
    );
    snapshots.push({
      account_id: accountId,
      as_of: latest.as_of,
      balance_acct_ccy: latest.balance_acct_ccy,
      balance_dkk: latest.balance_dkk,
      balance_eur: latest.balance_eur,
      comparison_as_of: comparison?.as_of ?? null,
      comparison_balance_acct_ccy: comparison?.balance_acct_ccy ?? null,
      comparison_balance_dkk: comparison?.balance_dkk ?? null,
      comparison_balance_eur: comparison?.balance_eur ?? null,
    });
  }
  return snapshots;
}

export type ValuationBasis = "chart" | "statement";

function totalLeg(
  point: NetWorthTotalPoint,
  currency: Currency,
  basis: ValuationBasis = "chart",
): string | null {
  if (basis === "statement") {
    return currency === "EUR" ? point.statement_balance_eur : point.statement_balance_dkk;
  }
  return currency === "EUR" ? point.balance_eur : point.balance_dkk;
}

/** Build [date, value] pairs for one currency leg of the net-worth series. */
export function netWorthSeries(
  points: readonly NetWorthTotalPoint[],
  currency: Currency,
  basis: ValuationBasis = "chart",
): SeriesPoint[] {
  const series: SeriesPoint[] = [];
  for (const point of points) {
    const value = parseDecimal(totalLeg(point, currency, basis));
    if (value !== null) {
      series.push([point.as_of, value]);
    }
  }
  return series;
}

/** Like `netWorthSeries`, but keeps unconverted days as dated nulls so
 * charts and comparisons see the gap instead of an adjacent day. */
export function netWorthChartSeries(
  points: readonly NetWorthTotalPoint[],
  currency: Currency,
  basis: ValuationBasis = "chart",
): ChartSeriesPoint[] {
  return points.map((point) => [point.as_of, parseDecimal(totalLeg(point, currency, basis))]);
}

export type AllocationDatum = {
  readonly name: string;
  readonly value: number;
  readonly share: number | null;
};

/** Donut data from allocation slices in one converted currency leg. */
export function allocationData(
  slices: readonly AllocationSlice[],
  currency: Currency,
): AllocationDatum[] {
  const data: AllocationDatum[] = [];
  for (const slice of slices) {
    const value = parseDecimal(currency === "EUR" ? slice.balance_eur : slice.balance_dkk);
    if (value !== null) {
      const share = parseDecimal(currency === "EUR" ? slice.weight_eur : slice.weight_dkk);
      data.push({ name: slice.label, value, share });
    }
  }
  return data.sort((a, b) => b.value - a.value);
}

export type ColoredAllocationDatum = AllocationDatum & { readonly color: string };

/**
 * Assign each allocation datum a distinct palette colour. When there are
 * more categories than colours, the smallest ones are summed into a single
 * "Other" slice that takes the palette's last (neutral) colour, so no two
 * visible slices ever share a colour. Expects ``data`` sorted descending.
 */
export function allocationSlices(
  data: readonly AllocationDatum[],
  palette: readonly string[],
): ColoredAllocationDatum[] {
  if (palette.length === 0) {
    throw new Error("allocationSlices needs at least one palette colour.");
  }
  const fallback = palette.at(-1) ?? "";
  const colorAt = (index: number): string => palette[index] ?? fallback;
  if (data.length <= palette.length) {
    return data.map((datum, index) => ({ ...datum, color: colorAt(index) }));
  }
  const keep = palette.length - 1;
  const head = data.slice(0, keep).map((datum, index) => ({ ...datum, color: colorAt(index) }));
  const tail = data.slice(keep);
  const shares = tail.map((datum) => datum.share);
  const other: ColoredAllocationDatum = {
    name: i18n.t("overview:groups.other"),
    value: tail.reduce((sum, datum) => sum + datum.value, 0),
    share: shares.every((share) => share !== null)
      ? shares.reduce<number>((sum, share) => sum + share, 0)
      : null,
    color: colorAt(palette.length - 1),
  };
  return [...head, other];
}

/** A converted amount; null when a non-zero native amount has no conversion.
 * A zero native amount is zero in every currency, converted or not. */
function convertedAmount(converted: string | null, native: string): number | null {
  const value = parseDecimal(converted);
  if (value !== null) {
    return value;
  }
  return parseDecimal(native) === 0 ? 0 : null;
}

/** Sum that stays unknown once any part is unknown. */
function addKnown(sum: number | null, value: number | null): number | null {
  return sum === null || value === null ? null : sum + value;
}

export type AccountGroupTotal = {
  /** Null when any member's latest balance is unknown in `currency`. */
  readonly balance: number | null;
  /** Null when the balance or any member's comparison balance is unknown. */
  readonly change: number | null;
};

/** Latest balance and change since the comparison day, summed over one account group.
 *
 * Totals never mix currencies, so they always use a converted leg, even when
 * rows show account currencies. A missing snapshot, missing comparison, or
 * non-zero native amount without that conversion makes the part unknown.
 */
export function accountGroupTotal(
  accountIds: readonly string[],
  snapshots: readonly AccountOverviewSnapshot[],
  currency: Currency,
): AccountGroupTotal {
  const byId = new Map(snapshots.map((snapshot) => [snapshot.account_id, snapshot]));
  let balance: number | null = 0;
  let comparison: number | null = 0;
  for (const accountId of accountIds) {
    const snapshot = byId.get(accountId);
    if (snapshot === undefined) {
      return { balance: null, change: null };
    }
    balance = addKnown(
      balance,
      convertedAmount(
        currency === "EUR" ? snapshot.balance_eur : snapshot.balance_dkk,
        snapshot.balance_acct_ccy,
      ),
    );
    comparison = addKnown(
      comparison,
      snapshot.comparison_balance_acct_ccy === null
        ? null
        : convertedAmount(
            currency === "EUR" ? snapshot.comparison_balance_eur : snapshot.comparison_balance_dkk,
            snapshot.comparison_balance_acct_ccy,
          ),
    );
  }
  return {
    balance,
    change: balance === null || comparison === null ? null : balance - comparison,
  };
}

export type MonthlyCashflow = {
  readonly month: string;
  /** Null when any non-zero flow that month lacks a conversion. */
  readonly inflow: number | null;
  readonly outflow: number | null;
  readonly net: number | null;
};

/** Aggregate account-day cashflow points into calendar months in one currency leg. */
export function monthlyCashflow(
  points: readonly CashflowPoint[],
  currency: Currency,
): MonthlyCashflow[] {
  const byMonth = new Map<string, Omit<MonthlyCashflow, "month">>();
  const eur = currency === "EUR";
  for (const point of points) {
    const month = point.as_of.slice(0, 7);
    const bucket = byMonth.get(month) ?? { inflow: 0, outflow: 0, net: 0 };
    byMonth.set(month, {
      inflow: addKnown(
        bucket.inflow,
        convertedAmount(eur ? point.inflow_eur : point.inflow_dkk, point.inflow_acct_ccy),
      ),
      outflow: addKnown(
        bucket.outflow,
        convertedAmount(eur ? point.outflow_eur : point.outflow_dkk, point.outflow_acct_ccy),
      ),
      net: addKnown(
        bucket.net,
        convertedAmount(eur ? point.net_eur : point.net_dkk, point.net_acct_ccy),
      ),
    });
  }
  return [...byMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, bucket]) => ({ month, ...bucket }));
}

/** Latest point of the net-worth series, or null when empty. */
export function latestNetWorth(points: readonly NetWorthTotalPoint[]): NetWorthTotalPoint | null {
  return points.length > 0 ? (points[points.length - 1] ?? null) : null;
}

/** Percentage change between the first and last value of a series, or null. */
export function periodChange(series: readonly SeriesPoint[]): number | null {
  const first = series[0];
  const last = series[series.length - 1];
  if (first === undefined || last === undefined || first[1] === 0) {
    return null;
  }
  return (last[1] - first[1]) / Math.abs(first[1]);
}

/** Running-peak drawdown per date: 0 at peaks, negative while under water.
 * Unknown values stay null gaps and do not move the peak. */
export function drawdownSeries(series: readonly ChartSeriesPoint[]): ChartSeriesPoint[] {
  const result: ChartSeriesPoint[] = [];
  let peak = Number.NEGATIVE_INFINITY;
  for (const [date, value] of series) {
    if (value === null) {
      result.push([date, null]);
      continue;
    }
    peak = Math.max(peak, value);
    result.push([date, peak > 0 ? value / peak - 1 : 0]);
  }
  return result;
}

/** Deepest drawdown of a series (most negative value), or null without
 * any known value. */
export function maxDrawdown(series: readonly ChartSeriesPoint[]): number | null {
  let deepest: number | null = null;
  for (const [, value] of drawdownSeries(series)) {
    if (value !== null) {
      deepest = Math.min(deepest ?? 0, value);
    }
  }
  return deepest;
}

export type SavingsRatePoint = {
  readonly month: string;
  readonly rate: number | null;
};

/** Rolling savings rate per month: (Σ inflow − Σ outflow) / Σ inflow over the
 * trailing `windowMonths` calendar months; null when the window has no inflow
 * or includes a month with an unconverted flow. */
export function savingsRateSeries(
  months: readonly MonthlyCashflow[],
  windowMonths: number,
): SavingsRatePoint[] {
  return months.map((entry, index) => {
    const window = months.slice(Math.max(0, index - windowMonths + 1), index + 1);
    const inflow = window.reduce<number | null>((sum, item) => addKnown(sum, item.inflow), 0);
    const outflow = window.reduce<number | null>((sum, item) => addKnown(sum, item.outflow), 0);
    return {
      month: entry.month,
      rate: inflow === null || outflow === null || inflow <= 0 ? null : (inflow - outflow) / inflow,
    };
  });
}

export type LabelledSeries = {
  readonly label: string;
  readonly series: ChartSeriesPoint[];
};

/** Converted balance; null (a gap) when a non-zero balance has no conversion. */
function balance(
  point: NetWorthPoint,
  currency: Currency,
  basis: ValuationBasis = "chart",
): number | null {
  if (basis === "statement") {
    return convertedAmount(
      currency === "EUR" ? point.statement_balance_eur : point.statement_balance_dkk,
      point.statement_balance_acct_ccy,
    );
  }
  return convertedAmount(
    currency === "EUR" ? point.balance_eur : point.balance_dkk,
    point.balance_acct_ccy,
  );
}

function balancesByAccountAndDate(
  points: readonly NetWorthPoint[],
  currency: Currency,
  basis: ValuationBasis = "chart",
): Map<string, Map<string, number | null>> {
  const byAccount = new Map<string, Map<string, number | null>>();
  for (const point of points) {
    const dates = byAccount.get(point.account_id) ?? new Map<string, number | null>();
    dates.set(point.as_of, balance(point, currency, basis));
    byAccount.set(point.account_id, dates);
  }
  return byAccount;
}

function accountLabel(accounts: readonly AccountSummary[], accountId: string): string {
  return accounts.find((account) => account.account_id === accountId)?.name ?? accountId;
}

function accountKind(accounts: readonly AccountSummary[], accountId: string): string {
  return accounts.find((account) => account.account_id === accountId)?.reporting_kind ?? "unknown";
}

function sortedSeries(dates: ReadonlyMap<string, number | null>): ChartSeriesPoint[] {
  return [...dates.entries()].sort(([a], [b]) => a.localeCompare(b));
}

/** One series per account (labelled with the masked account name). Dates
 * whose balance lacks a conversion stay in the series as null gaps. */
export function perAccountSeries(
  points: readonly NetWorthPoint[],
  accounts: readonly AccountSummary[],
  currency: Currency,
  basis: ValuationBasis = "chart",
): LabelledSeries[] {
  const byAccount = balancesByAccountAndDate(points, currency, basis);
  return [...byAccount.entries()]
    .map(([accountId, dates]) => ({
      label: accountLabel(accounts, accountId),
      series: sortedSeries(dates),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** One series per account kind (balances summed within each kind). A date
 * where any of the kind's balances lacks a conversion is a null gap. */
export function perKindSeries(
  points: readonly NetWorthPoint[],
  accounts: readonly AccountSummary[],
  currency: Currency,
  basis: ValuationBasis = "chart",
): LabelledSeries[] {
  const byKind = new Map<string, Map<string, number | null>>();
  for (const point of points) {
    const value = balance(point, currency, basis);
    const kind = accountKind(accounts, point.account_id);
    const dates = byKind.get(kind) ?? new Map<string, number | null>();
    const current = dates.get(point.as_of);
    dates.set(point.as_of, current === undefined ? value : addKnown(current, value));
    byKind.set(kind, dates);
  }
  return [...byKind.entries()]
    .map(([kind, dates]) => ({ label: kind, series: sortedSeries(dates) }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export type KindWeightHistory = {
  readonly dates: string[];
  readonly kinds: string[];
  /** weights[kindIndex][dateIndex], each column summing to 1 (or 0 when the
   * household total for that day is not positive). A whole column is null
   * when any balance that day lacks a conversion. */
  readonly weights: (number | null)[][];
};

/** Share of each account kind in total net worth, per date. */
export function kindWeightHistory(
  points: readonly NetWorthPoint[],
  accounts: readonly AccountSummary[],
  currency: Currency,
  basis: ValuationBasis = "chart",
): KindWeightHistory {
  const series = perKindSeries(points, accounts, currency, basis);
  const dates = [...new Set(points.map((point) => point.as_of))].sort((a, b) => a.localeCompare(b));
  const kinds = series.map((entry) => entry.label);
  const valueByKindDate = series.map((entry) => new Map(entry.series));
  const weights = kinds.map(() => new Array<number | null>(dates.length).fill(0));
  dates.forEach((date, dateIndex) => {
    const values = valueByKindDate.map((byDate) =>
      byDate.has(date) ? (byDate.get(date) ?? null) : 0,
    );
    if (values.includes(null)) {
      weights.forEach((row) => {
        row[dateIndex] = null;
      });
      return;
    }
    const known = values.filter((value): value is number => value !== null);
    const total = known.reduce((sum, value) => sum + value, 0);
    if (total > 0) {
      known.forEach((value, kindIndex) => {
        const row = weights[kindIndex];
        if (row !== undefined) {
          row[dateIndex] = value / total;
        }
      });
    }
  });
  return { dates, kinds, weights };
}

export type DriftEntry = {
  readonly kind: string;
  /** Null when the latest day's weights are unavailable (missing conversion). */
  readonly current: number | null;
  readonly target: number;
  readonly drift: number | null;
};

/** Current kind weights versus the configured targets (drift = current − target). */
export function allocationDrift(
  history: KindWeightHistory,
  targets: Readonly<Record<string, number>>,
): DriftEntry[] {
  const lastIndex = history.dates.length - 1;
  if (lastIndex < 0) {
    return [];
  }
  const kinds = [...new Set([...history.kinds, ...Object.keys(targets)])].sort((a, b) =>
    a.localeCompare(b),
  );
  const latestKnown = history.weights.every((row) => row[lastIndex] !== null);
  return kinds.map((kind) => {
    const kindIndex = history.kinds.indexOf(kind);
    const current = !latestKnown
      ? null
      : kindIndex >= 0
        ? (history.weights[kindIndex]?.[lastIndex] ?? 0)
        : 0;
    const target = targets[kind] ?? 0;
    return { kind, current, target, drift: current === null ? null : current - target };
  });
}

/** Latest value versus the last point of the previous calendar month, or
 * null. Both dates are chosen before looking at values, so an unknown latest
 * or month-end value leaves the change unavailable rather than comparing
 * against a neighbouring day. */
export function monthOverMonthChange(series: readonly ChartSeriesPoint[]): number | null {
  const last = series[series.length - 1];
  if (last === undefined) {
    return null;
  }
  const currentMonth = last[0].slice(0, 7);
  let reference: ChartSeriesPoint | undefined;
  for (const point of series) {
    if (point[0].slice(0, 7) < currentMonth) {
      reference = point;
    }
  }
  const latestValue = last[1];
  const referenceValue = reference?.[1] ?? null;
  if (latestValue === null || referenceValue === null || referenceValue === 0) {
    return null;
  }
  return (latestValue - referenceValue) / Math.abs(referenceValue);
}

/** Share of the total sitting in liquid account kinds, or null. Null when
 * any slice has no value in the selected currency: the share would
 * otherwise silently describe a subset of the household. */
export function liquidShare(
  slices: readonly AllocationSlice[],
  liquid: ReadonlySet<string>,
  currency: Currency,
): number | null {
  let total = 0;
  let liquidTotal = 0;
  for (const slice of slices) {
    const value = parseDecimal(currency === "EUR" ? slice.balance_eur : slice.balance_dkk);
    if (value === null) {
      return null;
    }
    total += value;
    if (liquid.has(slice.label)) {
      liquidTotal += value;
    }
  }
  return total > 0 ? liquidTotal / total : null;
}

/* ---- returns, benchmarks, fees (#206) ---- */

/** Chain daily return factors of ONE scope key into an index (base 100).
 *
 * Days with known valuations but no capital at risk carry the level
 * forward. A missing factor is otherwise unexplained: either a valuation or
 * flow lacks the selected conversion, or a positive balance has unknown
 * external cash flows. The series then stays unavailable for the rest of
 * the window.
 */
export function twrIndexSeries(
  points: readonly ReturnsPoint[],
  currency: Currency,
): ChartSeriesPoint[] {
  const series: ChartSeriesPoint[] = [];
  let level = 100;
  let unavailable = false;
  for (const point of points) {
    const factor = parseDecimal(
      currency === "EUR" ? point.return_factor_eur : point.return_factor_dkk,
    );
    const begin = parseDecimal(currency === "EUR" ? point.begin_mv_eur : point.begin_mv_dkk);
    const end = parseDecimal(currency === "EUR" ? point.end_mv_eur : point.end_mv_dkk);
    const onboarding =
      parseDecimal(
        currency === "EUR" ? (point.onboarding_eur ?? null) : (point.onboarding_dkk ?? null),
      ) ?? 0;
    const flow = parseDecimal(currency === "EUR" ? point.net_flow_eur : point.net_flow_dkk);
    if (
      factor === null &&
      (begin === null ||
        end === null ||
        flow === null ||
        (begin + onboarding + flow > 0 && end > 0))
    ) {
      unavailable = true;
    }
    if (unavailable) {
      series.push([point.as_of, null]);
      continue;
    }
    if (factor !== null) {
      level *= factor;
    }
    series.push([point.as_of, level]);
  }
  return series;
}

/** One TWR index line per scope key, labelled via the resolver. */
export function twrIndexByKey(
  points: readonly ReturnsPoint[],
  currency: Currency,
  labelFor: (scopeKey: string) => string = (scopeKey) => scopeKey,
): LabelledSeries[] {
  const byKey = new Map<string, ReturnsPoint[]>();
  for (const point of points) {
    const bucket = byKey.get(point.scope_key) ?? [];
    bucket.push(point);
    byKey.set(point.scope_key, bucket);
  }
  return [...byKey.entries()]
    .map(([scopeKey, keyPoints]) => ({
      label: labelFor(scopeKey),
      series: twrIndexSeries(keyPoints, currency),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Normalize a benchmark close series to an index (base 100 at first point).
 *
 * The benchmark stays in its native currency: the overlay compares growth
 * shapes, not absolute money. Currency effects are NOT removed.
 */
export function benchmarkIndexSeries(
  points: readonly { readonly as_of: string; readonly close: string }[],
): SeriesPoint[] {
  const first = points.length > 0 ? parseDecimal(points[0]?.close ?? null) : null;
  if (first === null || first === 0) {
    return [];
  }
  const series: SeriesPoint[] = [];
  for (const point of points) {
    const close = parseDecimal(point.close);
    if (close !== null) {
      series.push([point.as_of, (close / first) * 100]);
    }
  }
  return series;
}

export type ContributionGrowthPoint = {
  readonly date: string;
  readonly flowsCum: number;
  readonly growthCum: number | null;
};

/** Decompose a value change into cumulative external flows vs market growth.
 *
 * Per day: growth = end - begin - flow. Cumulative sums answer "how much of
 * the change since window start is money I added vs money the market made".
 */
export function contributionGrowthSeries(
  points: readonly ReturnsPoint[],
  currency: Currency,
): ContributionGrowthPoint[] {
  const series: ContributionGrowthPoint[] = [];
  let flowsCum = 0;
  let growthCum = 0;
  for (const point of points) {
    const begin = parseDecimal(currency === "EUR" ? point.begin_mv_eur : point.begin_mv_dkk);
    const end = parseDecimal(currency === "EUR" ? point.end_mv_eur : point.end_mv_dkk);
    const onboarding =
      parseDecimal(
        currency === "EUR" ? (point.onboarding_eur ?? null) : (point.onboarding_dkk ?? null),
      ) ?? 0;
    const flow = parseDecimal(currency === "EUR" ? point.net_flow_eur : point.net_flow_dkk) ?? 0;
    if (begin === null || end === null) {
      continue;
    }
    flowsCum += flow;
    if (point.is_pfa_handover) {
      series.push({ date: point.as_of, flowsCum, growthCum: null });
      continue;
    }
    growthCum += end - begin - onboarding - flow;
    series.push({ date: point.as_of, flowsCum, growthCum });
  }
  return series;
}

export type FeeDragRow = {
  readonly year: number;
  /** Null when any of the year's fees lacks a conversion. */
  readonly fees: number | null;
  /** Fees as a share of the average net worth that year; null without data. */
  readonly dragShare: number | null;
};

/** Aggregate per-account fee rows into yearly totals with a drag estimate. */
export function feeDragByYear(
  rows: readonly FeeYearRow[],
  netWorth: readonly NetWorthTotalPoint[],
  currency: Currency,
): FeeDragRow[] {
  const avgByYear = new Map<number, { sum: number; count: number }>();
  for (const point of netWorth) {
    const value = parseDecimal(currency === "EUR" ? point.balance_eur : point.balance_dkk);
    if (value === null) {
      continue;
    }
    const year = Number(point.as_of.slice(0, 4));
    const bucket = avgByYear.get(year) ?? { sum: 0, count: 0 };
    bucket.sum += value;
    bucket.count += 1;
    avgByYear.set(year, bucket);
  }

  // A null fee is an unconverted fee, not a zero fee.
  const feesByYear = new Map<number, number | null>();
  for (const row of rows) {
    const fee = parseDecimal(currency === "EUR" ? row.fees_eur : row.fees_dkk);
    const sum = feesByYear.has(row.year) ? (feesByYear.get(row.year) ?? null) : 0;
    feesByYear.set(row.year, addKnown(sum, fee));
  }

  return [...feesByYear.entries()]
    .map(([year, fees]) => {
      const avg = avgByYear.get(year);
      return {
        year,
        fees,
        dragShare:
          fees !== null && avg !== undefined && avg.count > 0 ? fees / (avg.sum / avg.count) : null,
      };
    })
    .sort((a, b) => a.year - b.year);
}
