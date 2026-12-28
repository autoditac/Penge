import { useMemo, useState } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Stack from "@mui/material/Stack";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useTranslation } from "react-i18next";

import type {
  HouseholdExpenseDriverNode,
  HouseholdExpenseDriversResponse,
} from "../../api/schemas";
import { useDisplayCurrency } from "../../displayCurrency";
import { householdCategoryDisplayName } from "../../household/defaultCategories";
import type { ReportCurrencyPair } from "../../household/reporting";
import { displayIsoDate, formatExactDecimal, numberFormat } from "../../i18n/format";
import { formatCompact, formatMoney, parseDecimal } from "../../money";
import type { Currency } from "../../money";
import { chartTextColor } from "../../theme";
import { paletteTokens } from "../../theme/tokens";
import type { EChartOption } from "../EChart";
import { EChart } from "../EChart";
import { LineIcon } from "../LineIcon";
import { ReportingAmount } from "./ReportingAmount";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  MetricCard,
  Panel,
  Pill,
  TableScroll,
} from "../primitives";
import type { Tone } from "../primitives";

export type UnclassifiedExpensesSummary = {
  readonly count: number;
  readonly amount: ReportCurrencyPair;
};

type ExpenseDriversPanelProps = {
  readonly data: HouseholdExpenseDriversResponse | undefined;
  readonly loading: boolean;
  readonly error: Error | null;
  readonly onRetry: () => void;
  readonly onDrilldownCategory: (categoryId: string, since: string, until: string) => void;
  /** Actual net expenses in the selected period, keyed by category id. */
  readonly periodTotalsByCategory?: ReadonlyMap<string, ReportCurrencyPair> | undefined;
  /** Optional global category filter to scope the displayed expense rows. */
  readonly selectedCategoryId?: string | null | undefined;
  /** Unclassified expenses in the active scope so totals reconcile with headline net expenses. */
  readonly unclassifiedExpenses?: UnclassifiedExpensesSummary | null | undefined;
  readonly onReviewUnclassified?: (() => void) | undefined;
};

type CurrencyKey = "eur" | "dkk";

function ccyKey(currency: Currency): CurrencyKey {
  return currency === "EUR" ? "eur" : "dkk";
}

function formatRate(
  pair: HouseholdExpenseDriversResponse["summary"]["current_monthly"],
  currency: Currency,
  unavailableLabel: string,
  signed = false,
): string {
  const rate = pair[ccyKey(currency)];
  if (!rate.complete || rate.amount === null) {
    return unavailableLabel;
  }
  const numeric = parseDecimal(rate.amount);
  if (numeric === null) {
    return unavailableLabel;
  }
  const formatted = formatMoney(Math.abs(numeric), currency);
  if (!signed) {
    return formatMoney(numeric, currency);
  }
  if (numeric > 0) {
    return `+${formatted}`;
  }
  if (numeric < 0) {
    return `−${formatted}`;
  }
  return formatted;
}

function formatPercent(
  pair: HouseholdExpenseDriversResponse["summary"]["delta_pct"],
  currency: Currency,
): string | null {
  const raw = pair[ccyKey(currency)];
  if (raw === null) {
    return null;
  }
  const numeric = parseDecimal(raw);
  if (numeric === null) {
    return null;
  }
  const sign = numeric > 0 ? "+" : numeric < 0 ? "−" : "";
  const formatted = numberFormat({
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(Math.abs(numeric));
  return `${sign}${formatted}%`;
}

function numericRate(
  pair: HouseholdExpenseDriversResponse["summary"]["current_monthly"],
  currency: Currency,
): number | null {
  const rate = pair[ccyKey(currency)];
  return rate.complete && rate.amount !== null ? parseDecimal(rate.amount) : null;
}

function isRateNonZeroOrIncomplete(
  pair: HouseholdExpenseDriversResponse["summary"]["current_monthly"],
): boolean {
  for (const leg of [pair.eur, pair.dkk]) {
    if (!leg.complete) {
      return true;
    }
    const parsed = leg.amount === null ? null : parseDecimal(leg.amount);
    if (parsed !== null && parsed !== 0) {
      return true;
    }
  }
  return false;
}

function isPairNonZeroOrIncomplete(pair: ReportCurrencyPair | undefined): boolean {
  if (pair === undefined) {
    return false;
  }
  for (const leg of [pair.eur, pair.dkk]) {
    if (!leg.complete) {
      return true;
    }
    const parsed = leg.amount === null ? null : parseDecimal(leg.amount);
    if (parsed !== null && parsed !== 0) {
      return true;
    }
  }
  return false;
}

function findDriverNode(
  nodes: readonly HouseholdExpenseDriverNode[],
  categoryId: string,
): HouseholdExpenseDriverNode | null {
  for (const node of nodes) {
    if (node.category_id === categoryId) {
      return node;
    }
    const nested = findDriverNode(node.children, categoryId);
    if (nested !== null) {
      return nested;
    }
  }
  return null;
}

function pruneZeroDrivers(
  nodes: readonly HouseholdExpenseDriverNode[],
  periodTotalsByCategory?: ReadonlyMap<string, ReportCurrencyPair>,
): readonly HouseholdExpenseDriverNode[] {
  const result: HouseholdExpenseDriverNode[] = [];
  for (const node of nodes) {
    const activeChildren = pruneZeroDrivers(node.children, periodTotalsByCategory);
    const hasActivity =
      node.transaction_count > 0 ||
      isPairNonZeroOrIncomplete(periodTotalsByCategory?.get(node.category_id)) ||
      isRateNonZeroOrIncomplete(node.current_monthly) ||
      isRateNonZeroOrIncomplete(node.baseline_median) ||
      activeChildren.length > 0;
    if (hasActivity) {
      result.push(
        activeChildren.length === node.children.length
          ? node
          : { ...node, children: [...activeChildren] },
      );
    }
  }
  return result;
}

function statusTone(status: HouseholdExpenseDriverNode["status"]): Tone {
  switch (status) {
    case "one_off":
      return "watch";
    case "above_normal":
      return "critical";
    case "below_normal":
      return "good";
    default:
      return "neutral";
  }
}

export function ExpenseDriversPanel({
  data,
  loading,
  error,
  onRetry,
  onDrilldownCategory,
  periodTotalsByCategory,
  selectedCategoryId = null,
  unclassifiedExpenses = null,
  onReviewUnclassified,
}: ExpenseDriversPanelProps): React.JSX.Element {
  const { t } = useTranslation("household");
  const currency = useDisplayCurrency();
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());

  const scopedCategories = useMemo(() => {
    if (data === undefined) {
      return [];
    }
    if (selectedCategoryId !== null) {
      const matched = findDriverNode(data.categories, selectedCategoryId);
      return matched === null ? [] : pruneZeroDrivers([matched], periodTotalsByCategory);
    }
    return pruneZeroDrivers(data.categories, periodTotalsByCategory);
  }, [data, periodTotalsByCategory, selectedCategoryId]);

  const effectiveExpandedIds = useMemo(() => {
    if (selectedCategoryId === null) {
      return expandedIds;
    }
    const next = new Set(expandedIds);
    next.add(selectedCategoryId);
    return next;
  }, [expandedIds, selectedCategoryId]);

  const showUnclassifiedRow =
    selectedCategoryId === null && unclassifiedExpenses !== null && unclassifiedExpenses.count > 0;

  function toggleExpanded(categoryId: string): void {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(categoryId)) {
        next.delete(categoryId);
      } else {
        next.add(categoryId);
      }
      return next;
    });
  }

  return (
    <Panel title={t("drivers.title")}>
      <Stack spacing={2} sx={{ minWidth: 0 }}>
        <Typography variant="body2" color="text.secondary">
          {t("drivers.subtitle")}
        </Typography>

        {loading ? (
          <LoadingState label={t("drivers.loading")} />
        ) : error !== null ? (
          <ErrorState label={t("drivers.loading")} error={error} onRetry={onRetry} />
        ) : data === undefined || (scopedCategories.length === 0 && !showUnclassifiedRow) ? (
          <EmptyState label={t("drivers.empty")} />
        ) : (
          <Stack spacing={2} sx={{ minWidth: 0 }}>
            <Typography variant="body2" color="text.secondary">
              {data.baseline_since !== null && data.baseline_until !== null
                ? t("drivers.windowCaption", {
                    since: displayIsoDate(data.filters.since),
                    until: displayIsoDate(data.filters.until),
                    months: data.baseline_month_count,
                    baseSince: displayIsoDate(data.baseline_since),
                    baseUntil: displayIsoDate(data.baseline_until),
                  })
                : t("drivers.windowCaptionNoBaseline", {
                    since: displayIsoDate(data.filters.since),
                    until: displayIsoDate(data.filters.until),
                  })}
            </Typography>
            {selectedCategoryId === null ? (
              <DriversSummaryStrip data={data} currency={currency} />
            ) : null}
            <DriversDivergingChart
              categories={scopedCategories}
              currency={currency}
              onSelectCategory={(categoryId) =>
                onDrilldownCategory(categoryId, data.filters.since, data.filters.until)
              }
            />
            <DriversCategoryTable
              categories={scopedCategories}
              currency={currency}
              expandedIds={effectiveExpandedIds}
              onToggleExpanded={toggleExpanded}
              onSelectCategory={(categoryId) =>
                onDrilldownCategory(categoryId, data.filters.since, data.filters.until)
              }
              periodTotalsByCategory={periodTotalsByCategory}
              unclassifiedExpenses={showUnclassifiedRow ? unclassifiedExpenses : null}
              onReviewUnclassified={onReviewUnclassified}
            />
          </Stack>
        )}
      </Stack>
    </Panel>
  );
}

function DriversSummaryStrip({
  data,
  currency,
}: {
  readonly data: HouseholdExpenseDriversResponse;
  readonly currency: Currency;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  const unavailable = t("drivers.metrics.unavailable");
  const { summary } = data;
  const oneOffValue = numericRate(summary.one_off_impact_monthly, currency);
  const deltaValue = numericRate(summary.delta_monthly, currency);
  const p25Text = formatRate(summary.baseline_p25, currency, unavailable);
  const p75Text = formatRate(summary.baseline_p75, currency, unavailable);
  const deltaPct = formatPercent(summary.delta_pct, currency);
  const deltaTone: Tone =
    deltaValue === null
      ? "neutral"
      : deltaValue > 0
        ? "watch"
        : deltaValue < 0
          ? "good"
          : "neutral";
  const currentMonthlyText = formatRate(summary.current_monthly, currency, unavailable);
  const medianText = formatRate(summary.baseline_median, currency, unavailable);
  const deltaText = formatRate(summary.delta_monthly, currency, unavailable, true);

  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: { xs: "1fr", sm: "repeat(3, minmax(0, 1fr))" },
        gap: 1.5,
      }}
    >
      <MetricCard
        label={t("drivers.metrics.currentMonthly")}
        tone="info"
        {...(oneOffValue !== null && oneOffValue > 0
          ? {
              detail: t("drivers.metrics.exOneOffs", {
                amount: formatRate(summary.current_ex_one_offs_monthly, currency, unavailable),
              }),
            }
          : {})}
      >
        {t("drivers.metrics.perMonth", { amount: currentMonthlyText })}
      </MetricCard>
      <MetricCard
        label={t("drivers.metrics.baselineMedian")}
        tone="neutral"
        {...(data.baseline_month_count > 0
          ? {
              detail: t("drivers.metrics.normalRange", {
                p25: p25Text,
                p75: p75Text,
                months: data.baseline_month_count,
              }),
            }
          : {})}
      >
        {data.baseline_month_count > 0
          ? t("drivers.metrics.perMonth", { amount: medianText })
          : "—"}
      </MetricCard>
      <MetricCard
        label={t("drivers.metrics.delta")}
        tone={deltaTone}
        {...(oneOffValue !== null && oneOffValue > 0
          ? {
              detail: t("drivers.metrics.oneOffShare", {
                amount: formatRate(summary.one_off_impact_monthly, currency, unavailable),
              }),
            }
          : {})}
      >
        {data.baseline_month_count > 0
          ? `${t("drivers.metrics.perMonth", { amount: deltaText })}${deltaPct === null ? "" : ` (${deltaPct})`}`
          : "—"}
      </MetricCard>
    </Box>
  );
}

function DriversDivergingChart({
  categories,
  currency,
  onSelectCategory,
}: {
  readonly categories: readonly HouseholdExpenseDriverNode[];
  readonly currency: Currency;
  readonly onSelectCategory: (categoryId: string) => void;
}): React.JSX.Element | null {
  const { t } = useTranslation("household");
  const theme = useTheme();
  const tokens = paletteTokens[theme.palette.mode];
  const textColor = chartTextColor();

  const ranked = useMemo(() => {
    const withDelta = categories
      .map((node) => ({
        node,
        label: householdCategoryDisplayName(node.category_id, node.name),
        delta: numericRate(node.delta_monthly, currency),
      }))
      .filter(
        (item): item is { node: HouseholdExpenseDriverNode; label: string; delta: number } =>
          item.delta !== null && item.delta !== 0,
      )
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
      .slice(0, 8)
      // Order highest positive delta at the top (ECharts y-axis renders index 0 at bottom).
      .sort((a, b) => a.delta - b.delta);
    return withDelta;
  }, [categories, currency]);

  if (ranked.length === 0) {
    return null;
  }

  const option: EChartOption = {
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      valueFormatter: (value) => {
        if (typeof value !== "number" || !Number.isFinite(value)) {
          return "—";
        }
        const sign = value > 0 ? "+" : value < 0 ? "−" : "";
        return `${sign}${formatMoney(Math.abs(value), currency)}`;
      },
    },
    grid: { left: 130, right: 24, top: 12, bottom: 28 },
    xAxis: {
      type: "value",
      axisLabel: {
        color: textColor,
        formatter: (value: number) => formatCompact(value),
      },
      splitLine: { lineStyle: { color: tokens.border } },
    },
    yAxis: {
      type: "category",
      data: ranked.map(({ label }) => label),
      axisLabel: { color: textColor },
      axisLine: { lineStyle: { color: tokens.border } },
    },
    series: [
      {
        type: "bar",
        barMaxWidth: 20,
        data: ranked.map(({ node, delta }) => ({
          value: delta,
          itemStyle: {
            color: delta < 0 ? tokens.good : node.is_one_off ? tokens.watch : tokens.critical,
            borderRadius: delta >= 0 ? [0, 3, 3, 0] : [3, 0, 0, 3],
          },
        })),
      },
    ],
  };

  const chartHeight = Math.max(180, ranked.length * 32 + 44);

  return (
    <Box sx={{ minWidth: 0, maxWidth: "100%", overflow: "hidden" }}>
      <Stack direction="row" spacing={1.5} sx={{ mb: 0.75, flexWrap: "wrap" }}>
        <LegendSwatch color={tokens.critical} label={t("drivers.chartLegendAbove")} />
        <LegendSwatch color={tokens.watch} label={t("drivers.chartLegendOneOff")} />
        <LegendSwatch color={tokens.good} label={t("drivers.chartLegendBelow")} />
      </Stack>
      <EChart
        option={option}
        ariaLabel={t("drivers.chartLabel", { currency })}
        height={chartHeight}
        onDataPointClick={(dataIndex) => {
          const item = ranked[dataIndex];
          if (item !== undefined) {
            onSelectCategory(item.node.category_id);
          }
        }}
      />
    </Box>
  );
}

function LegendSwatch({
  color,
  label,
}: {
  readonly color: string;
  readonly label: string;
}): React.JSX.Element {
  return (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: "center" }}>
      <Box sx={{ width: 10, height: 10, borderRadius: "2px", bgcolor: color }} />
      <Typography variant="caption" color="text.secondary">
        {label}
      </Typography>
    </Stack>
  );
}

type VisibleDriverRow = {
  readonly node: HouseholdExpenseDriverNode;
  readonly depth: number;
};

function flattenVisibleDrivers(
  nodes: readonly HouseholdExpenseDriverNode[],
  expandedIds: ReadonlySet<string>,
  depth = 0,
): readonly VisibleDriverRow[] {
  const rows: VisibleDriverRow[] = [];
  for (const node of nodes) {
    rows.push({ node, depth });
    if (node.children.length > 0 && expandedIds.has(node.category_id)) {
      rows.push(...flattenVisibleDrivers(node.children, expandedIds, depth + 1));
    }
  }
  return rows;
}

function DriversCategoryTable({
  categories,
  currency,
  expandedIds,
  onToggleExpanded,
  onSelectCategory,
  periodTotalsByCategory,
  unclassifiedExpenses,
  onReviewUnclassified,
}: {
  readonly categories: readonly HouseholdExpenseDriverNode[];
  readonly currency: Currency;
  readonly expandedIds: ReadonlySet<string>;
  readonly onToggleExpanded: (categoryId: string) => void;
  readonly onSelectCategory: (categoryId: string) => void;
  readonly periodTotalsByCategory?: ReadonlyMap<string, ReportCurrencyPair> | undefined;
  readonly unclassifiedExpenses?: UnclassifiedExpensesSummary | null | undefined;
  readonly onReviewUnclassified?: (() => void) | undefined;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  const unavailable = t("drivers.metrics.unavailable");
  const rows = flattenVisibleDrivers(categories, expandedIds);

  return (
    <TableScroll>
      <Table size="small" aria-label={t("drivers.tableLabel")}>
        <TableHead>
          <TableRow>
            <TableCell>{t("drivers.columns.category")}</TableCell>
            <TableCell align="right">{t("drivers.columns.total")}</TableCell>
            <TableCell align="right">{t("drivers.columns.currentMonthly")}</TableCell>
            <TableCell align="right">{t("drivers.columns.baselineMedian")}</TableCell>
            <TableCell align="right">{t("drivers.columns.delta")}</TableCell>
            <TableCell>{t("drivers.columns.trend")}</TableCell>
            <TableCell>{t("drivers.columns.signal")}</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map(({ node, depth }) => {
            const label = householdCategoryDisplayName(node.category_id, node.name);
            const expanded = expandedIds.has(node.category_id);
            const periodTotal = periodTotalsByCategory?.get(node.category_id);
            const deltaNumeric = numericRate(node.delta_monthly, currency);
            const deltaPct = formatPercent(node.delta_pct, currency);
            const p25Text = formatRate(node.baseline_p25, currency, unavailable);
            const p75Text = formatRate(node.baseline_p75, currency, unavailable);
            const topShare = node.top_transaction?.share_of_gross_pct[ccyKey(currency)] ?? null;
            const topLabel =
              node.top_transaction?.description ?? node.top_transaction?.counterparty ?? "";

            return (
              <TableRow key={node.category_id} hover>
                <TableCell sx={{ pl: 1.5 + depth * 2.5 }}>
                  <Stack direction="row" spacing={0.25} sx={{ alignItems: "center" }}>
                    {node.children.length > 0 ? (
                      <IconButton
                        size="small"
                        aria-expanded={expanded}
                        aria-label={
                          expanded
                            ? t("drivers.collapseCategory", { name: label })
                            : t("drivers.expandCategory", { name: label })
                        }
                        onClick={() => onToggleExpanded(node.category_id)}
                      >
                        <LineIcon
                          name="chevron"
                          sx={{
                            transform: expanded ? "rotate(90deg)" : undefined,
                            transition: "transform 120ms ease",
                          }}
                        />
                      </IconButton>
                    ) : (
                      <Box sx={{ width: 28, flexShrink: 0 }} />
                    )}
                    <Button
                      variant="text"
                      size="small"
                      onClick={() => onSelectCategory(node.category_id)}
                      sx={{
                        textTransform: "none",
                        fontWeight: depth === 0 ? 600 : 400,
                        justifyContent: "flex-start",
                        textAlign: "left",
                        minWidth: 0,
                      }}
                    >
                      {label}
                    </Button>
                  </Stack>
                </TableCell>
                <TableCell align="right" sx={{ fontWeight: depth === 0 ? 600 : 400 }}>
                  {periodTotal !== undefined ? (
                    <ReportingAmount eur={periodTotal.eur} dkk={periodTotal.dkk} />
                  ) : (
                    "—"
                  )}
                </TableCell>
                <TableCell align="right">
                  {formatRate(node.current_monthly, currency, unavailable)}
                </TableCell>
                <TableCell align="right">
                  <Typography variant="body2">
                    {formatRate(node.baseline_median, currency, "—")}
                  </Typography>
                  {node.baseline_p25[ccyKey(currency)].complete &&
                  node.baseline_p75[ccyKey(currency)].complete ? (
                    <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                      {`${p25Text} – ${p75Text}`}
                    </Typography>
                  ) : null}
                </TableCell>
                <TableCell
                  align="right"
                  sx={{
                    color:
                      deltaNumeric === null
                        ? "text.secondary"
                        : deltaNumeric > 0
                          ? node.is_one_off
                            ? "warning.main"
                            : "error.main"
                          : deltaNumeric < 0
                            ? "success.main"
                            : "text.secondary",
                    fontWeight: 600,
                  }}
                >
                  <Typography variant="body2" sx={{ fontWeight: "inherit", color: "inherit" }}>
                    {formatRate(node.delta_monthly, currency, "—", true)}
                  </Typography>
                  {deltaPct !== null ? (
                    <Typography variant="caption" sx={{ display: "block", color: "inherit" }}>
                      {deltaPct}
                    </Typography>
                  ) : null}
                </TableCell>
                <TableCell>
                  <DriverSparkline name={label} node={node} currency={currency} />
                </TableCell>
                <TableCell>
                  <Stack spacing={0.25} sx={{ alignItems: "flex-start" }}>
                    <Pill tone={statusTone(node.status)}>{t(`drivers.status.${node.status}`)}</Pill>
                    {node.is_one_off && topShare !== null ? (
                      <Typography variant="caption" color="text.secondary">
                        {t("drivers.oneOffDetail", {
                          share: formatExactDecimal(topShare),
                          label: topLabel,
                        })}
                      </Typography>
                    ) : null}
                  </Stack>
                </TableCell>
              </TableRow>
            );
          })}
          {unclassifiedExpenses !== null && unclassifiedExpenses !== undefined ? (
            <TableRow hover>
              <TableCell sx={{ pl: 1.5 }}>
                <Stack direction="row" spacing={0.25} sx={{ alignItems: "center" }}>
                  <Box sx={{ width: 28, flexShrink: 0 }} />
                  <Box>
                    {onReviewUnclassified !== undefined ? (
                      <Button
                        variant="text"
                        size="small"
                        onClick={onReviewUnclassified}
                        sx={{
                          textTransform: "none",
                          fontWeight: 600,
                          justifyContent: "flex-start",
                          textAlign: "left",
                          minWidth: 0,
                        }}
                      >
                        {t("drivers.unclassifiedTitle")}
                      </Button>
                    ) : (
                      <Typography variant="body2" sx={{ fontWeight: 600 }}>
                        {t("drivers.unclassifiedTitle")}
                      </Typography>
                    )}
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      sx={{ display: "block", pl: onReviewUnclassified !== undefined ? 1 : 0 }}
                    >
                      {t("drivers.unclassifiedCount", { count: unclassifiedExpenses.count })}
                    </Typography>
                  </Box>
                </Stack>
              </TableCell>
              <TableCell align="right" sx={{ fontWeight: 600 }}>
                <ReportingAmount
                  eur={unclassifiedExpenses.amount.eur}
                  dkk={unclassifiedExpenses.amount.dkk}
                />
              </TableCell>
              <TableCell align="right">—</TableCell>
              <TableCell align="right">—</TableCell>
              <TableCell align="right">—</TableCell>
              <TableCell>—</TableCell>
              <TableCell>
                <Pill tone="watch">{t("drivers.unclassifiedBadge")}</Pill>
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
    </TableScroll>
  );
}

function DriverSparkline({
  name,
  node,
  currency,
}: {
  readonly name: string;
  readonly node: HouseholdExpenseDriverNode;
  readonly currency: Currency;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  const theme = useTheme();
  const tokens = paletteTokens[theme.palette.mode];
  const key = ccyKey(currency);
  const values = node.sparkline.map((point) => {
    const amount = point.net_expenses?.[key];
    return amount !== undefined && amount.complete && amount.amount !== null
      ? parseDecimal(amount.amount)
      : null;
  });
  const median = numericRate(node.baseline_median, currency);
  const p25 = numericRate(node.baseline_p25, currency);
  const p75 = numericRate(node.baseline_p75, currency);

  const finiteValues = values.filter((v): v is number => v !== null);
  const minVal = Math.min(0, ...finiteValues, median ?? 0, p25 ?? 0);
  const rawMax = Math.max(0, ...finiteValues, median ?? 0, p75 ?? 0);
  const maxVal = rawMax === minVal ? minVal + 1 : rawMax;
  const span = maxVal - minVal;
  const width = 96;
  const height = 26;
  const padY = 2;
  const plotHeight = height - padY * 2;
  const yOf = (value: number): number => padY + ((maxVal - value) / span) * plotHeight;
  const zeroY = yOf(0);
  const count = Math.max(1, values.length);
  const slotWidth = width / count;
  const barWidth = Math.max(2, slotWidth - 2);
  const medianY = median !== null ? yOf(median) : null;

  return (
    <Box
      component="svg"
      role="img"
      aria-label={t("drivers.sparklineLabel", { name })}
      viewBox={`0 0 ${width} ${height}`}
      sx={{ width, height, display: "block", overflow: "visible" }}
    >
      {minVal < 0 ? (
        <line x1={0} y1={zeroY} x2={width} y2={zeroY} stroke={tokens.border} strokeWidth={1} />
      ) : null}
      {values.map((value, index) => {
        if (value === null) {
          return null;
        }
        const valueY = yOf(value);
        const topY = value >= 0 ? Math.min(valueY, zeroY - 1) : zeroY;
        const barHeight = value === 0 ? 1 : Math.max(2, Math.abs(valueY - zeroY));
        const fill =
          value < 0
            ? tokens.good
            : p75 !== null && value > p75
              ? tokens.watch
              : p25 !== null && value < p25
                ? tokens.good
                : tokens.textMuted;
        return (
          <rect
            key={node.sparkline[index]?.month ?? index}
            x={index * slotWidth + 1}
            y={value === 0 ? zeroY - 0.5 : topY}
            width={barWidth}
            height={barHeight}
            rx={1}
            fill={fill}
            opacity={index >= count - 3 ? 0.95 : 0.55}
          />
        );
      })}
      {medianY !== null ? (
        <line
          x1={0}
          y1={medianY}
          x2={width}
          y2={medianY}
          stroke={tokens.text}
          strokeWidth={1}
          strokeDasharray="2 2"
          opacity={0.65}
        />
      ) : null}
    </Box>
  );
}
