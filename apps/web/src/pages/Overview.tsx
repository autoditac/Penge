/** Overview: net-worth trend, tracked accounts, allocation. */

import { useId, useMemo, useState } from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import { alpha } from "@mui/material/styles";
import Typography from "@mui/material/Typography";
import { Trans, useTranslation } from "react-i18next";

import { accountKindLabel } from "../accountKinds";
import { requireCompleteTotals } from "../api/client";
import { useAccountOverview, useAllocation, useNetWorthTotal } from "../api/queries";
import type {
  AccountOverviewSnapshot,
  AccountSummary,
  AllocationDimension,
  NetWorthTotalPoint,
} from "../api/schemas";
import { EChart } from "../components/EChart";
import type { EChartOption } from "../components/EChart";
import { LineIcon } from "../components/LineIcon";
import { TimeframeSelector } from "../components/TimeframeSelector";
import { useDisplayCurrency } from "../displayCurrency";
import { currentLanguage, i18n } from "../i18n";
import { dateTimeFormat, displayIsoDate, numberFormat } from "../i18n/format";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  Panel,
  SegmentedControl,
  TableScroll,
} from "../components/primitives";
import type { SegmentedOption } from "../components/primitives";
import { formatCompact, formatMoney, formatShare, formatSignedMoney, parseDecimal } from "../money";
import type { Currency } from "../money";
import {
  kindGroupAllocationSlices,
  overviewKindGroup,
  overviewKindGroupColor,
  overviewKindGroupLabel,
  sortAccountsByKindGroup,
} from "../overviewGroups";
import type { OverviewKindGroup } from "../overviewGroups";
import { useThemeMode } from "../theme";
import { displayFont, uiFont } from "../theme/muiTheme";
import { paletteTokens } from "../theme/tokens";
import type { ColorTokens } from "../theme/tokens";
import { describeTimeframe, presetTimeframe, timeframeToday } from "../timeframe";
import type { Timeframe, TimeframePreset } from "../timeframe";
import {
  accountBalanceSnapshots,
  accountGroupTotal,
  allocationData,
  allocationSlices,
  latestNetWorth,
  netWorthSeries,
  periodChange,
} from "../transforms";
import type {
  AccountBalanceSnapshot,
  AccountDisplayMode,
  AccountGroupTotal,
  ColoredAllocationDatum,
} from "../transforms";

const allocationDimensions: readonly AllocationDimension[] = ["kind", "currency", "entity"];

const visuallyHidden = {
  border: 0,
  clip: "rect(0 0 0 0)",
  height: "1px",
  margin: "-1px",
  overflow: "hidden",
  padding: 0,
  position: "absolute",
  whiteSpace: "nowrap",
  width: "1px",
} as const;

// German "medium" dates are all-numeric (29.01.2026); spelling the month
// keeps them as readable as the English "29 Jan 2026".
const germanMediumDate: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
  year: "numeric",
};

// ECharts places time-axis ticks at local midnight, so tick labels use the
// viewer's timezone (unlike calendar dates from the API).
function formatAxisDate(value: number, byMonth: boolean): string {
  return dateTimeFormat(byMonth ? { month: "short" } : { day: "numeric", month: "short" }).format(
    value,
  );
}

const dayMs = 86_400_000;

function formatNetWorthAxis(value: number, currency: Currency): string {
  return numberFormat({
    style: "currency",
    currency,
    notation: "compact",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(value);
}

function convertedBalance(point: NetWorthTotalPoint, currency: Currency): number | null {
  return parseDecimal(currency === "EUR" ? point.balance_eur : point.balance_dkk);
}

function statementBalance(point: NetWorthTotalPoint, currency: Currency): number | null {
  return parseDecimal(
    currency === "EUR" ? point.statement_balance_eur : point.statement_balance_dkk,
  );
}

// Calendar dates (YYYY-MM-DD) are formatted in UTC so the day never shifts
// with the viewer's timezone.
function formatCalendarDate(value: string): string {
  const style: Intl.DateTimeFormatOptions =
    currentLanguage() === "de" ? germanMediumDate : { dateStyle: "medium" };
  return dateTimeFormat({ ...style, timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** The complete run of reported observations the window's change is measured over:
 * everything after the latest day without the selected conversion. */
function comparisonSeries(
  points: readonly NetWorthTotalPoint[],
  currency: Currency,
): ReturnType<typeof netWorthSeries> {
  const lastIncomplete = points.findLastIndex(
    (point) => statementBalance(point, currency) === null,
  );
  return netWorthSeries(points.slice(lastIncomplete + 1), currency, "statement");
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && "matchMedia" in window
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

export function OverviewPage(): React.JSX.Element {
  const { t } = useTranslation("overview");
  // One timeframe for the page: the trend and the account changes always
  // describe the same period. Allocation stays a current snapshot.
  const [timeframe, setTimeframe] = useState<Timeframe>(() =>
    presetTimeframe("last-3-months", timeframeToday()),
  );
  return (
    <>
      <Box
        sx={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "flex-end",
          justifyContent: "space-between",
          columnGap: 2,
          rowGap: 1.5,
          minWidth: 0,
        }}
      >
        <PageHeader title={t("title")} />
        <TimeframeSelector
          value={timeframe}
          presets={overviewPresets}
          onChange={setTimeframe}
          ariaLabel={t("timeframeLabel")}
        />
      </Box>
      <NetWorthSection timeframe={timeframe} />
      <AccountsSection timeframe={timeframe} />
      <AllocationSection />
    </>
  );
}

const overviewPresets: readonly TimeframePreset[] = [
  "last-3-months",
  "this-month",
  "last-month",
  "this-year",
];

function NetWorthSection({ timeframe }: { readonly timeframe: Timeframe }): React.JSX.Element {
  const currency = useDisplayCurrency();
  const { t } = useTranslation("overview");

  return (
    <Panel title={t("netWorth.title")}>
      <NetWorthBody timeframe={timeframe} currency={currency} />
    </Panel>
  );
}

function NetWorthBody({
  timeframe,
  currency,
}: {
  readonly timeframe: Timeframe;
  readonly currency: Currency;
}): React.JSX.Element {
  const netWorth = useNetWorthTotal({
    since: timeframe.since,
    until: timeframe.until,
    valuation: "chart",
    ...requireCompleteTotals(currency),
  });
  const { theme } = useThemeMode();
  const { t } = useTranslation("overview");

  if (netWorth.isPending) {
    return <LoadingState label={t("netWorth.loadLabel")} />;
  }
  if (netWorth.isError) {
    return (
      <ErrorState
        label={t("netWorth.loadLabel")}
        error={netWorth.error}
        onRetry={() => {
          void netWorth.refetch();
        }}
      />
    );
  }
  // Demo data is a fixed history that ignores the query's date filters.
  const points = netWorth.data.points.filter(
    (point) => point.as_of >= timeframe.since && point.as_of <= timeframe.until,
  );
  if (latestNetWorth(points) === null) {
    return <EmptyState label={t("netWorth.emptyLabel")} />;
  }
  const option = buildNetWorthOption(points, paletteTokens[theme], currency);
  const hasEstimated = points.some((point) => point.estimated);

  return (
    <Stack spacing={2}>
      <NetWorthSummary points={points} currency={currency} />
      <EChart
        option={option}
        height={232}
        ariaLabel={t("netWorth.chartLabel", {
          currency,
          timeframe: describeTimeframe(timeframe),
        })}
      />
      {hasEstimated ? (
        <Typography variant="caption" color="text.secondary" sx={{ m: 0 }}>
          {t("netWorth.estimatedNote")}
        </Typography>
      ) : null}
    </Stack>
  );
}

export function buildNetWorthOption(
  points: readonly NetWorthTotalPoint[],
  tokens: ColorTokens,
  currency: Currency,
): EChartOption {
  const line = tokens.chart[0];
  const comparison = comparisonSeries(points, currency);
  // The dashed baseline is where the summary's change is measured from.
  const baseline = comparison.length >= 2 ? comparison[0] : undefined;
  const latest = points.at(-1);
  const latestValue = latest === undefined ? null : convertedBalance(latest, currency);
  const byDate = new Map(points.map((point) => [point.as_of, point]));
  const ring = { color: line, borderColor: tokens.background, borderWidth: 2 };
  const first = points[0];
  const spanDays =
    first === undefined || latest === undefined
      ? 0
      : (Date.parse(latest.as_of) - Date.parse(first.as_of)) / dayMs;
  // Long windows read by month, short ones by week; never a tick per few days.
  const byMonth = spanDays > 45;

  return {
    animation: !prefersReducedMotion(),
    animationDuration: 700,
    animationEasing: "cubicOut",
    color: [line],
    textStyle: { fontFamily: uiFont },
    tooltip: {
      trigger: "axis",
      confine: true,
      backgroundColor: tokens.backgroundRaised,
      borderColor: tokens.border,
      borderWidth: 1,
      padding: [6, 10],
      textStyle: { color: tokens.text, fontSize: 12, fontFamily: uiFont },
      extraCssText: "box-shadow: none; border-radius: 3px;",
      axisPointer: {
        type: "line",
        lineStyle: { color: tokens.textMuted, width: 1, type: "dashed" },
      },
      // Only the net-worth line; the endpoint dot is decoration.
      formatter: (params) => {
        const item = (Array.isArray(params) ? params : [params]).find(
          (entry) => entry.seriesIndex === 0,
        );
        if (item === undefined || !Array.isArray(item.value)) {
          return "";
        }
        const [date, value] = item.value;
        const dateKey = String(date);
        const amount = typeof value === "number" ? value : null;
        const point = byDate.get(dateKey);
        const header = point?.estimated
          ? `${escapeHtml(formatCalendarDate(dateKey))} · ${escapeHtml(i18n.t("overview:netWorth.estimatedTag"))}`
          : escapeHtml(formatCalendarDate(dateKey));
        const lines = [
          `<div style="color:${tokens.textMuted}">${header}</div>`,
          `<div style="font-variant-numeric:tabular-nums;font-weight:500">`,
          `${escapeHtml(formatMoney(amount, currency))}</div>`,
        ];
        if (point?.estimated) {
          const reported = statementBalance(point, currency);
          lines.push(
            `<div style="color:${tokens.textMuted};font-variant-numeric:tabular-nums">`,
            `${escapeHtml(i18n.t("overview:netWorth.reportedValue", { value: formatMoney(reported, currency) }))}</div>`,
          );
        }
        return lines.join("");
      },
    },
    grid: { left: 0, right: 10, top: 14, bottom: 26 },
    xAxis: {
      type: "time",
      min: "dataMin",
      max: "dataMax",
      minInterval: (byMonth ? 28 : 7) * dayMs,
      axisLine: { lineStyle: { color: tokens.border } },
      axisTick: { show: false },
      axisLabel: {
        color: tokens.textMuted,
        fontSize: 11,
        hideOverlap: true,
        showMinLabel: false,
        showMaxLabel: false,
        formatter: (value: number) => formatAxisDate(value, byMonth),
      },
      splitLine: { show: false },
    },
    yAxis: {
      type: "value",
      scale: true,
      splitNumber: 3,
      axisLine: { show: false },
      axisTick: { show: false },
      // Labels sit inside the plot, just above their gridline.
      axisLabel: {
        inside: true,
        margin: 0,
        verticalAlign: "bottom",
        padding: [0, 0, 4, 0],
        color: tokens.textMuted,
        fontSize: 11,
        formatter: (value: number) => formatNetWorthAxis(value, currency),
      },
      splitLine: { lineStyle: { color: tokens.border } },
    },
    series: [
      {
        name: i18n.t("overview:netWorth.series", { currency }),
        type: "line",
        showSymbol: false,
        connectNulls: false,
        markPoint: {
          symbol: "circle",
          symbolSize: 7,
          itemStyle: ring,
          label: { show: false },
          data: points.flatMap((point, index) => {
            const value = convertedBalance(point, currency);
            const previous = points[index - 1];
            const next = points[index + 1];
            return value !== null &&
              (previous === undefined || convertedBalance(previous, currency) === null) &&
              (next === undefined || convertedBalance(next, currency) === null)
              ? [{ name: point.as_of, coord: [point.as_of, value] }]
              : [];
          }),
        },
        ...(baseline === undefined
          ? {}
          : {
              markLine: {
                silent: true,
                symbol: "none",
                label: { show: false },
                lineStyle: { color: tokens.textMuted, width: 1, type: [2, 4], opacity: 0.7 },
                data: [{ yAxis: baseline[1] }],
              },
            }),
        lineStyle: { width: 1.75, color: line },
        areaStyle: {
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: alpha(line, 0.22) },
              { offset: 1, color: alpha(line, 0) },
            ],
          },
        },
        data: points.map((point) => [point.as_of, convertedBalance(point, currency)]),
      },
      ...(latest === undefined || latestValue === null
        ? []
        : [
            {
              name: i18n.t("overview:netWorth.latest"),
              type: "line" as const,
              silent: true,
              showSymbol: true,
              symbol: "circle",
              symbolSize: 9,
              itemStyle: ring,
              z: 3,
              data: [[latest.as_of, latestValue]],
            },
          ]),
    ],
  };
}

export function NetWorthSummary({
  points,
  currency,
}: {
  readonly points: readonly NetWorthTotalPoint[];
  readonly currency: Currency;
}): React.JSX.Element {
  const latest = latestNetWorth(points);
  const balance = latest === null ? null : statementBalance(latest, currency);
  const series = comparisonSeries(points, currency);
  const change = balance === null || series.length < 2 ? null : periodChange(series);
  const since = series[0]?.[0] ?? null;
  const { t } = useTranslation("overview");

  return (
    <Box>
      <Box component="dl" sx={{ m: 0 }}>
        <Box component="dt" sx={visuallyHidden}>
          {t("netWorth.value", { currency })}
        </Box>
        <Box
          component="dd"
          sx={{
            m: 0,
            fontFamily: displayFont,
            fontSize: { xs: "2.25rem", sm: "2.75rem" },
            fontWeight: 400,
            letterSpacing: "-0.015em",
            lineHeight: 1.1,
            fontVariantNumeric: "lining-nums tabular-nums",
          }}
        >
          {formatMoney(balance, currency)}
        </Box>
      </Box>
      <Box component="p" sx={{ m: 0, mt: 0.75, color: "text.secondary" }}>
        {change === null || since === null ? (
          t("netWorth.changeUnavailable")
        ) : (
          <Trans
            ns="overview"
            i18nKey="netWorth.changeSince"
            values={{
              change: `${change > 0 ? "+" : ""}${formatShare(change)}`,
              date: formatCalendarDate(since),
            }}
            components={{
              change: (
                <Box
                  component="span"
                  sx={{
                    color: change < 0 ? "warning.main" : "success.main",
                    fontWeight: 500,
                    fontVariantNumeric: "tabular-nums",
                  }}
                />
              ),
              date: <time dateTime={since} />,
            }}
          />
        )}
      </Box>
    </Box>
  );
}

export function AllocationSection(): React.JSX.Element {
  const currency = useDisplayCurrency();
  const [dimension, setDimension] = useState<AllocationDimension>("kind");
  const allocation = useAllocation(dimension);
  const { t } = useTranslation("overview");
  const dimensionOptions: readonly SegmentedOption<AllocationDimension>[] =
    allocationDimensions.map((key) => ({ value: key, label: t(`allocation.dimensions.${key}`) }));

  return (
    <Panel
      title={t("allocation.title")}
      actions={
        <SegmentedControl
          options={dimensionOptions}
          value={dimension}
          onChange={setDimension}
          ariaLabel={t("allocation.dimensionLabel")}
        />
      }
    >
      <AllocationBody dimension={dimension} state={allocation} currency={currency} />
    </Panel>
  );
}

function AllocationBody({
  dimension,
  state,
  currency,
}: {
  readonly dimension: AllocationDimension;
  readonly state: ReturnType<typeof useAllocation>;
  readonly currency: Currency;
}): React.JSX.Element {
  // Subscribing to the theme mode re-renders swatches and slices on toggle;
  // reading CSS variables during render would leave them one toggle behind.
  const { theme } = useThemeMode();
  const { t } = useTranslation("overview");
  if (state.isPending) {
    return <LoadingState label={t("allocation.loadLabel")} />;
  }
  if (state.isError) {
    return (
      <ErrorState
        label={t("allocation.loadLabel")}
        error={state.error}
        onRetry={() => {
          void state.refetch();
        }}
      />
    );
  }

  const data = allocationData(state.data.slices, currency);
  if (data.length === 0) {
    return <EmptyState label={t("allocation.loadLabel")} />;
  }

  const palette = paletteTokens[theme].chart;
  return (
    <AllocationDonut
      dimension={dimension}
      currency={currency}
      slices={
        dimension === "kind"
          ? kindGroupAllocationSlices(data, palette)
          : allocationSlices(data, palette)
      }
    />
  );
}

export function AllocationDonut({
  dimension,
  currency,
  slices,
}: {
  readonly dimension: AllocationDimension;
  readonly currency: Currency;
  readonly slices: readonly ColoredAllocationDatum[];
}): React.JSX.Element {
  const { t } = useTranslation("overview");
  const dimensionLabel = t(`allocation.dimensions.${dimension}`);
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const option: EChartOption = {
    animation: !prefersReducedMotion(),
    animationDuration: 700,
    animationEasing: "cubicOut",
    tooltip: { trigger: "item" },
    series: [
      {
        name: dimensionLabel,
        type: "pie",
        radius: ["74%", "86%"],
        center: ["50%", "50%"],
        // Gaps come from padAngle rather than a thick border, and minAngle
        // keeps sub-2 % slices visible without rounding them into blobs.
        padAngle: 2,
        minAngle: 3,
        itemStyle: { borderRadius: 3, borderWidth: 0 },
        label: { show: false },
        labelLine: { show: false },
        emphasis: { scale: true, scaleSize: 4 },
        data: slices.map((slice) => ({
          name: slice.name,
          value: slice.value,
          itemStyle: { color: slice.color },
        })),
      },
    ],
  };

  return (
    <Stack useFlexGap spacing={1.5} sx={{ mt: 1 }}>
      <Box sx={{ position: "relative", width: 184, height: 184, mx: "auto" }}>
        <EChart
          option={option}
          height={184}
          ariaLabel={t("allocation.chartLabel", { dimension: dimensionLabel, currency })}
        />
        <Box
          aria-hidden="true"
          sx={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
          }}
        >
          <Typography
            sx={{
              fontFamily: displayFont,
              fontSize: "1.5rem",
              fontWeight: 400,
              lineHeight: 1.1,
              fontVariantNumeric: "lining-nums",
            }}
          >
            {formatCompact(total)}
          </Typography>
          <Typography
            sx={{
              color: "text.secondary",
              fontSize: "0.6875rem",
              letterSpacing: "0.08em",
              mt: 0.25,
            }}
          >
            {t("allocation.total", { currency })}
          </Typography>
        </Box>
      </Box>
      <Typography variant="caption" color="text.secondary">
        {t("allocation.note", { currency })}
      </Typography>
      <TableScroll>
        <table className="dataTable" style={{ marginTop: 0 }}>
          <thead>
            <tr>
              <th scope="col">{dimensionLabel}</th>
              <th scope="col" className="num">
                {t("allocation.balanceColumn", { currency })}
              </th>
              <th scope="col" className="num">
                {t("allocation.shareColumn")}
              </th>
            </tr>
          </thead>
          <tbody>
            {slices.map((slice) => (
              <tr key={slice.name}>
                <td>
                  <Box
                    component="span"
                    sx={{ display: "inline-flex", alignItems: "center", gap: 1 }}
                  >
                    <Box
                      component="span"
                      aria-hidden="true"
                      data-testid="allocation-swatch"
                      data-color={slice.color}
                      sx={{
                        width: 9,
                        height: 9,
                        borderRadius: "50%",
                        flexShrink: 0,
                        backgroundColor: slice.color,
                      }}
                    />
                    {slice.name}
                  </Box>
                </td>
                <td className="num">{formatCompact(slice.value)}</td>
                <td className="num">{formatShare(slice.share)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </Stack>
  );
}

function AccountsSection({ timeframe }: { readonly timeframe: Timeframe }): React.JSX.Element {
  // Each balance is the last one in the period; its change is measured from
  // the balance on the period's first day, like the net-worth change above.
  const overview = useAccountOverview({
    since: timeframe.since,
    until: timeframe.until,
    compare_to: timeframe.since,
  });
  const { t } = useTranslation("overview");

  if (overview.isPending) {
    return <LoadingState label={t("accounts.loadLabel")} />;
  }
  if (overview.isError) {
    return (
      <ErrorState
        label={t("accounts.loadLabel")}
        error={overview.error}
        onRetry={() => {
          void overview.refetch();
        }}
      />
    );
  }
  if (overview.data.accounts.length === 0) {
    return <EmptyState label={t("accounts.loadLabel")} />;
  }

  const period = {
    balance:
      timeframe.until === timeframeToday()
        ? t("accounts.balance")
        : t("accounts.balanceOn", { date: formatCalendarDate(timeframe.until) }),
    change: t("accounts.changeSince", { date: formatCalendarDate(timeframe.since) }),
  };
  return (
    <AccountOverview
      accounts={overview.data.accounts}
      snapshots={overview.data.snapshots}
      balanceLabel={period.balance}
      changeLabel={period.change}
    />
  );
}

// Older builds stored "EUR" for converted balances; anything but "account"
// now means the global display currency.
const accountDisplayModeKey = "penge-webui-overview-account-currency";

function readAccountDisplayMode(): AccountDisplayMode {
  try {
    return window.localStorage.getItem(accountDisplayModeKey) === "account" ? "account" : "display";
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    return "display";
  }
}

type AccountOverviewProps = {
  readonly accounts: readonly AccountSummary[];
  readonly snapshots: readonly AccountOverviewSnapshot[];
  /** Column labels naming the period the snapshots were requested for. */
  readonly balanceLabel?: string;
  readonly changeLabel?: string;
};

function supportedCurrency(value: string): Currency | null {
  return value === "EUR" || value === "DKK" ? value : null;
}

function balanceLabel(snapshot: AccountBalanceSnapshot | undefined, currencyCode: string): string {
  if (snapshot === undefined) {
    return "—";
  }
  const currency = supportedCurrency(currencyCode);
  return currency === null
    ? `${formatCompact(snapshot.balance)} ${currencyCode}`
    : formatMoney(snapshot.balance, currency);
}

function formatUpdateTime(value: string): string {
  const style: Intl.DateTimeFormatOptions =
    currentLanguage() === "de"
      ? { ...germanMediumDate, hour: "2-digit", minute: "2-digit" }
      : { dateStyle: "medium", timeStyle: "short" };
  return dateTimeFormat(style).format(new Date(value));
}

function LastUpdated({ value }: { readonly value: string | null }): React.JSX.Element {
  const { t } = useTranslation("overview");
  if (value === null) {
    return (
      <Box component="span" aria-label={t("accounts.lastImportUnavailable")} color="text.secondary">
        —
      </Box>
    );
  }
  const formatted = formatUpdateTime(value);
  return (
    <time dateTime={value} aria-label={t("accounts.lastImport", { date: formatted })}>
      {formatted}
    </time>
  );
}

function BalanceChanged({ value }: { readonly value: string | null }): React.JSX.Element {
  const { t } = useTranslation("overview");
  if (value === null) {
    return (
      <Box
        component="span"
        aria-label={t("accounts.balanceChangedUnavailable")}
        color="text.secondary"
      >
        —
      </Box>
    );
  }
  const formatted = formatCalendarDate(value);
  return (
    <time dateTime={value} aria-label={t("accounts.balanceChanged", { date: formatted })}>
      {formatted}
    </time>
  );
}

function DeltaValue({
  snapshot,
  currencyCode,
}: {
  readonly snapshot: AccountBalanceSnapshot | undefined;
  readonly currencyCode: string;
}): React.JSX.Element {
  const { t } = useTranslation("overview");
  if (snapshot?.change === null || snapshot === undefined) {
    return (
      <Box
        component="span"
        aria-label={t("accounts.changeUnavailable")}
        sx={{ color: "text.secondary" }}
      >
        —
      </Box>
    );
  }

  const currency = supportedCurrency(currencyCode);
  const value =
    currency === null
      ? `${snapshot.change >= 0 ? "+" : ""}${formatCompact(snapshot.change)} ${currencyCode}`
      : formatSignedMoney(snapshot.change, currency);
  const direction =
    snapshot.change > 0 ? "increased" : snapshot.change < 0 ? "decreased" : "unchanged";
  const date =
    snapshot.comparisonAsOf === null
      ? t("accounts.comparisonDay")
      : displayIsoDate(snapshot.comparisonAsOf);

  return (
    <Box
      component="span"
      aria-label={t(`accounts.${direction}`, { value, date })}
      title={t("accounts.comparedWith", { date })}
      sx={{
        color:
          snapshot.change > 0
            ? "success.main"
            : snapshot.change < 0
              ? "error.main"
              : "text.secondary",
        fontVariantNumeric: "tabular-nums",
        fontWeight: 500,
      }}
    >
      {value}
    </Box>
  );
}

// Shared by the column header and every row so balances align in one column.
const accountRowColumns = "1fr auto 1.25rem";

/** A group's summed balance and change, always in the display currency
 * because a sum cannot mix account currencies. */
function GroupTotal({
  label,
  changeLabel,
  total,
  currency,
}: {
  readonly label: string;
  readonly changeLabel: string;
  readonly total: AccountGroupTotal;
  readonly currency: Currency;
}): React.JSX.Element {
  const { t } = useTranslation("overview");
  const delta = total.change;
  // German capitalises nouns, so only English lower-cases the column label
  // inside the sentence.
  const changeName = currentLanguage() === "de" ? changeLabel : changeLabel.toLowerCase();
  return (
    <Box
      component="p"
      data-testid="account-group-total"
      sx={{
        m: 0,
        display: "flex",
        flexWrap: "wrap",
        justifyContent: "flex-end",
        alignItems: "baseline",
        columnGap: 1,
        textAlign: "right",
        fontVariantNumeric: "tabular-nums",
      }}
    >
      <Box component="span" sx={visuallyHidden}>
        {t("accounts.groupTotal", { group: label })}
      </Box>
      <Box component="span" sx={{ fontSize: "0.9375rem", fontWeight: 500 }}>
        {total.balance === null ? (
          <>
            <span aria-hidden="true">—</span>
            <Box component="span" sx={visuallyHidden}>
              {t("accounts.unavailable")}
            </Box>
          </>
        ) : (
          formatMoney(total.balance, currency)
        )}
      </Box>
      <Box component="span" sx={visuallyHidden}>
        {t("accounts.groupChange", { change: changeName })}
      </Box>
      <Box
        component="span"
        sx={{
          fontSize: "0.8125rem",
          fontWeight: 500,
          color:
            delta === null || delta === 0
              ? "text.secondary"
              : delta > 0
                ? "success.main"
                : "error.main",
        }}
      >
        {delta === null ? (
          <>
            <span aria-hidden="true">—</span>
            <Box component="span" sx={visuallyHidden}>
              {t("accounts.unavailable")}
            </Box>
          </>
        ) : (
          formatSignedMoney(delta, currency)
        )}
      </Box>
    </Box>
  );
}

const ellipsis = {
  display: "block",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} as const;

export function AccountOverview({
  accounts,
  snapshots: accountSnapshots,
  balanceLabel: balanceColumnLabel,
  changeLabel: changeColumnLabel,
}: AccountOverviewProps): React.JSX.Element {
  const { t } = useTranslation("overview");
  const balanceLabel = balanceColumnLabel ?? t("accounts.balance");
  const changeLabel = changeColumnLabel ?? t("accounts.monthChange");
  const displayCurrency = useDisplayCurrency();
  const { theme } = useThemeMode();
  const [mode, setMode] = useState(readAccountDisplayMode);
  const [saveFailed, setSaveFailed] = useState(false);
  const snapshots = useMemo(
    () => accountBalanceSnapshots(accountSnapshots, mode, displayCurrency),
    [accountSnapshots, mode, displayCurrency],
  );
  const groups = useMemo(() => {
    const byGroup = new Map<OverviewKindGroup, AccountSummary[]>();
    for (const account of sortAccountsByKindGroup(accounts)) {
      const group = overviewKindGroup(account.reporting_kind);
      byGroup.set(group, [...(byGroup.get(group) ?? []), account]);
    }
    return [...byGroup];
  }, [accounts]);
  const headingId = useId();
  // Each group reads as one soft wash of its donut colour, fading out before
  // the balances; dark mode needs a touch more colour to register.
  const [washStart, washMid] = theme === "dark" ? [0.17, 0.07] : [0.13, 0.05];
  const modeOptions: readonly SegmentedOption<AccountDisplayMode>[] = [
    { value: "display", label: displayCurrency },
    { value: "account", label: t("accounts.accountCurrency") },
  ];

  function changeMode(next: AccountDisplayMode): void {
    setMode(next);
    try {
      window.localStorage.setItem(accountDisplayModeKey, next);
      setSaveFailed(false);
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      setSaveFailed(true);
    }
  }

  return (
    <Panel
      title={t("accounts.title")}
      actions={
        <SegmentedControl
          ariaLabel={t("accounts.displayLabel")}
          options={modeOptions}
          value={mode}
          onChange={changeMode}
        />
      }
    >
      {saveFailed && (
        <Typography role="status" variant="body2" color="text.secondary">
          {t("accounts.saveFailed")}
        </Typography>
      )}
      <Box
        aria-hidden="true"
        sx={{
          display: "grid",
          gridTemplateColumns: accountRowColumns,
          columnGap: 1.5,
          px: 1,
          pb: 0.75,
          borderBottom: "1px solid",
          borderColor: "divider",
          color: "text.secondary",
          fontSize: "0.72rem",
          fontWeight: 500,
          letterSpacing: "0.08em",
          textTransform: "uppercase",
        }}
      >
        <span>{t("accounts.accountColumn")}</span>
        <Box component="span" sx={{ textAlign: "right" }}>
          {balanceLabel} · {changeLabel}
        </Box>
      </Box>
      <Stack spacing={2.25} sx={{ mt: 1.5 }}>
        {groups.map(([group, groupAccounts]) => {
          const color = overviewKindGroupColor(group, paletteTokens[theme].chart);
          const id = `${headingId}-${group}`;
          return (
            <Box key={group} data-kind-group={group}>
              <Box
                sx={{
                  display: "grid",
                  gridTemplateColumns: accountRowColumns,
                  columnGap: 1.5,
                  alignItems: "baseline",
                  mb: 0.75,
                  px: 1,
                }}
              >
                <Box
                  component="h3"
                  id={id}
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    gap: 1,
                    m: 0,
                    minWidth: 0,
                    fontFamily: displayFont,
                    fontSize: "1.0625rem",
                    fontWeight: 400,
                    lineHeight: 1.3,
                  }}
                >
                  <Box
                    component="span"
                    aria-hidden="true"
                    data-testid="account-group-swatch"
                    data-color={color}
                    sx={{
                      width: 9,
                      height: 9,
                      borderRadius: "50%",
                      flexShrink: 0,
                      bgcolor: color,
                    }}
                  />
                  {overviewKindGroupLabel(group)}
                </Box>
                <GroupTotal
                  label={overviewKindGroupLabel(group)}
                  changeLabel={changeLabel}
                  total={accountGroupTotal(
                    groupAccounts.map((account) => account.account_id),
                    accountSnapshots,
                    displayCurrency,
                  )}
                  currency={displayCurrency}
                />
              </Box>
              <Box
                component="ul"
                // Explicit role: Safari drops list semantics once list-style is removed.
                role="list"
                aria-labelledby={id}
                sx={{
                  listStyle: "none",
                  m: 0,
                  p: 0,
                  borderRadius: "3px",
                  background: `linear-gradient(90deg, ${alpha(color, washStart)} 0%, ${alpha(color, washMid)} 42%, ${alpha(color, 0)} 100%)`,
                }}
              >
                {groupAccounts.map((account) => (
                  <AccountRow
                    key={account.account_id}
                    account={account}
                    group={group}
                    ruleColor={alpha(color, 0.2)}
                    currencyCode={mode === "account" ? account.currency : displayCurrency}
                    snapshot={snapshots.get(account.account_id)}
                  />
                ))}
              </Box>
            </Box>
          );
        })}
      </Stack>
    </Panel>
  );
}

/** One aligned account row; identifiers and freshness sit behind a native
 * disclosure so the list scans as names and balances first. */
function AccountRow({
  account,
  group,
  ruleColor,
  currencyCode,
  snapshot,
}: {
  readonly account: AccountSummary;
  readonly group: OverviewKindGroup;
  readonly ruleColor: string;
  readonly currencyCode: string;
  readonly snapshot: AccountBalanceSnapshot | undefined;
}): React.JSX.Element {
  const { t } = useTranslation("overview");
  const meta = [account.provider, accountKindLabel(account.kind), account.entity_name]
    .filter((part) => part !== "")
    .join(" · ");

  return (
    <Box
      component="li"
      data-kind-group={group}
      sx={{
        borderBottom: "1px solid",
        borderColor: ruleColor,
        "&:last-of-type": { border: 0 },
      }}
    >
      <Box component="details" sx={{ "&[open] .accountChevron": { transform: "rotate(90deg)" } }}>
        {/* <summary> only permits phrasing content, so every inner box is a span. */}
        <Box
          component="summary"
          sx={{
            display: "grid",
            gridTemplateColumns: accountRowColumns,
            columnGap: 1.5,
            alignItems: "center",
            minHeight: "2.75rem",
            px: 1,
            py: 1.25,
            borderRadius: 2,
            cursor: "pointer",
            listStyle: "none",
            "&::-webkit-details-marker": { display: "none" },
            "&:hover": { bgcolor: "action.hover" },
            "&:focus-visible": {
              outline: "2px solid",
              outlineColor: "primary.main",
              outlineOffset: "-2px",
            },
          }}
        >
          <Box component="span" sx={{ minWidth: 0 }}>
            <Box component="span" title={account.name} sx={{ ...ellipsis, fontWeight: 500 }}>
              {account.name}
            </Box>
            <Box
              component="span"
              title={meta}
              sx={{ ...ellipsis, color: "text.secondary", fontSize: "0.8rem" }}
            >
              {meta}
            </Box>
          </Box>
          <Box component="span" sx={{ textAlign: "right" }}>
            <Box
              component="span"
              title={
                snapshot
                  ? t("accounts.balanceAsOf", { date: displayIsoDate(snapshot.asOf) })
                  : undefined
              }
              sx={{ display: "block", fontWeight: 500, fontVariantNumeric: "tabular-nums" }}
            >
              {balanceLabel(snapshot, currencyCode)}
            </Box>
            <Box component="span" sx={{ display: "block", fontSize: "0.8rem" }}>
              <DeltaValue snapshot={snapshot} currencyCode={currencyCode} />
            </Box>
          </Box>
          <LineIcon
            name="right"
            className="accountChevron"
            aria-hidden="true"
            sx={{
              color: "text.secondary",
              fontSize: "1.1rem",
              "@media (prefers-reduced-motion: no-preference)": {
                transition: "transform 160ms cubic-bezier(0.16, 1, 0.3, 1)",
              },
            }}
          />
        </Box>
        <Box
          component="dl"
          sx={{
            display: "grid",
            gridTemplateColumns: "auto minmax(0, 1fr)",
            columnGap: 2,
            rowGap: 0.5,
            m: 0,
            px: 1,
            pb: 1.5,
            fontSize: "0.8rem",
            "& dt": { color: "text.secondary" },
            "& dd": { m: 0, minWidth: 0, overflowWrap: "anywhere" },
            // The global .mono class shrinks to 0.85em, too small at this size.
            "& .mono": { fontSize: "inherit" },
          }}
        >
          <dt>{t("accounts.details.iban")}</dt>
          <Box component="dd" className="mono">
            {account.iban_masked === "" ? (
              <Box component="span" aria-label={t("accounts.details.ibanNotApplicable")}>
                —
              </Box>
            ) : (
              account.iban_masked
            )}
          </Box>
          <dt>{t("accounts.details.currency")}</dt>
          <dd>{account.currency}</dd>
          <dt>{t("accounts.details.lastImport")}</dt>
          <dd>
            <LastUpdated value={account.last_updated_at} />
          </dd>
          <dt>{t("accounts.details.balanceChanged")}</dt>
          <dd>
            <BalanceChanged value={account.balance_changed_on} />
          </dd>
        </Box>
      </Box>
    </Box>
  );
}
