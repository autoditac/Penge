/** Performance dashboard v2 (#204, #206).
 *
 * v1: range-selectable net-worth trend with drawdown shading, rolling
 * savings rate, allocation drift vs configured targets, and per-account /
 * per-asset-class drill-down. v2 adds the returns-engine views (#205):
 * TWR index lines per account/asset class with benchmark overlay, MWR/TWR
 * summary cards, contribution-vs-growth decomposition, and fee drag.
 */

import { useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import { accountKindLabel, assetClassLabel } from "../accountKinds";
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
import { currentLanguage } from "../i18n";
import { dateTimeFormat, displayIsoDate, numberFormat } from "../i18n/format";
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
  netWorthChartSeries,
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

// English keeps its established axis and tooltip number styles ("12.5%",
// "104.25") byte-identical; German uses the locale's own ("12,5 %", "104,25").
function formatPercentAxis(value: number, digits: 0 | 1): string {
  if (currentLanguage() === "de") {
    return numberFormat({
      style: "percent",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value);
  }
  return digits === 0 ? `${Math.round(value * 100)}%` : `${(value * 100).toFixed(1)}%`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function axisDateFromTooltipItem(item: {
  readonly axisValueLabel?: string | undefined;
  readonly axisValue?: string | number | undefined;
  readonly value?: unknown;
}): string {
  if (Array.isArray(item.value) && typeof item.value[0] === "string") {
    return item.value[0];
  }
  if (typeof item.axisValue === "string") {
    return item.axisValue;
  }
  if (typeof item.axisValue === "number") {
    return new Date(item.axisValue).toISOString().slice(0, 10);
  }
  return item.axisValueLabel ?? "";
}

function formatIndexValue(value: number): string {
  if (currentLanguage() === "de") {
    return numberFormat({ minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
  }
  return value.toFixed(2);
}

/** A YYYY-MM month as shown on the savings chart ("2026-03" / "03/2026"). */
function displayMonth(month: string): string {
  if (currentLanguage() !== "de") {
    return month;
  }
  return dateTimeFormat({ month: "2-digit", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${month}-01T00:00:00Z`),
  );
}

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
  const { t } = useTranslation("performance");

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      <KpiHeader />
      <section aria-label={t("timeframeSection")}>
        <TimeframeSelector
          value={timeframe}
          presets={timeframePresets}
          onChange={setTimeframe}
          ariaLabel={t("timeframeLabel")}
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
  const { t } = useTranslation("performance");

  if (netWorth.isPending || allocation.isPending) {
    return <LoadingState label={t("kpi.loadLabel")} />;
  }
  if (netWorth.isError) {
    return (
      <ErrorState
        label={t("kpi.loadLabel")}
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
        label={t("kpi.loadLabel")}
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
  const momChange = monthOverMonthChange(netWorthChartSeries(points, currency));

  return (
    <section aria-label={t("kpi.section")}>
      <KpiCard label={t("kpi.netWorth")} tone="good">
        {formatMoney(latestBalance, currency)}
      </KpiCard>
      <KpiCard
        label={t("kpi.monthOverMonth")}
        tone={momChange !== null && momChange < 0 ? "watch" : "good"}
        detail={t("kpi.monthOverMonthDetail", { currency })}
      >
        {formatShare(momChange)}
      </KpiCard>
      <KpiCard
        label={t("kpi.liquidShare")}
        tone={liquid !== null && liquid < 0.1 ? "watch" : "info"}
        detail={t("kpi.liquidShareDetail", { currency })}
      >
        {formatShare(liquid)}
      </KpiCard>
    </section>
  );
}

function TrendSection({ timeframe }: { readonly timeframe: Timeframe }): React.JSX.Element {
  const currency = useDisplayCurrency();
  const params = useMemo(
    () => ({
      ...timeframeParams(timeframe),
      valuation: "chart" as const,
      ...requireCompleteTotals(currency),
    }),
    [timeframe, currency],
  );
  const netWorth = useNetWorthTotal(params);
  const { t } = useTranslation("performance");

  if (netWorth.isPending) {
    return <LoadingState label={t("trend.loadLabel")} />;
  }
  if (netWorth.isError) {
    return (
      <ErrorState
        label={t("trend.loadLabel")}
        error={netWorth.error}
        onRetry={() => {
          void netWorth.refetch();
        }}
      />
    );
  }
  if (netWorth.data.points.length === 0) {
    return <EmptyState label={t("trend.loadLabel")} />;
  }

  // Incomplete days stay in both panels as gaps rather than being bridged.
  // The top line follows chart valuation; drawdown and its KPI stay on reported statements.
  const chartSeries = netWorthChartSeries(netWorth.data.points, currency, "chart");
  const statementSeries = netWorthChartSeries(netWorth.data.points, currency, "statement");
  const drawdown = drawdownSeries(statementSeries);
  const deepest = maxDrawdown(statementSeries);
  const byDate = new Map(netWorth.data.points.map((point) => [point.as_of, point]));
  const hasEstimated = netWorth.data.points.some((point) => point.estimated);
  const textColor = chartTextColor();

  const option: EChartOption = {
    color: [...chartPalette()],
    tooltip: {
      trigger: "axis",
      formatter: (rawParams) => {
        const items = Array.isArray(rawParams) ? rawParams : [rawParams];
        const first = items[0];
        if (first === undefined) {
          return "";
        }
        const dateKey = axisDateFromTooltipItem(first);
        const point = byDate.get(dateKey);
        const headerDate = dateKey ? displayIsoDate(dateKey) : "";
        const header = point?.estimated
          ? `${escapeHtml(headerDate)} · ${escapeHtml(t("trend.estimatedTag"))}`
          : escapeHtml(headerDate);
        const lines = [`<div>${header}</div>`];
        for (const item of items) {
          const rawValue = Array.isArray(item.value) ? item.value[1] : item.value;
          const numeric =
            rawValue === null || rawValue === undefined || Number.isNaN(Number(rawValue))
              ? null
              : Number(rawValue);
          const marker = typeof item.marker === "string" ? item.marker : "";
          const name = escapeHtml(item.seriesName ?? "");
          if (item.seriesIndex === 0) {
            lines.push(
              `<div>${marker}${name}: ${escapeHtml(formatMoney(numeric, currency))}</div>`,
            );
            if (point?.estimated) {
              const reportedRaw =
                currency === "EUR" ? point.statement_balance_eur : point.statement_balance_dkk;
              const reported = parseDecimal(reportedRaw);
              lines.push(
                `<div style="opacity:0.75">${escapeHtml(t("trend.reportedValue", { value: formatMoney(reported, currency) }))}</div>`,
              );
            }
          } else {
            lines.push(`<div>${marker}${name}: ${escapeHtml(formatShare(numeric))}</div>`);
          }
        }
        return lines.join("");
      },
    },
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
          formatter: (value: number) => formatPercentAxis(value, 1),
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
        name: t("trend.netWorthSeries", { currency }),
        type: "line",
        xAxisIndex: 0,
        yAxisIndex: 0,
        showSymbol: false,
        connectNulls: false,
        data: chartSeries.map((point) => [...point]),
        areaStyle: { opacity: 0.06 },
      },
      {
        name: t("trend.drawdownSeries", { currency }),
        type: "line",
        xAxisIndex: 1,
        yAxisIndex: 1,
        showSymbol: false,
        color: "#e5484d",
        connectNulls: false,
        data: drawdown.map((point) => [...point]),
        areaStyle: { opacity: 0.25 },
      },
    ],
  };

  return (
    <Panel
      eyebrow={t("trend.eyebrow", { timeframe: describeTimeframe(timeframe) })}
      title={t("trend.title")}
      actions={
        <div className="panelActions">
          <KpiCard
            label={t("trend.maxDrawdown")}
            tone={deepest !== null && deepest < -0.1 ? "watch" : "info"}
            detail={t("trend.maxDrawdownDetail", { currency })}
          >
            {formatShare(deepest)}
          </KpiCard>
        </div>
      }
    >
      <EChart option={option} height={460} ariaLabel={t("trend.chartLabel", { currency })} />
      {hasEstimated ? <p className="footnote">{t("trend.estimatedNote")}</p> : null}
    </Panel>
  );
}

const savingsRateWindowMonths = 3;

function SavingsRateSection(): React.JSX.Element {
  const currency = useDisplayCurrency();
  const params = useMemo(() => ({ since: isoDaysAgo(730), limit: 10000 }), []);
  const cashflow = useCashflowDaily(params);
  const { t } = useTranslation("performance");

  if (cashflow.isPending) {
    return <LoadingState label={t("savings.loadLabel")} />;
  }
  if (cashflow.isError) {
    return (
      <ErrorState
        label={t("savings.loadLabel")}
        error={cashflow.error}
        onRetry={() => {
          void cashflow.refetch();
        }}
      />
    );
  }

  const months = monthlyCashflow(cashflow.data.points, currency);
  if (months.length === 0) {
    return <EmptyState label={t("savings.loadLabel")} />;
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
      axisLabel: { color: textColor, formatter: (value: string) => displayMonth(value) },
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
          formatter: (value: number) => formatPercentAxis(value, 0),
        },
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: t("savings.inflowSeries", { currency }),
        type: "bar",
        data: months.map((month) => month.inflow),
      },
      {
        name: t("savings.outflowSeries", { currency }),
        type: "bar",
        data: months.map((month) => (month.outflow === null ? null : -month.outflow)),
      },
      {
        name: t("savings.rateSeries", { months: savingsRateWindowMonths }),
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
      eyebrow={t("savings.eyebrow")}
      title={t("savings.title", { currency })}
      actions={
        latestRate !== undefined ? (
          <KpiCard
            label={t("savings.latestRate", { month: displayMonth(latestRate.month) })}
            tone={latestRate.rate !== null && latestRate.rate < 0 ? "watch" : "good"}
            detail={t("savings.latestRateDetail", { months: savingsRateWindowMonths })}
          >
            {formatShare(latestRate.rate)}
          </KpiCard>
        ) : null
      }
    >
      <EChart option={option} height={300} ariaLabel={t("savings.chartLabel", { currency })} />
      <p className="footnote">{t("savings.footnote", { currency })}</p>
    </Panel>
  );
}

function DriftSection({ timeframe }: { readonly timeframe: Timeframe }): React.JSX.Element {
  const currency = useDisplayCurrency();
  const params = useMemo(
    () => ({ ...timeframeParams(timeframe), valuation: "chart" as const }),
    [timeframe],
  );
  const netWorth = useAllNetWorthByAccount(params);
  const accounts = useAccounts();
  const { t } = useTranslation("performance");

  if (netWorth.isPending || accounts.isPending) {
    return <LoadingState label={t("drift.loadLabel")} />;
  }
  if (netWorth.isError) {
    return (
      <ErrorState
        label={t("drift.loadLabel")}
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
        label={t("drift.loadLabel")}
        error={accounts.error}
        onRetry={() => {
          void accounts.refetch();
        }}
      />
    );
  }
  if (netWorth.data.points.length === 0) {
    return <EmptyState label={t("drift.loadLabel")} />;
  }

  const history = kindWeightHistory(netWorth.data.points, accounts.data, currency, "chart");
  const statementHistory = kindWeightHistory(
    netWorth.data.points,
    accounts.data,
    currency,
    "statement",
  );
  const drift = allocationDrift(statementHistory, targetWeightsByKind);
  const statementDateIndex = new Map(statementHistory.dates.map((date, index) => [date, index]));
  const statementWeightByKind = new Map(
    statementHistory.kinds.map((kind, index) => [kind, statementHistory.weights[index] ?? []]),
  );
  const estimatedDates = new Set(
    netWorth.data.points.filter((point) => point.estimated).map((point) => point.as_of),
  );
  const textColor = chartTextColor();

  const option: EChartOption = {
    color: [...chartPalette()],
    tooltip: {
      trigger: "axis",
      formatter: (rawParams) => {
        const items = Array.isArray(rawParams) ? rawParams : [rawParams];
        const first = items[0];
        if (first === undefined) {
          return "";
        }
        const dateKey = axisDateFromTooltipItem(first);
        const headerDate = dateKey ? displayIsoDate(dateKey) : "";
        const isEstDay = estimatedDates.has(dateKey);
        const stmtIdx = statementDateIndex.get(dateKey);
        const header = isEstDay
          ? `${escapeHtml(headerDate)} · ${escapeHtml(t("trend.estimatedTag"))}`
          : escapeHtml(headerDate);
        const lines = [`<div>${header}</div>`];
        for (const item of items) {
          const numeric =
            item.value === null || item.value === undefined || Number.isNaN(Number(item.value))
              ? null
              : Number(item.value);
          const marker = typeof item.marker === "string" ? item.marker : "";
          const name = escapeHtml(item.seriesName ?? "");
          const kind =
            typeof item.seriesIndex === "number" ? history.kinds[item.seriesIndex] : undefined;
          const stmtShare =
            kind !== undefined && stmtIdx !== undefined
              ? (statementWeightByKind.get(kind)?.[stmtIdx] ?? null)
              : null;
          const reportedSuffix = isEstDay
            ? ` <span style="opacity:0.75">(${escapeHtml(t("trend.reportedValue", { value: formatShare(stmtShare) }))})</span>`
            : "";
          lines.push(
            `<div>${marker}${name}: ${escapeHtml(formatShare(numeric))}${reportedSuffix}</div>`,
          );
        }
        return lines.join("");
      },
    },
    legend: { top: 0, textStyle: { color: textColor } },
    grid: { left: 56, right: 24, top: 44, bottom: 36 },
    xAxis: {
      type: "category",
      boundaryGap: false,
      data: [...history.dates],
      axisLabel: { color: textColor, formatter: (value: string) => displayIsoDate(value) },
    },
    yAxis: {
      type: "value",
      min: 0,
      max: 1,
      axisLabel: { color: textColor, formatter: (value: number) => formatPercentAxis(value, 0) },
      splitLine: { lineStyle: { opacity: 0.15 } },
    },
    series: history.kinds.map((kind, index) => ({
      name: accountKindLabel(kind),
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
      eyebrow={t("drift.eyebrow", { timeframe: describeTimeframe(timeframe), currency })}
      title={t("drift.title")}
    >
      <EChart option={option} height={260} ariaLabel={t("drift.chartLabel", { currency })} />
      <TableScroll>
        <table className="dataTable">
          <thead>
            <tr>
              <th scope="col">{t("drift.kindColumn")}</th>
              <th scope="col" className="num">
                {t("drift.currentColumn")}
              </th>
              <th scope="col" className="num">
                {t("drift.targetColumn")}
              </th>
              <th scope="col" className="num">
                {t("drift.driftColumn")}
              </th>
            </tr>
          </thead>
          <tbody>
            {drift.map((entry) => (
              <tr key={entry.kind}>
                <td>{accountKindLabel(entry.kind)}</td>
                <td className="num">{formatShare(entry.current)}</td>
                <td className="num">{formatShare(entry.target)}</td>
                <td className="num">{formatShare(entry.drift)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      <p className="footnote">
        <Trans ns="performance" i18nKey="drift.footnote" components={{ code: <code /> }} />
      </p>
      {estimatedDates.size > 0 ? <p className="footnote">{t("drift.estimatedFootnote")}</p> : null}
    </Panel>
  );
}

type DrilldownMode = "account" | "kind";

function DrilldownSection({ timeframe }: { readonly timeframe: Timeframe }): React.JSX.Element {
  const currency = useDisplayCurrency();
  const [mode, setMode] = useState<DrilldownMode>("kind");
  const params = useMemo(
    () => ({ ...timeframeParams(timeframe), valuation: "chart" as const }),
    [timeframe],
  );
  const netWorth = useAllNetWorthByAccount(params);
  const accounts = useAccounts();
  const { t } = useTranslation("performance");

  return (
    <Panel
      eyebrow={t("drilldown.eyebrow", { timeframe: describeTimeframe(timeframe), currency })}
      title={t("drilldown.title")}
      actions={
        <SegmentedControl
          options={[
            { value: "kind", label: t("scope.kind") },
            { value: "account", label: t("scope.account") },
          ]}
          value={mode}
          onChange={setMode}
          ariaLabel={t("drilldown.dimensionLabel")}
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
  const { t } = useTranslation("performance");
  if (netWorth.isPending || accounts.isPending) {
    return <LoadingState label={t("drilldown.loadLabel")} />;
  }
  if (netWorth.isError) {
    return (
      <ErrorState
        label={t("drilldown.loadLabel")}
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
        label={t("drilldown.loadLabel")}
        error={accounts.error}
        onRetry={() => {
          void accounts.refetch();
        }}
      />
    );
  }
  if (netWorth.data.points.length === 0) {
    return <EmptyState label={t("drilldown.loadLabel")} />;
  }

  const series: LabelledSeries[] =
    mode === "account"
      ? perAccountSeries(netWorth.data.points, accounts.data, currency, "chart")
      : perKindSeries(netWorth.data.points, accounts.data, currency, "chart");
  const statementSeries: LabelledSeries[] =
    mode === "account"
      ? perAccountSeries(netWorth.data.points, accounts.data, currency, "statement")
      : perKindSeries(netWorth.data.points, accounts.data, currency, "statement");
  const displayLabel = (label: string): string =>
    mode === "kind" ? accountKindLabel(label) : label;
  const statementBySeriesIndex = statementSeries.map((entry) => new Map(entry.series));
  const estimatedDates = new Set(
    netWorth.data.points.filter((point) => point.estimated).map((point) => point.as_of),
  );
  const latestTotals = statementSeries
    .map((entry) => ({
      label: displayLabel(entry.label),
      latest: entry.series[entry.series.length - 1]?.[1] ?? null,
    }))
    .sort((a, b) => (b.latest ?? 0) - (a.latest ?? 0));
  const textColor = chartTextColor();

  const option: EChartOption = {
    color: [...chartPalette()],
    tooltip: {
      trigger: "axis",
      formatter: (rawParams) => {
        const items = Array.isArray(rawParams) ? rawParams : [rawParams];
        const first = items[0];
        if (first === undefined) {
          return "";
        }
        const dateKey = axisDateFromTooltipItem(first);
        const headerDate = dateKey ? displayIsoDate(dateKey) : "";
        const isEstDay = estimatedDates.has(dateKey);
        const header = isEstDay
          ? `${escapeHtml(headerDate)} · ${escapeHtml(t("trend.estimatedTag"))}`
          : escapeHtml(headerDate);
        const lines = [`<div>${header}</div>`];
        for (const item of items) {
          const rawValue = Array.isArray(item.value) ? item.value[1] : item.value;
          const numeric =
            rawValue === null || rawValue === undefined || Number.isNaN(Number(rawValue))
              ? null
              : Number(rawValue);
          const marker = typeof item.marker === "string" ? item.marker : "";
          const name = item.seriesName ?? "";
          const stmtValue =
            typeof item.seriesIndex === "number"
              ? (statementBySeriesIndex[item.seriesIndex]?.get(dateKey) ?? null)
              : null;
          const differs =
            isEstDay &&
            numeric !== null &&
            stmtValue !== null &&
            Math.abs(numeric - stmtValue) >= 0.005;
          const reportedSuffix = differs
            ? ` <span style="opacity:0.75">(${escapeHtml(t("trend.reportedValue", { value: formatMoney(stmtValue, currency) }))})</span>`
            : "";
          lines.push(
            `<div>${marker}${escapeHtml(name)}: ${escapeHtml(formatMoney(numeric, currency))}${reportedSuffix}</div>`,
          );
        }
        return lines.join("");
      },
    },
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
      name: displayLabel(entry.label),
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
        ariaLabel={t(
          mode === "account" ? "drilldown.chartLabelAccount" : "drilldown.chartLabelKind",
          { currency },
        )}
      />
      <TableScroll>
        <table className="dataTable">
          <thead>
            <tr>
              <th scope="col">
                {t(mode === "account" ? "drilldown.accountColumn" : "drilldown.kindColumn")}
              </th>
              <th scope="col" className="num">
                {t("drilldown.latestColumn", { currency })}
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
      {estimatedDates.size > 0 ? (
        <p className="footnote">{t("drilldown.estimatedFootnote")}</p>
      ) : null}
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
  const { t } = useTranslation("performance");

  return (
    <Panel
      eyebrow={t("returns.eyebrow", { timeframe: describeTimeframe(timeframe), currency })}
      title={t("returns.title")}
      actions={
        <div className="panelActions">
          <SegmentedControl
            options={[
              { value: "asset_class", label: t("scope.kind") },
              { value: "account", label: t("scope.account") },
            ]}
            value={scope}
            onChange={setScope}
            ariaLabel={t("returns.scopeLabel")}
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
          benchmarks.data?.find((entry) => entry.instrument_id === benchmarkId)?.name ??
          t("returns.benchmarkFallback")
        }
      />
      <p className="footnote">{t("returns.footnote")}</p>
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
  const { t } = useTranslation("performance");
  if (benchmarks.length === 0) {
    return null;
  }
  return (
    <label className="fieldLabel">
      <span>{t("returns.benchmarkPicker")}</span>
      <select
        value={selected ?? ""}
        onChange={(event) => {
          onSelect(event.target.value === "" ? null : event.target.value);
        }}
      >
        <option value="">{t("returns.noBenchmark")}</option>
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
  const { t } = useTranslation("performance");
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
    <div aria-label={t("returns.summaryLabel")}>
      <KpiCard
        label={t("returns.twr", { currency })}
        tone={twr !== null && twr < 0 ? "watch" : "good"}
        detail={leg.error ?? t("returns.windowDays", { count: household.days })}
      >
        {formatShare(twr)}
      </KpiCard>
      <KpiCard
        label={t("returns.twrAnnualized")}
        tone="info"
        detail={t("returns.twrAnnualizedDetail", { currency })}
      >
        {formatShare(leg.annualized_return)}
      </KpiCard>
      <KpiCard label={t("returns.mwr")} tone="info" detail={t("returns.mwrDetail", { currency })}>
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
  const { t } = useTranslation("performance");
  if (returns.isPending || accounts.isPending) {
    return <LoadingState label={t("returns.loadLabel")} />;
  }
  if (returns.isError) {
    return (
      <ErrorState
        label={t("returns.loadLabel")}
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
        label={t("returns.loadLabel")}
        error={accounts.error}
        onRetry={() => {
          void accounts.refetch();
        }}
      />
    );
  }
  if (returns.data.points.length === 0) {
    return <EmptyState label={t("returns.loadLabel")} />;
  }

  const labelFor =
    scope === "account"
      ? (scopeKey: string): string =>
          accounts.data.find((account) => account.account_id === scopeKey)?.name ?? scopeKey
      : assetClassLabel;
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
      name: t("returns.benchmarkSeries", { name: benchmarkName }),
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
      valueFormatter: (value) =>
        typeof value === "number" ? formatIndexValue(value) : String(value),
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
        ariaLabel={t(scope === "account" ? "returns.chartLabelAccount" : "returns.chartLabelKind", {
          currency,
        })}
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
  const { t } = useTranslation("performance");

  if (returns.isPending) {
    return <LoadingState label={t("contribution.loadLabel")} />;
  }
  if (returns.isError) {
    return (
      <ErrorState
        label={t("contribution.loadLabel")}
        error={returns.error}
        onRetry={() => {
          void returns.refetch();
        }}
      />
    );
  }

  const decomposition = contributionGrowthSeries(returns.data.points, currency);
  if (decomposition.length === 0) {
    return <EmptyState label={t("contribution.loadLabel")} />;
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
        name: t("contribution.flowsSeries"),
        type: "line",
        showSymbol: false,
        areaStyle: { opacity: 0.12 },
        data: decomposition.map((point) => [point.date, point.flowsCum]),
      },
      {
        name: t("contribution.growthSeries"),
        type: "line",
        showSymbol: false,
        areaStyle: { opacity: 0.12 },
        data: decomposition.map((point) => [point.date, point.growthCum]),
      },
    ],
  };

  return (
    <Panel
      eyebrow={t("contribution.eyebrow", { timeframe: describeTimeframe(timeframe), currency })}
      title={t("contribution.title")}
      actions={
        latest !== undefined ? (
          <KpiCard
            label={t("contribution.split")}
            tone="info"
            detail={t("contribution.splitDetail")}
          >
            {formatCompact(latest.flowsCum)} /{" "}
            {latest.growthCum === null
              ? t("contribution.unavailable")
              : formatCompact(latest.growthCum)}
          </KpiCard>
        ) : null
      }
    >
      <EChart option={option} height={280} ariaLabel={t("contribution.chartLabel", { currency })} />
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
  const { t } = useTranslation("performance");

  if (fees.isPending || netWorth.isPending) {
    return <LoadingState label={t("fees.loadLabel")} />;
  }
  if (fees.isError) {
    return (
      <ErrorState
        label={t("fees.loadLabel")}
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
        label={t("fees.loadLabel")}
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
      <Panel eyebrow={t("fees.eyebrow")} title={t("fees.title")}>
        <EmptyState label={t("fees.emptyLabel")} />
      </Panel>
    );
  }

  return (
    <Panel eyebrow={t("fees.eyebrow")} title={t("fees.title")}>
      <TableScroll>
        <table className="dataTable">
          <thead>
            <tr>
              <th scope="col">{t("fees.yearColumn")}</th>
              <th scope="col" className="num">
                {t("fees.feesColumn", { currency })}
              </th>
              <th scope="col" className="num">
                {t("fees.dragColumn")}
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
      <p className="footnote">{t("fees.footnote", { currency })}</p>
    </Panel>
  );
}
