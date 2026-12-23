/** Chart-series transforms from validated API payloads to ECharts inputs. */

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
  readonly monthDelta: number | null;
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
      monthDelta: comparisonBalance === null ? null : balance - comparisonBalance,
    });
  }
  return results;
}

/** Build one current and prior-month observation per account for demo data. */
export function accountOverviewSnapshots(
  points: readonly NetWorthPoint[],
): AccountOverviewSnapshot[] {
  const byAccount = new Map<string, NetWorthPoint[]>();
  for (const point of points) {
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
    const targetDate = calendarMonthsAgo(latest.as_of, 1);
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

/** Build [date, value] pairs for one currency leg of the net-worth series. */
export function netWorthSeries(
  points: readonly NetWorthTotalPoint[],
  currency: Currency,
): SeriesPoint[] {
  const series: SeriesPoint[] = [];
  for (const point of points) {
    const value = parseDecimal(currency === "EUR" ? point.balance_eur : point.balance_dkk);
    if (value !== null) {
      series.push([point.as_of, value]);
    }
  }
  return series;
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

export const OTHER_ALLOCATION_LABEL = "Other";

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
    name: OTHER_ALLOCATION_LABEL,
    value: tail.reduce((sum, datum) => sum + datum.value, 0),
    share: shares.every((share) => share !== null)
      ? shares.reduce<number>((sum, share) => sum + share, 0)
      : null,
    color: colorAt(palette.length - 1),
  };
  return [...head, other];
}

export type MonthlyCashflow = {
  readonly month: string;
  readonly inflow: number;
  readonly outflow: number;
  readonly net: number;
};

/** Aggregate account-day cashflow points into calendar months in one currency leg. */
export function monthlyCashflow(
  points: readonly CashflowPoint[],
  currency: Currency,
): MonthlyCashflow[] {
  const byMonth = new Map<string, { inflow: number; outflow: number; net: number }>();
  for (const point of points) {
    const month = point.as_of.slice(0, 7);
    const bucket = byMonth.get(month) ?? { inflow: 0, outflow: 0, net: 0 };
    const eur = currency === "EUR";
    bucket.inflow += parseDecimal(eur ? point.inflow_eur : point.inflow_dkk) ?? 0;
    bucket.outflow += parseDecimal(eur ? point.outflow_eur : point.outflow_dkk) ?? 0;
    bucket.net += parseDecimal(eur ? point.net_eur : point.net_dkk) ?? 0;
    byMonth.set(month, bucket);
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

/** Running-peak drawdown per date: 0 at peaks, negative while under water. */
export function drawdownSeries(series: readonly SeriesPoint[]): SeriesPoint[] {
  const result: SeriesPoint[] = [];
  let peak = Number.NEGATIVE_INFINITY;
  for (const [date, value] of series) {
    peak = Math.max(peak, value);
    result.push([date, peak > 0 ? value / peak - 1 : 0]);
  }
  return result;
}

/** Deepest drawdown of a series (most negative value), or null when empty. */
export function maxDrawdown(series: readonly SeriesPoint[]): number | null {
  const drawdowns = drawdownSeries(series);
  if (drawdowns.length === 0) {
    return null;
  }
  return drawdowns.reduce((deepest, [, value]) => Math.min(deepest, value), 0);
}

export type SavingsRatePoint = {
  readonly month: string;
  readonly rate: number | null;
};

/** Rolling savings rate per month: (Σ inflow − Σ outflow) / Σ inflow over the
 * trailing `windowMonths` calendar months; null when the window has no inflow. */
export function savingsRateSeries(
  months: readonly MonthlyCashflow[],
  windowMonths: number,
): SavingsRatePoint[] {
  return months.map((entry, index) => {
    const window = months.slice(Math.max(0, index - windowMonths + 1), index + 1);
    const inflow = window.reduce((sum, item) => sum + item.inflow, 0);
    const outflow = window.reduce((sum, item) => sum + item.outflow, 0);
    return { month: entry.month, rate: inflow > 0 ? (inflow - outflow) / inflow : null };
  });
}

export type LabelledSeries = {
  readonly label: string;
  readonly series: ChartSeriesPoint[];
};

function balance(point: NetWorthPoint, currency: Currency): number | null {
  return parseDecimal(currency === "EUR" ? point.balance_eur : point.balance_dkk);
}

function balancesByAccountAndDate(
  points: readonly NetWorthPoint[],
  currency: Currency,
): Map<string, Map<string, number>> {
  const byAccount = new Map<string, Map<string, number>>();
  for (const point of points) {
    const value = balance(point, currency);
    if (value === null) {
      continue;
    }
    const dates = byAccount.get(point.account_id) ?? new Map<string, number>();
    dates.set(point.as_of, value);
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

/** One series per account (labelled with the masked account name). */
export function perAccountSeries(
  points: readonly NetWorthPoint[],
  accounts: readonly AccountSummary[],
  currency: Currency,
): LabelledSeries[] {
  const byAccount = balancesByAccountAndDate(points, currency);
  return [...byAccount.entries()]
    .map(([accountId, dates]) => ({
      label: accountLabel(accounts, accountId),
      series: [...dates.entries()].sort(([a], [b]) => a.localeCompare(b)) as SeriesPoint[],
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** One series per account kind (balances summed within each kind). */
export function perKindSeries(
  points: readonly NetWorthPoint[],
  accounts: readonly AccountSummary[],
  currency: Currency,
): LabelledSeries[] {
  const byKind = new Map<string, Map<string, number>>();
  for (const point of points) {
    const value = balance(point, currency);
    if (value === null) {
      continue;
    }
    const kind = accountKind(accounts, point.account_id);
    const dates = byKind.get(kind) ?? new Map<string, number>();
    dates.set(point.as_of, (dates.get(point.as_of) ?? 0) + value);
    byKind.set(kind, dates);
  }
  return [...byKind.entries()]
    .map(([kind, dates]) => ({
      label: kind,
      series: [...dates.entries()].sort(([a], [b]) => a.localeCompare(b)) as SeriesPoint[],
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export type KindWeightHistory = {
  readonly dates: string[];
  readonly kinds: string[];
  /** weights[kindIndex][dateIndex], each column summing to 1 (or 0 when the
   * household total for that day is not positive). */
  readonly weights: number[][];
};

/** Share of each account kind in total net worth, per date. */
export function kindWeightHistory(
  points: readonly NetWorthPoint[],
  accounts: readonly AccountSummary[],
  currency: Currency,
): KindWeightHistory {
  const series = perKindSeries(points, accounts, currency);
  const dates = [...new Set(points.map((point) => point.as_of))].sort((a, b) => a.localeCompare(b));
  const kinds = series.map((entry) => entry.label);
  const valueByKindDate = series.map((entry) => new Map(entry.series));
  const weights = kinds.map(() => new Array<number>(dates.length).fill(0));
  dates.forEach((date, dateIndex) => {
    const values = valueByKindDate.map((byDate) => byDate.get(date) ?? 0);
    const total = values.reduce((sum, value) => sum + value, 0);
    if (total > 0) {
      values.forEach((value, kindIndex) => {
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
  readonly current: number;
  readonly target: number;
  readonly drift: number;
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
  return kinds.map((kind) => {
    const kindIndex = history.kinds.indexOf(kind);
    const current = kindIndex >= 0 ? (history.weights[kindIndex]?.[lastIndex] ?? 0) : 0;
    const target = targets[kind] ?? 0;
    return { kind, current, target, drift: current - target };
  });
}

/** Latest value versus the last point of the previous calendar month, or null. */
export function monthOverMonthChange(series: readonly SeriesPoint[]): number | null {
  const last = series[series.length - 1];
  if (last === undefined) {
    return null;
  }
  const currentMonth = last[0].slice(0, 7);
  let reference: SeriesPoint | undefined;
  for (const point of series) {
    if (point[0].slice(0, 7) < currentMonth) {
      reference = point;
    }
  }
  if (reference === undefined || reference[1] === 0) {
    return null;
  }
  return (last[1] - reference[1]) / Math.abs(reference[1]);
}

/** Share of the total sitting in liquid account kinds, or null. */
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
      continue;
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
 * Days without capital at risk carry the level forward. If a positive
 * balance has no factor, external cash flows are unknown and the series
 * stays unavailable for the rest of the window.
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
    const flow = parseDecimal(currency === "EUR" ? point.net_flow_eur : point.net_flow_dkk);
    if (
      factor === null &&
      begin !== null &&
      end !== null &&
      flow !== null &&
      begin + flow > 0 &&
      end > 0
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
    const flow = parseDecimal(currency === "EUR" ? point.net_flow_eur : point.net_flow_dkk) ?? 0;
    if (begin === null || end === null) {
      continue;
    }
    flowsCum += flow;
    if (point.is_pfa_handover) {
      series.push({ date: point.as_of, flowsCum, growthCum: null });
      continue;
    }
    growthCum += end - begin - flow;
    series.push({ date: point.as_of, flowsCum, growthCum });
  }
  return series;
}

export type FeeDragRow = {
  readonly year: number;
  readonly fees: number;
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

  const feesByYear = new Map<number, number>();
  for (const row of rows) {
    const fee = parseDecimal(currency === "EUR" ? row.fees_eur : row.fees_dkk) ?? 0;
    feesByYear.set(row.year, (feesByYear.get(row.year) ?? 0) + fee);
  }

  return [...feesByYear.entries()]
    .map(([year, fees]) => {
      const avg = avgByYear.get(year);
      return {
        year,
        fees,
        dragShare: avg !== undefined && avg.count > 0 ? fees / (avg.sum / avg.count) : null,
      };
    })
    .sort((a, b) => a.year - b.year);
}
