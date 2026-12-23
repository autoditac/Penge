/** Performance dashboard v2 (#204, #206).
 *
 * v1: range-selectable net-worth trend with drawdown shading, rolling
 * savings rate, allocation drift vs configured targets, and per-account /
 * per-asset-class drill-down. v2 adds the returns-engine views (#205):
 * TWR index lines per account/asset class with benchmark overlay, MWR/TWR
 * summary cards, contribution-vs-growth decomposition, and fee drag.
 */

import { useMemo, useState } from "react";

import { requireCompleteTotals } from "../api/client";
import {
  useAccounts,
  useAllNetWorthByAccount,
  useAllocation,
  useBenchmarkDaily,
  useBenchmarks,
  useCashflowDaily,
  useFees,
  useNetWorthTotal,
  useReturnsDaily,
  useReturnsSummary,
} from "../api/queries";
import { EChart } from "../components/EChart";
import type { EChartOption } from "../components/EChart";
import {
  EmptyState,
  ErrorState,
  KpiCard,
  LoadingState,
  PageHeader,
  Panel,
  SegmentedControl,
  TableScroll,
} from "../components/primitives";
import { TimeframeSelector } from "../components/TimeframeSelector";
import { liquidKinds, targetWeightsByKind } from "../config/targets";
import { useDisplayCurrency } from "../displayCurrency";
import { formatCompact, formatMoney, formatShare, isoDaysAgo, parseDecimal } from "../money";
import type { Currency } from "../money";
import { chartPalette, chartTextColor } from "../theme";
import { describeTimeframe, presetTimeframe, timeframeToday } from "../timeframe";
import type { Timeframe, TimeframePreset } from "../timeframe";
import {
  allocationDrift,
  benchmarkIndexSeries,
  contributionGrowthSeries,
  drawdownSeries,
  feeDragByYear,
  kindWeightHistory,
  latestNetWorth,
  liquidShare,
  maxDrawdown,
  monthOverMonthChange,
  monthlyCashflow,
  netWorthSeries,
  perAccountSeries,
  perKindSeries,
  savingsRateSeries,
  twrIndexByKey,
} from "../transforms";
import type { LabelledSeries } from "../transforms";

const timeframePresets: readonly TimeframePreset[] = [
  "this-month",
  "last-month",
  "this-year",
  "last-12-months",
  "all",
];

/** Series request bounded by the selected timeframe. */
function timeframeParams(timeframe: Timeframe): {
  readonly since: string;
  readonly until: string;
  readonly limit: number;
} {
  return { since: timeframe.since, until: timeframe.until, limit: 10000 };
}

export function PerformancePage(): React.JSX.Element {
  const [timeframe, setTimeframe] = useState<Timeframe>(() =>
    presetTimeframe("last-12-months", timeframeToday()),
  );

  return (
    <>
      <PageHeader
        title="Performance"
        description="Net-worth development, time- and money-weighted returns, benchmark comparison, savings rate, and fee drag from the analytics marts (ADR-0039)."
      />
      <KpiHeader />
      <section aria-label="Timeframe">
        <TimeframeSelector
          value={timeframe}
          presets={timeframePresets}
          onChange={setTimeframe}
          ariaLabel="Performance timeframe"
        />
      </section>
      <TrendSection timeframe={timeframe} />
      <ReturnsSection timeframe={timeframe} />
      <ContributionSection timeframe={timeframe} />
      <FeeDragSection />
      <SavingsRateSection />
      <DriftSection timeframe={timeframe} />
      <DrilldownSection timeframe={timeframe} />
    </>
  );
}

function KpiHeader(): React.JSX.Element {
  const currency = useDisplayCurrency();
  const params = useMemo(
    () => ({ since: isoDaysAgo(365), limit: 1000, ...requireCompleteTotals(currency) }),
    [currency],
  );
  const netWorth = useNetWorthTotal(params);
  const allocation = useAllocation("kind");

  if (netWorth.isPending || allocation.isPending) {
    return <LoadingState label="key figures" />;
  }
  if (netWorth.isError) {
    return (
      <ErrorState
        label="key figures"
        error={netWorth.error}
        onRetry={() => {
          void netWorth.refetch();
        }}
      />
    );
  }
  if (allocation.isError) {
    return (
      <ErrorState
        label="key figures"
        error={allocation.error}
        onRetry={() => {
          void allocation.refetch();
        }}
      />
    );
  }

  const points = netWorth.data.points;
  const latest = latestNetWorth(points);
  const liquid = liquidShare(allocation.data.slices, liquidKinds, currency);
  const latestBalance =
    latest === null
      ? null
      : parseDecimal(currency === "EUR" ? latest.balance_eur : latest.balance_dkk);
  // An incomplete latest day has no total to compare.
  const momChange =
    latestBalance === null ? null : monthOverMonthChange(netWorthSeries(points, currency));

  return (
    <section aria-label="Key figures">
      <KpiCard label="Net worth" tone="good">
        {formatMoney(latestBalance, currency)}
      </KpiCard>
      <KpiCard
        label="Month over month"
        tone={momChange !== null && momChange < 0 ? "watch" : "good"}
        detail={`vs. previous month end, ${currency}`}
      >
        {formatShare(momChange)}
      </KpiCard>
      <KpiCard
        label="Liquid share"
        tone={liquid !== null && liquid < 0.1 ? "watch" : "info"}
        detail={`checking + savings + investment, ${currency}`}
      >
        {formatShare(liquid)}
      </KpiCard>
    </section>
  );
}

function TrendSection({ timeframe }: { readonly timeframe: Timeframe }): React.JSX.Element {
  const currency = useDisplayCurrency();
  const params = useMemo(
    () => ({ ...timeframeParams(timeframe), ...requireCompleteTotals(currency) }),
    [timeframe, currency],
  );
  const netWorth = useNetWorthTotal(params);

  if (netWorth.isPending) {
    return <LoadingState label="net-worth history" />;
  }
  if (netWorth.isError) {
    return (
      <ErrorState
        label="net-worth history"
        error={netWorth.error}
        onRetry={() => {
          void netWorth.refetch();
        }}
      />
    );
  }
  if (netWorth.data.points.length === 0) {
    return <EmptyState label="net-worth history" />;
  }

  const series = netWorthSeries(netWorth.data.points, currency);
  // Incomplete days stay in the line as gaps rather than being bridged.
  const chartSeries = netWorth.data.points.map((point) => [
    point.as_of,
    parseDecimal(currency === "EUR" ? point.balance_eur : point.balance_dkk),
  ]);
  const drawdown = drawdownSeries(series);
  const deepest = maxDrawdown(series);
  const textColor = chartTextColor();

  const option: EChartOption = {
    color: [...chartPalette()],
    tooltip: { trigger: "axis" },
    legend: { top: 0, textStyle: { color: textColor } },
    axisPointer: { link: [{ xAxisIndex: "all" }] },
    grid: [
      { left: 70, right: 24, top: 44, height: 216 },
      { left: 70, right: 24, top: 300, height: 80 },
    ],
    xAxis: [
      { type: "time", gridIndex: 0, axisLabel: { show: false } },
      { type: "time", gridIndex: 1, axisLabel: { color: textColor } },
    ],
    yAxis: [
      {
        type: "value",
        gridIndex: 0,
        scale: true,
        axisLabel: { color: textColor, formatter: (value: number) => formatCompact(value) },
        splitLine: { lineStyle: { opacity: 0.15 } },
      },
      {
        type: "value",
        gridIndex: 1,
        max: 0,
        splitNumber: 3,
        axisLabel: {
          color: textColor,
          formatter: (value: number) => `${(value * 100).toFixed(1)}%`,
        },
        splitLine: { show: false },
      },
    ],
    dataZoom: [
      { type: "inside", xAxisIndex: [0, 1], throttle: 50 },
      { type: "slider", xAxisIndex: [0, 1], height: 24, bottom: 12 },
    ],
    series: [
      {
        name: `Net worth (${currency})`,
        type: "line",
        xAxisIndex: 0,
        yAxisIndex: 0,
        showSymbol: false,
        connectNulls: false,
        data: chartSeries,
        areaStyle: { opacity: 0.06 },
        tooltip: {
          valueFormatter: (value) =>
            formatMoney(value === null || value === undefined ? null : Number(value), currency),
        },
      },
      {
        name: `Drawdown (${currency})`,
        type: "line",
        xAxisIndex: 1,
        yAxisIndex: 1,
        showSymbol: false,
        color: "#e5484d",
        data: drawdown.map((point) => [...point]),
        areaStyle: { opacity: 0.25 },
        tooltip: { valueFormatter: (value) => formatShare(Number(value)) },
      },
    ],
  };

  return (
    <Panel
      eyebrow={`Trend — ${describeTimeframe(timeframe)}`}
      title="Net-worth development"
      actions={
        <div className="panelActions">
          <KpiCard
            label="Max drawdown"
            tone={deepest !== null && deepest < -0.1 ? "watch" : "info"}
            detail={`${currency} series, from running peak`}
          >
            {formatShare(deepest)}
          </KpiCard>
        </div>
      }
    >
      <EChart
        option={option}
        height={460}
        ariaLabel={`Zoomable net worth trend in ${currency} with drawdown shading`}
      />
    </Panel>
  );
}

const savingsRateWindowMonths = 3;

function SavingsRateSection(): React.JSX.Element {
  const currency = useDisplayCurrency();
  const params = useMemo(() => ({ since: isoDaysAgo(730), limit: 10000 }), []);
  const cashflow = useCashflowDaily(params);

  if (cashflow.isPending) {
    return <LoadingState label="cashflow" />;
  }
  if (cashflow.isError) {
    return (
      <ErrorState
        label="cashflow"
        error={cashflow.error}
        onRetry={() => {
          void cashflow.refetch();
        }}
      />
    );
  }

  const months = monthlyCashflow(cashflow.data.points, currency);
  if (months.length === 0) {
    return <EmptyState label="cashflow" />;
  }

  const rates = savingsRateSeries(months, savingsRateWindowMonths);
  const latestRate = rates[rates.length - 1];
  const textColor = chartTextColor();

  const option: EChartOption = {
    color: [...chartPalette()],
    tooltip: { trigger: "axis" },
    legend: { top: 0, textStyle: { color: textColor } },
    grid: { left: 70, right: 70, top: 44, bottom: 36 },
    xAxis: {
      type: "category",
      data: months.map((month) => month.month),
      axisLabel: { color: textColor },
    },
    yAxis: [
      {
        type: "value",
        axisLabel: { color: textColor, formatter: (value: number) => formatCompact(value) },
        splitLine: { lineStyle: { opacity: 0.15 } },
      },
      {
        type: "value",
        axisLabel: {
          color: textColor,
          formatter: (value: number) => `${Math.round(value * 100)}%`,
        },
        splitLine: { show: false },
      },
    ],
    series: [
      { name: `Inflow (${currency})`, type: "bar", data: months.map((month) => month.inflow) },
      {
        name: `Outflow (${currency})`,
        type: "bar",
        data: months.map((month) => (month.outflow === null ? null : -month.outflow)),
      },
      {
        name: `Savings rate (${savingsRateWindowMonths}M rolling)`,
        type: "line",
        yAxisIndex: 1,
        showSymbol: false,
        connectNulls: false,
        data: rates.map((entry) => entry.rate),
        tooltip: { valueFormatter: (value) => formatShare(value === null ? null : Number(value)) },
      },
    ],
  };

  return (
    <Panel
      eyebrow="Savings rate — last 24 months"
      title={`Monthly in/out and rolling savings rate (${currency})`}
      actions={
        latestRate !== undefined ? (
          <KpiCard
            label={`Rate ${latestRate.month}`}
            tone={latestRate.rate !== null && latestRate.rate < 0 ? "watch" : "good"}
            detail={`${savingsRateWindowMonths}-month rolling window`}
          >
            {formatShare(latestRate.rate)}
          </KpiCard>
        ) : null
      }
    >
      <EChart
        option={option}
        height={300}
        ariaLabel={`Monthly cashflow bars and rolling savings rate in ${currency}`}
      />
      <p className="footnote">
        Months with a flow that has no {currency} conversion are left blank, and the rolling rate is
        unavailable for windows that include them.
      </p>
    </Panel>
  );
}

function DriftSection({ timeframe }: { readonly timeframe: Timeframe }): React.JSX.Element {
  const currency = useDisplayCurrency();
  const params = useMemo(() => timeframeParams(timeframe), [timeframe]);
  const netWorth = useAllNetWorthByAccount(params);
  const accounts = useAccounts();

  if (netWorth.isPending || accounts.isPending) {
    return <LoadingState label="allocation history" />;
  }
  if (netWorth.isError) {
    return (
      <ErrorState
        label="allocation history"
        error={netWorth.error}
        onRetry={() => {
          void netWorth.refetch();
        }}
      />
    );
  }
  if (accounts.isError) {
    return (
      <ErrorState
        label="allocation history"
        error={accounts.error}
        onRetry={() => {
          void accounts.refetch();
        }}
      />
    );
  }
  if (netWorth.data.points.length === 0) {
    return <EmptyState label="allocation history" />;
  }

  const history = kindWeightHistory(netWorth.data.points, accounts.data, currency);
  const drift = allocationDrift(history, targetWeightsByKind);
  const textColor = chartTextColor();

  const option: EChartOption = {
    color: [...chartPalette()],
    tooltip: {
      trigger: "axis",
      valueFormatter: (value) =>
        formatShare(value === null || value === undefined ? null : Number(value)),
    },
    legend: { top: 0, textStyle: { color: textColor } },
    grid: { left: 56, right: 24, top: 44, bottom: 36 },
    xAxis: {
      type: "category",
      boundaryGap: false,
      data: [...history.dates],
      axisLabel: { color: textColor },
    },
    yAxis: {
      type: "value",
      min: 0,
      max: 1,
      axisLabel: { color: textColor, formatter: (value: number) => `${Math.round(value * 100)}%` },
      splitLine: { lineStyle: { opacity: 0.15 } },
    },
    series: history.kinds.map((kind, index) => ({
      name: kind,
      type: "line",
      stack: "weights",
      showSymbol: false,
      sampling: "lttb",
      areaStyle: { opacity: 0.35 },
      lineStyle: { width: 1 },
      data: [...(history.weights[index] ?? [])],
    })),
  };

  return (
    <Panel
      eyebrow={`Allocation drift — ${describeTimeframe(timeframe)}, ${currency}`}
      title="Asset-class weights over time"
    >
      <EChart
        option={option}
        height={260}
        ariaLabel={`Asset-class weights over time, ${currency}`}
      />
      <TableScroll>
        <table className="dataTable">
          <thead>
            <tr>
              <th scope="col">Asset kind</th>
              <th scope="col" className="num">
                Current
              </th>
              <th scope="col" className="num">
                Target
              </th>
              <th scope="col" className="num">
                Drift
              </th>
            </tr>
          </thead>
          <tbody>
            {drift.map((entry) => (
              <tr key={entry.kind}>
                <td>{entry.kind}</td>
                <td className="num">{formatShare(entry.current)}</td>
                <td className="num">{formatShare(entry.target)}</td>
                <td className="num">{formatShare(entry.drift)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      <p className="footnote">
        Targets are documented planning defaults (<code>src/config/targets.ts</code>), not a
        persisted household setting yet.
      </p>
    </Panel>
  );
}

type DrilldownMode = "account" | "kind";

function DrilldownSection({ timeframe }: { readonly timeframe: Timeframe }): React.JSX.Element {
  const currency = useDisplayCurrency();
  const [mode, setMode] = useState<DrilldownMode>("kind");
  const params = useMemo(() => timeframeParams(timeframe), [timeframe]);
  const netWorth = useAllNetWorthByAccount(params);
  const accounts = useAccounts();

  return (
    <Panel
      eyebrow={`Drill-down — ${describeTimeframe(timeframe)}, ${currency}`}
      title="Per-account and per-asset-class balances"
      actions={
        <SegmentedControl
          options={[
            { value: "kind", label: "Asset class" },
            { value: "account", label: "Accounts" },
          ]}
          value={mode}
          onChange={setMode}
          ariaLabel="Drill-down dimension"
        />
      }
    >
      <DrilldownBody mode={mode} netWorth={netWorth} accounts={accounts} currency={currency} />
    </Panel>
  );
}

function DrilldownBody({
  mode,
  netWorth,
  accounts,
  currency,
}: {
  readonly mode: DrilldownMode;
  readonly netWorth: ReturnType<typeof useAllNetWorthByAccount>;
  readonly accounts: ReturnType<typeof useAccounts>;
  readonly currency: Currency;
}): React.JSX.Element {
  if (netWorth.isPending || accounts.isPending) {
    return <LoadingState label="account balances" />;
  }
  if (netWorth.isError) {
    return (
      <ErrorState
        label="account balances"
        error={netWorth.error}
        onRetry={() => {
          void netWorth.refetch();
        }}
      />
    );
  }
  if (accounts.isError) {
    return (
      <ErrorState
        label="account balances"
        error={accounts.error}
        onRetry={() => {
          void accounts.refetch();
        }}
      />
    );
  }
  if (netWorth.data.points.length === 0) {
    return <EmptyState label="account balances" />;
  }

  const series: LabelledSeries[] =
    mode === "account"
      ? perAccountSeries(netWorth.data.points, accounts.data, currency)
      : perKindSeries(netWorth.data.points, accounts.data, currency);
  const latestTotals = series
    .map((entry) => ({
      label: entry.label,
      latest: entry.series[entry.series.length - 1]?.[1] ?? null,
    }))
    .sort((a, b) => (b.latest ?? 0) - (a.latest ?? 0));
  const textColor = chartTextColor();

  const option: EChartOption = {
    color: [...chartPalette()],
    tooltip: { trigger: "axis" },
    legend: { top: 0, textStyle: { color: textColor } },
    grid: { left: 70, right: 24, top: 44, bottom: 36 },
    xAxis: { type: "time", axisLabel: { color: textColor } },
    yAxis: {
      type: "value",
      scale: true,
      axisLabel: { color: textColor, formatter: (value: number) => formatCompact(value) },
      splitLine: { lineStyle: { opacity: 0.15 } },
    },
    series: series.map((entry) => ({
      name: entry.label,
      type: "line",
      showSymbol: false,
      sampling: "lttb",
      data: entry.series.map((point) => [...point]),
    })),
  };

  return (
    <>
      <EChart
        option={option}
        height={260}
        ariaLabel={`Balances over time by ${mode === "account" ? "account" : "asset class"}, ${currency}`}
      />
      <TableScroll>
        <table className="dataTable">
          <thead>
            <tr>
              <th scope="col">{mode === "account" ? "Account" : "Asset kind"}</th>
              <th scope="col" className="num">
                Latest ({currency})
              </th>
            </tr>
          </thead>
          <tbody>
            {latestTotals.map((entry) => (
              <tr key={entry.label}>
                <td>{entry.label}</td>
                <td className="num">
                  {entry.latest !== null ? formatMoney(entry.latest, currency) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </>
  );
}

/* ---- v2 sections (#206) ---- */

type ReturnsScopeMode = "asset_class" | "account";

function ReturnsSection({ timeframe }: { readonly timeframe: Timeframe }): React.JSX.Element {
  const currency = useDisplayCurrency();
  const [scope, setScope] = useState<ReturnsScopeMode>("asset_class");
  const [benchmarkId, setBenchmarkId] = useState<string | null>(null);
  const dailyParams = useMemo(() => ({ ...timeframeParams(timeframe), scope }), [timeframe, scope]);
  const summaryParams = useMemo(
    () => ({ since: timeframe.since, until: timeframe.until, scope: "household" as const }),
    [timeframe],
  );
  const benchmarkParams = useMemo(() => timeframeParams(timeframe), [timeframe]);

  const returns = useReturnsDaily(dailyParams);
  const summary = useReturnsSummary(summaryParams);
  const accounts = useAccounts();
  const benchmarks = useBenchmarks();
  const benchmark = useBenchmarkDaily(benchmarkId, benchmarkParams);

  return (
    <Panel
      eyebrow={`Returns — ${describeTimeframe(timeframe)}, ${currency}`}
      title="Time-weighted return (index, start = 100)"
      actions={
        <div className="panelActions">
          <SegmentedControl
            options={[
              { value: "asset_class", label: "Asset class" },
              { value: "account", label: "Accounts" },
            ]}
            value={scope}
            onChange={setScope}
            ariaLabel="Returns scope"
          />
          <BenchmarkPicker
            benchmarks={benchmarks.data ?? []}
            selected={benchmarkId}
            onSelect={setBenchmarkId}
          />
        </div>
      }
    >
      <HouseholdSummaryCards summary={summary} currency={currency} />
      <ReturnsChart
        returns={returns}
        accounts={accounts}
        currency={currency}
        scope={scope}
        benchmark={benchmarkId !== null ? benchmark : null}
        benchmarkName={
          benchmarks.data?.find((entry) => entry.instrument_id === benchmarkId)?.name ?? "Benchmark"
        }
      />
      <p className="footnote">
        TWR per ADR-0039: daily factors chain-linked, external flows removed at start-of-day.
        Benchmark lines are price indexes in the instrument&apos;s native currency — growth shape
        comparison only, currency effects are not removed.
      </p>
    </Panel>
  );
}

function BenchmarkPicker({
  benchmarks,
  selected,
  onSelect,
}: {
  readonly benchmarks: readonly { instrument_id: string; name: string }[];
  readonly selected: string | null;
  readonly onSelect: (id: string | null) => void;
}): React.JSX.Element | null {
  if (benchmarks.length === 0) {
    return null;
  }
  return (
    <label className="fieldLabel">
      <span>Benchmark</span>
      <select
        value={selected ?? ""}
        onChange={(event) => {
          onSelect(event.target.value === "" ? null : event.target.value);
        }}
      >
        <option value="">none</option>
        {benchmarks.map((entry) => (
          <option key={entry.instrument_id} value={entry.instrument_id}>
            {entry.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function HouseholdSummaryCards({
  summary,
  currency,
}: {
  readonly summary: ReturnType<typeof useReturnsSummary>;
  readonly currency: Currency;
}): React.JSX.Element | null {
  if (summary.isPending || summary.isError) {
    return null; // cards are an enhancement; the chart carries its own states
  }
  const household = summary.data.entries.find((entry) => entry.scope_key === "household");
  if (household === undefined) {
    return null;
  }
  const leg = currency === "EUR" ? household.eur : household.dkk;
  const twr = parseDecimal(leg.cumulative_return);
  return (
    <div aria-label="Household return summary">
      <KpiCard
        label={`TWR (${currency})`}
        tone={twr !== null && twr < 0 ? "watch" : "good"}
        detail={leg.error ?? `${String(household.days)} day window`}
      >
        {formatShare(twr)}
      </KpiCard>
      <KpiCard label="TWR annualized" tone="info" detail={`${currency}, windows ≥ 30 days only`}>
        {formatShare(leg.annualized_return)}
      </KpiCard>
      <KpiCard label="MWR / XIRR" tone="info" detail={`${currency}, money-weighted, annualized`}>
        {formatShare(leg.mwr_annualized)}
      </KpiCard>
    </div>
  );
}

function ReturnsChart({
  returns,
  accounts,
  currency,
  scope,
  benchmark,
  benchmarkName,
}: {
  readonly returns: ReturnType<typeof useReturnsDaily>;
  readonly accounts: ReturnType<typeof useAccounts>;
  readonly currency: Currency;
  readonly scope: ReturnsScopeMode;
  readonly benchmark: ReturnType<typeof useBenchmarkDaily> | null;
  readonly benchmarkName: string;
}): React.JSX.Element {
  if (returns.isPending || accounts.isPending) {
    return <LoadingState label="returns" />;
  }
  if (returns.isError) {
    return (
      <ErrorState
        label="returns"
        error={returns.error}
        onRetry={() => {
          void returns.refetch();
        }}
      />
    );
  }
  if (accounts.isError) {
    return (
      <ErrorState
        label="returns"
        error={accounts.error}
        onRetry={() => {
          void accounts.refetch();
        }}
      />
    );
  }
  if (returns.data.points.length === 0) {
    return <EmptyState label="returns" />;
  }

  const labelFor =
    scope === "account"
      ? (scopeKey: string): string =>
          accounts.data.find((account) => account.account_id === scopeKey)?.name ?? scopeKey
      : (scopeKey: string): string => scopeKey;
  const lines = twrIndexByKey(returns.data.points, currency, labelFor);
  const textColor = chartTextColor();

  const series: EChartOption["series"] = lines.map((entry) => ({
    name: entry.label,
    type: "line" as const,
    showSymbol: false,
    sampling: "lttb" as const,
    data: entry.series.map((point) => [...point]),
  }));
  if (benchmark !== null && benchmark.isSuccess && benchmark.data.points.length > 0) {
    series.push({
      name: `${benchmarkName} (price index)`,
      type: "line" as const,
      showSymbol: false,
      sampling: "lttb" as const,
      lineStyle: { type: "dashed" as const, width: 2 },
      color: "#8e8e93",
      data: benchmarkIndexSeries(benchmark.data.points).map((point) => [...point]),
    });
  }

  const option: EChartOption = {
    color: [...chartPalette()],
    tooltip: {
      trigger: "axis",
      valueFormatter: (value) => (typeof value === "number" ? value.toFixed(2) : String(value)),
    },
    legend: { top: 0, textStyle: { color: textColor } },
    grid: { left: 56, right: 24, top: 44, bottom: 36 },
    xAxis: { type: "time", axisLabel: { color: textColor } },
    yAxis: {
      type: "value",
      scale: true,
      axisLabel: { color: textColor },
      splitLine: { lineStyle: { opacity: 0.15 } },
    },
    series,
  };

  return (
    <>
      <EChart
        option={option}
        height={320}
        ariaLabel={`Time-weighted return index per ${scope === "account" ? "account" : "asset class"}, ${currency}, with optional benchmark overlay`}
      />
    </>
  );
}

function ContributionSection({ timeframe }: { readonly timeframe: Timeframe }): React.JSX.Element {
  const currency = useDisplayCurrency();
  const params = useMemo(
    () => ({ ...timeframeParams(timeframe), scope: "household" as const }),
    [timeframe],
  );
  const returns = useReturnsDaily(params);

  if (returns.isPending) {
    return <LoadingState label="contribution decomposition" />;
  }
  if (returns.isError) {
    return (
      <ErrorState
        label="contribution decomposition"
        error={returns.error}
        onRetry={() => {
          void returns.refetch();
        }}
      />
    );
  }

  const decomposition = contributionGrowthSeries(returns.data.points, currency);
  if (decomposition.length === 0) {
    return <EmptyState label="contribution decomposition" />;
  }
  const latest = decomposition[decomposition.length - 1];
  const textColor = chartTextColor();

  const option: EChartOption = {
    color: [...chartPalette()],
    tooltip: { trigger: "axis", valueFormatter: (value) => formatCompact(Number(value)) },
    legend: { top: 0, textStyle: { color: textColor } },
    grid: { left: 70, right: 24, top: 44, bottom: 36 },
    xAxis: { type: "time", axisLabel: { color: textColor } },
    yAxis: {
      type: "value",
      axisLabel: { color: textColor, formatter: (value: number) => formatCompact(value) },
      splitLine: { lineStyle: { opacity: 0.15 } },
    },
    series: [
      {
        name: "Contributions (cum.)",
        type: "line",
        showSymbol: false,
        areaStyle: { opacity: 0.12 },
        data: decomposition.map((point) => [point.date, point.flowsCum]),
      },
      {
        name: "Market growth (cum.)",
        type: "line",
        showSymbol: false,
        areaStyle: { opacity: 0.12 },
        data: decomposition.map((point) => [point.date, point.growthCum]),
      },
    ],
  };

  return (
    <Panel
      eyebrow={`Contribution vs growth — ${describeTimeframe(timeframe)}, ${currency}`}
      title="What moved net worth"
      actions={
        latest !== undefined ? (
          <KpiCard
            label="Window split"
            tone="info"
            detail="external flows vs market growth since window start"
          >
            {formatCompact(latest.flowsCum)} /{" "}
            {latest.growthCum === null ? "Unavailable" : formatCompact(latest.growthCum)}
          </KpiCard>
        ) : null
      }
    >
      <EChart
        option={option}
        height={280}
        ariaLabel={`Cumulative external flows versus cumulative market growth, ${currency}`}
      />
    </Panel>
  );
}

function FeeDragSection(): React.JSX.Element {
  const currency = useDisplayCurrency();
  const params = useMemo(() => ({ since: isoDaysAgo(1827), limit: 10000 }), []);
  const netWorthParams = useMemo(
    () => ({ ...params, ...requireCompleteTotals(currency) }),
    [params, currency],
  );
  const fees = useFees(params);
  const netWorth = useNetWorthTotal(netWorthParams);

  if (fees.isPending || netWorth.isPending) {
    return <LoadingState label="fee drag" />;
  }
  if (fees.isError) {
    return (
      <ErrorState
        label="fee drag"
        error={fees.error}
        onRetry={() => {
          void fees.refetch();
        }}
      />
    );
  }
  if (netWorth.isError) {
    return (
      <ErrorState
        label="fee drag"
        error={netWorth.error}
        onRetry={() => {
          void netWorth.refetch();
        }}
      />
    );
  }

  const rows = feeDragByYear(fees.data.rows, netWorth.data.points, currency);
  if (rows.length === 0) {
    return (
      <Panel eyebrow="Fee drag — last 5 years" title="Recorded fees per year">
        <EmptyState label="fees" />
      </Panel>
    );
  }

  return (
    <Panel eyebrow="Fee drag — last 5 years" title="Recorded fees per year">
      <TableScroll>
        <table className="dataTable">
          <thead>
            <tr>
              <th scope="col">Year</th>
              <th scope="col" className="num">
                Fees ({currency})
              </th>
              <th scope="col" className="num">
                Drag
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.year}>
                <td>{row.year}</td>
                <td className="num">{formatMoney(row.fees, currency)}</td>
                <td className="num">{formatShare(row.dragShare)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      <p className="footnote">
        Fees as recorded on transactions (explicit fee bookings plus trade fee columns). Drag is the
        year&apos;s fees over that year&apos;s average complete net worth ({currency}) — a planning
        indicator, not a TER. A year with a fee lacking a {currency} conversion shows no total or
        drag.
      </p>
    </Panel>
  );
}
