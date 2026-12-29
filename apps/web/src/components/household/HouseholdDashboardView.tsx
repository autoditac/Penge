import { useMemo } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import Stack from "@mui/material/Stack";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";
import { useTheme } from "@mui/material/styles";
import { useTranslation } from "react-i18next";

import type { EChartOption } from "../EChart";
import { EChart } from "../EChart";
import { HouseholdFilters } from "./HouseholdFilters";
import { ReportingAmount } from "./ReportingAmount";
import type { ReportCurrencyAmount } from "./ReportingAmount";
import { ExpenseDriversPanel } from "./ExpenseDriversPanel";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  Panel,
  SegmentedControl,
  TableScroll,
} from "../primitives";
import type { SegmentedOption } from "../primitives";
import type {
  HouseholdCategoryRollup,
  HouseholdReportData,
  HouseholdTrendPoint,
  ReportCurrencyPair,
} from "../../household/reporting";
import {
  categoryDrilldownFilters,
  householdSummaryChartSeries,
  householdTrendSeries,
  periodDrilldownFilters,
  reportCurrencyView,
} from "../../household/reporting";
import type {
  HouseholdFilterOptions,
  HouseholdFilters as HouseholdFilterValues,
  HouseholdGranularity,
} from "../../household/types";
import { formatCompact, formatMoney, parseDecimal } from "../../money";
import { formatHouseholdSourceAmount } from "../../household/money";
import { displayHouseholdCount } from "../../household/display";
import { displayIsoDate } from "../../i18n/format";
import type {
  HouseholdExpenseDriversResponse,
  HouseholdReportTransaction,
} from "../../api/schemas";
import { useDisplayCurrency } from "../../displayCurrency";
import type { Currency } from "../../money";
import { chartPalette, chartTextColor } from "../../theme";
import { paletteTokens } from "../../theme/tokens";
import type { TimeframeChoice } from "../../timeframe";

const granularities = ["day", "month", "year"] as const satisfies readonly HouseholdGranularity[];

type HouseholdDashboardViewProps = {
  readonly filters: HouseholdFilterValues;
  readonly timeframePreset: TimeframeChoice;
  readonly filterOptions: HouseholdFilterOptions;
  readonly report: HouseholdReportData;
  readonly onFiltersChange: (filters: HouseholdFilterValues, preset: TimeframeChoice) => void;
  readonly onDrilldown: (filters: HouseholdFilterValues) => void;
  readonly showPkvToggle?: boolean | undefined;
  readonly hidePkv?: boolean | undefined;
  readonly onHidePkvChange?: ((hide: boolean) => void) | undefined;
  readonly onReviewUnclassified?: (() => void) | undefined;
  readonly transactions?: readonly HouseholdReportTransaction[] | undefined;
  readonly transactionTotal?: number | undefined;
  readonly transactionOffset?: number | undefined;
  readonly onLoadMoreTransactions?: (() => void) | undefined;
  readonly showTransactions?: boolean | undefined;
  readonly transactionsLoading?: boolean | undefined;
  readonly transactionsError?: Error | null | undefined;
  readonly onRetryTransactions?: (() => void) | undefined;
  readonly driversData?: HouseholdExpenseDriversResponse | undefined;
  readonly driversLoading?: boolean | undefined;
  readonly driversError?: Error | null | undefined;
  readonly onRetryDrivers?: (() => void) | undefined;
};

function isAmountNonZeroOrIncomplete(amount: ReportCurrencyAmount): boolean {
  if (!amount.complete) {
    return true;
  }
  const parsed = amount.amount === null ? null : parseDecimal(amount.amount);
  return parsed !== null && parsed !== 0;
}

function isPairNonZeroOrIncomplete(pair: ReportCurrencyPair): boolean {
  return isAmountNonZeroOrIncomplete(pair.eur) || isAmountNonZeroOrIncomplete(pair.dkk);
}

function hasPeriodActivity(point: HouseholdTrendPoint): boolean {
  return (
    isPairNonZeroOrIncomplete(point.income) ||
    isPairNonZeroOrIncomplete(point.netExpenses) ||
    isPairNonZeroOrIncomplete(point.surplus)
  );
}

function subtractCurrencyAmounts(
  total: ReportCurrencyAmount,
  parts: readonly ReportCurrencyAmount[],
): ReportCurrencyAmount {
  const complete = total.complete && parts.every((part) => part.complete);
  const totalValue = parseDecimal(total.amount ?? total.knownSubtotal) ?? 0;
  const partsSum = parts.reduce(
    (sum, part) => sum + (parseDecimal(part.amount ?? part.knownSubtotal) ?? 0),
    0,
  );
  const diff = Math.round((totalValue - partsSum) * 100) / 100;
  const formatted = diff.toFixed(2);
  return complete
    ? { complete: true, amount: formatted, knownSubtotal: formatted }
    : { complete: false, amount: null, knownSubtotal: formatted };
}

function computeUnclassifiedIncome(
  report: HouseholdReportData,
  filters: HouseholdFilterValues,
): { readonly count: number; readonly amount: ReportCurrencyPair } | null {
  if (filters.categoryId !== null) {
    return null;
  }
  const rootIncomeCategories = report.categories.filter(
    (category) => category.kind === "income" && category.depth === 0,
  );
  const eur = subtractCurrencyAmounts(
    report.current.income.eur,
    rootIncomeCategories.map((category) => category.totals.income.eur),
  );
  const dkk = subtractCurrencyAmounts(
    report.current.income.dkk,
    rootIncomeCategories.map((category) => category.totals.income.dkk),
  );
  const count = Math.max(
    0,
    report.coverage.unclassifiedTransactionCount - report.coverage.unclassifiedExpenseCount,
  );
  const eurValue = parseDecimal(eur.amount ?? eur.knownSubtotal) ?? 0;
  const dkkValue = parseDecimal(dkk.amount ?? dkk.knownSubtotal) ?? 0;
  if (count === 0 && eurValue <= 0 && dkkValue <= 0 && eur.complete && dkk.complete) {
    return null;
  }
  return { count, amount: { eur, dkk } };
}

export function HouseholdDashboardView({
  filters,
  timeframePreset,
  filterOptions,
  report,
  onFiltersChange,
  onDrilldown,
  showPkvToggle = false,
  hidePkv = false,
  onHidePkvChange,
  onReviewUnclassified,
  transactions,
  transactionTotal,
  transactionOffset = 0,
  onLoadMoreTransactions,
  showTransactions = false,
  transactionsLoading = false,
  transactionsError = null,
  onRetryTransactions,
  driversData,
  driversLoading = false,
  driversError = null,
  onRetryDrivers,
}: HouseholdDashboardViewProps): React.JSX.Element {
  const { t } = useTranslation("household");
  const granularityOptions: readonly SegmentedOption<HouseholdGranularity>[] = granularities.map(
    (granularity) => ({ value: granularity, label: t(`filters.granularity.${granularity}`) }),
  );
  const periodTotalsByCategory = useMemo(
    () =>
      new Map<string, ReportCurrencyPair>(
        report.categories.map((category) => [category.id, category.totals.netExpenses]),
      ),
    [report.categories],
  );
  const incomeCategories = useMemo(
    () =>
      report.categories.filter(
        (category) =>
          category.kind === "income" && isPairNonZeroOrIncomplete(category.totals.income),
      ),
    [report.categories],
  );
  const unclassifiedIncome = useMemo(
    () => computeUnclassifiedIncome(report, filters),
    [filters, report],
  );
  const selectedCategoryKind = useMemo(() => {
    if (filters.categoryId === null) {
      return null;
    }
    return report.categories.find((category) => category.id === filters.categoryId)?.kind ?? null;
  }, [filters.categoryId, report.categories]);
  const showDriversPanel =
    selectedCategoryKind !== "income" &&
    (onRetryDrivers !== undefined ||
      driversData !== undefined ||
      driversLoading ||
      driversError !== null);
  const showIncomePanel = selectedCategoryKind !== "expense";

  return (
    <>
      <Panel title={t("dashboard.filtersTitle")}>
        <HouseholdFilters
          value={filters}
          timeframePreset={timeframePreset}
          options={filterOptions}
          onChange={onFiltersChange}
          showPkvToggle={showPkvToggle}
          hidePkv={hidePkv}
          onHidePkvChange={onHidePkvChange}
        />
      </Panel>
      <Panel title={t("dashboard.summaryTitle")}>
        <SummaryChart
          current={report.current}
          previous={report.previous}
          previousSince={report.previousSince}
          change={report.change}
          historyStart={report.coverage.historyStart}
        />
      </Panel>
      <Panel
        title={t("dashboard.trendTitle")}
        actions={
          <SegmentedControl
            options={granularityOptions}
            value={filters.granularity}
            onChange={(granularity) =>
              onFiltersChange({ ...filters, granularity }, timeframePreset)
            }
            ariaLabel={t("filters.granularityLabel")}
          />
        }
      >
        {report.points.length === 0 ? (
          <EmptyState label={t("dashboard.trendEmpty")} />
        ) : (
          <TrendCharts points={report.points} filters={filters} onDrilldown={onDrilldown} />
        )}
      </Panel>
      {showDriversPanel ? (
        <ExpenseDriversPanel
          data={driversData}
          loading={driversLoading}
          error={driversError}
          onRetry={onRetryDrivers ?? (() => undefined)}
          onDrilldownCategory={(categoryId, since, until) =>
            onDrilldown({ ...filters, since, until, categoryId })
          }
          periodTotalsByCategory={periodTotalsByCategory}
          selectedCategoryId={filters.categoryId}
          unclassifiedExpenses={
            report.coverage.unclassifiedExpenseCount > 0
              ? {
                  count: report.coverage.unclassifiedExpenseCount,
                  amount: report.coverage.unclassifiedExpenseAmount,
                }
              : null
          }
          onReviewUnclassified={onReviewUnclassified}
        />
      ) : null}
      {showIncomePanel ? (
        <Panel title={t("dashboard.incomeTitle")}>
          {incomeCategories.length === 0 && unclassifiedIncome === null ? (
            <EmptyState label={t("dashboard.incomeEmpty")} />
          ) : (
            <IncomeBreakdownTable
              categories={incomeCategories}
              unclassifiedIncome={unclassifiedIncome}
              filters={filters}
              onDrilldown={onDrilldown}
              onReviewUnclassified={onReviewUnclassified}
            />
          )}
        </Panel>
      ) : null}
      {showTransactions ? (
        <Panel title={t("dashboard.transactionsTitle")}>
          {transactionsLoading ? (
            <LoadingState label={t("dashboard.transactionsState")} />
          ) : transactionsError !== null ? (
            <ErrorState
              label={t("dashboard.transactionsState")}
              error={transactionsError}
              {...(onRetryTransactions === undefined ? {} : { onRetry: onRetryTransactions })}
            />
          ) : transactions === undefined || transactions.length === 0 ? (
            <EmptyState label={t("dashboard.transactionsState")} />
          ) : (
            <TableScroll>
              <Table size="small" aria-label={t("dashboard.transactionsLabel")}>
                <TableHead>
                  <TableRow>
                    <TableCell>{t("dashboard.columns.date")}</TableCell>
                    <TableCell>{t("dashboard.columns.transaction")}</TableCell>
                    <TableCell>{t("dashboard.columns.treatment")}</TableCell>
                    <TableCell align="right">{t("dashboard.columns.bankAmount")}</TableCell>
                    <TableCell align="right">{t("dashboard.columns.matchingAllocation")}</TableCell>
                    <TableCell>{t("dashboard.columns.paymentDetail")}</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {transactions.map((transaction) => (
                    <TableRow key={transaction.transaction_id} hover>
                      <TableCell>{displayIsoDate(transaction.value_date)}</TableCell>
                      <TableCell>
                        <Typography sx={{ fontWeight: 600 }}>
                          {transaction.merchant_name ??
                            transaction.counterparty ??
                            transaction.description ??
                            t("bankTransaction")}
                        </Typography>
                        {transaction.description !== null ? (
                          <Typography variant="caption" color="text.secondary">
                            {transaction.description}
                          </Typography>
                        ) : null}
                      </TableCell>
                      <TableCell>{t(`enums.treatment.${transaction.treatment}`)}</TableCell>
                      <TableCell align="right">
                        <Typography>
                          {formatHouseholdSourceAmount(
                            transaction.signed_amount_native,
                            transaction.currency,
                          )}
                        </Typography>
                        <ReportingAmount
                          eur={reportCurrencyView(transaction.amount_reporting.eur)}
                          dkk={reportCurrencyView(transaction.amount_reporting.dkk)}
                        />
                      </TableCell>
                      <TableCell align="right">
                        <Typography>
                          {formatHouseholdSourceAmount(
                            transaction.matching_split_amount_native,
                            transaction.currency,
                          )}
                        </Typography>
                        <ReportingAmount
                          eur={reportCurrencyView(transaction.matching_split_amount_reporting.eur)}
                          dkk={reportCurrencyView(transaction.matching_split_amount_reporting.dkk)}
                        />
                      </TableCell>
                      <TableCell>
                        {transaction.payment_details.length === 0
                          ? transaction.payment_reconciliation_status === null
                            ? null
                            : t(
                                `enums.reconciliationStatus.${transaction.payment_reconciliation_status}`,
                              )
                          : transaction.payment_details
                              .map(
                                (detail) =>
                                  `${detail.merchant_name ?? t("dashboard.paymentDetailFallback")} · ${t(`enums.eventKind.${detail.event_kind}`)} · ${t(`enums.reconciliationStatus.${detail.reconciliation_status}`)}`,
                              )
                              .join("; ")}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableScroll>
          )}
          {!transactionsLoading &&
          transactions !== undefined &&
          transactionsError === null &&
          transactionTotal !== undefined ? (
            <Stack direction="row" spacing={1} sx={{ alignItems: "center", mt: 1 }}>
              <Typography color="text.secondary" aria-live="polite">
                {t("dashboard.showing", {
                  shown: displayHouseholdCount(transactionOffset + transactions.length),
                  total: displayHouseholdCount(transactionTotal),
                })}
              </Typography>
              {onLoadMoreTransactions !== undefined &&
              transactionOffset + transactions.length < transactionTotal ? (
                <Button onClick={onLoadMoreTransactions} sx={{ minHeight: 44 }}>
                  {t("dashboard.loadMore")}
                </Button>
              ) : null}
            </Stack>
          ) : null}
        </Panel>
      ) : null}
    </>
  );
}

function SummaryChart({
  current,
  previous,
  previousSince,
  change,
  historyStart,
}: {
  readonly current: HouseholdReportData["current"];
  readonly previous: HouseholdReportData["previous"];
  readonly previousSince: string;
  readonly change: HouseholdReportData["change"];
  readonly historyStart: string | null;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  const currency = useDisplayCurrency();
  const theme = useTheme();
  const tokens = paletteTokens[theme.palette.mode];
  const textColor = chartTextColor();
  const previousPeriodCovered = historyStart !== null && previousSince >= historyStart;

  const summaryItems = [
    {
      key: "income",
      label: t("metrics.income"),
      current: current.income,
      previous: previous.income,
      change: change.income,
    },
    {
      key: "netExpenses",
      label: t("metrics.netExpenses"),
      current: current.netExpenses,
      previous: previous.netExpenses,
      change: change.netExpenses,
    },
    {
      key: "surplus",
      label: t("metrics.surplus"),
      current: current.surplus,
      previous: previous.surplus,
      change: change.surplus,
    },
  ] as const;

  const option = useMemo<EChartOption>(() => {
    const series = householdSummaryChartSeries(current, previous, currency);
    const barColors = [
      tokens.good,
      tokens.watch,
      (series.current[2] ?? 0) >= 0 ? tokens.good : tokens.critical,
    ] as const;

    const styledCurrent = series.current.map((value, index) => ({
      value,
      itemStyle: {
        color: barColors[index] ?? tokens.accent,
        borderRadius: value !== null && value < 0 ? [0, 0, 3, 3] : [3, 3, 0, 0],
      },
    }));

    const styledPrevious = series.previous.map((value) => ({
      value,
      itemStyle: {
        borderRadius: value !== null && value < 0 ? [0, 0, 3, 3] : [3, 3, 0, 0],
      },
    }));

    return {
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        valueFormatter: (value) =>
          typeof value === "number" && Number.isFinite(value) ? formatMoney(value, currency) : "—",
      },
      legend: previousPeriodCovered
        ? {
            top: 0,
            textStyle: { color: textColor },
          }
        : { show: false },
      grid: { left: 64, right: 20, top: previousPeriodCovered ? 36 : 16, bottom: 28 },
      xAxis: {
        type: "category",
        data: [t("metrics.income"), t("metrics.netExpenses"), t("metrics.surplus")],
        axisLabel: { color: textColor },
        axisLine: { lineStyle: { color: tokens.border } },
      },
      yAxis: {
        type: "value",
        axisLabel: {
          color: textColor,
          formatter: (value: number) => formatCompact(value),
        },
        splitLine: { lineStyle: { color: tokens.border } },
      },
      series: previousPeriodCovered
        ? [
            {
              name: t("metrics.currentPeriod"),
              type: "bar",
              barMaxWidth: 36,
              itemStyle: { color: tokens.good },
              data: styledCurrent,
            },
            {
              name: t("metrics.previous"),
              type: "bar",
              barMaxWidth: 36,
              itemStyle: { color: tokens.textMuted, opacity: 0.45 },
              data: styledPrevious,
            },
          ]
        : [
            {
              name: t("metrics.currentPeriod"),
              type: "bar",
              barMaxWidth: 44,
              itemStyle: { color: tokens.good },
              data: styledCurrent,
            },
          ],
    };
  }, [current, previous, previousPeriodCovered, currency, t, textColor, tokens]);

  return (
    <Stack spacing={1.5} sx={{ minWidth: 0 }}>
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", sm: "repeat(3, minmax(0, 1fr))" },
          gap: 1.5,
        }}
      >
        {summaryItems.map((item) => (
          <Box
            key={item.key}
            sx={{
              px: 1.5,
              py: 1,
              borderRadius: 1,
              border: 1,
              borderColor: "divider",
            }}
          >
            <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
              {item.label}
            </Typography>
            <Box sx={{ mt: 0.25, fontWeight: 600 }}>
              <ReportingAmount eur={item.current.eur} dkk={item.current.dkk} />
            </Box>
            {previousPeriodCovered ? (
              <>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ display: "block", mt: 0.25 }}
                >
                  {t("metrics.change")}:{" "}
                  <ReportingAmount eur={item.change.eur} dkk={item.change.dkk} />
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                  {t("metrics.previous")}:{" "}
                  <ReportingAmount eur={item.previous.eur} dkk={item.previous.dkk} />
                </Typography>
              </>
            ) : null}
          </Box>
        ))}
      </Box>
      {!previousPeriodCovered ? (
        <Typography variant="caption" color="text.secondary">
          {historyStart !== null
            ? t("dashboard.previousComparisonHidden", { date: displayIsoDate(historyStart) })
            : t("dashboard.previousComparisonUnavailable")}
        </Typography>
      ) : null}
      <EChart
        option={option}
        height={240}
        ariaLabel={t("dashboard.summaryChartLabel", {
          currency: t(`dashboard.currencyNames.${currency}`),
        })}
      />
    </Stack>
  );
}

function TrendCharts({
  points,
  filters,
  onDrilldown,
}: {
  readonly points: readonly HouseholdTrendPoint[];
  readonly filters: HouseholdFilterValues;
  readonly onDrilldown: (filters: HouseholdFilterValues) => void;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  const currency = useDisplayCurrency();
  const seriesNames = {
    income: t("metrics.income"),
    netExpenses: t("metrics.netExpenses"),
    surplus: t("metrics.surplus"),
  };
  const option = useTrendOption(points, currency, seriesNames);
  const activePoints = useMemo(() => points.filter(hasPeriodActivity), [points]);
  const onPointClick = (index: number): void => {
    const point = points[index];
    if (point !== undefined) {
      onDrilldown(periodDrilldownFilters(filters, point));
    }
  };
  const formatPeriodOption = (point: HouseholdTrendPoint): string =>
    point.periodStart === point.periodEnd
      ? displayIsoDate(point.periodStart)
      : t("dashboard.periodRange", {
          start: displayIsoDate(point.periodStart),
          end: displayIsoDate(point.periodEnd),
        });

  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography color="text.secondary" sx={{ mb: 1 }}>
        {t("dashboard.trendHint")}
      </Typography>
      <EChart
        option={option}
        height={280}
        ariaLabel={t("dashboard.trendChartLabel", {
          currency: t(`dashboard.currencyNames.${currency}`),
        })}
        onDataPointClick={onPointClick}
      />
      {activePoints.length > 0 ? (
        <FormControl size="small" sx={{ mt: 1.5, minWidth: 240 }}>
          <InputLabel id="household-review-period-label" shrink>
            {t("dashboard.reviewPeriodLabel")}
          </InputLabel>
          <Select
            labelId="household-review-period-label"
            id="household-review-period-select"
            label={t("dashboard.reviewPeriodLabel")}
            value=""
            displayEmpty
            notched
            onChange={(event) => {
              const selected = activePoints.find(
                (point) => `${point.periodStart}:${point.periodEnd}` === event.target.value,
              );
              if (selected !== undefined) {
                onDrilldown(periodDrilldownFilters(filters, selected));
              }
            }}
          >
            <MenuItem value="" disabled>
              {t("dashboard.reviewPeriodPlaceholder")}
            </MenuItem>
            {activePoints.map((point) => (
              <MenuItem
                key={`${point.periodStart}:${point.periodEnd}`}
                value={`${point.periodStart}:${point.periodEnd}`}
              >
                {formatPeriodOption(point)}
              </MenuItem>
            ))}
          </Select>
        </FormControl>
      ) : null}
    </Box>
  );
}

type TrendSeriesNames = {
  readonly income: string;
  readonly netExpenses: string;
  readonly surplus: string;
};

function useTrendOption(
  points: readonly HouseholdTrendPoint[],
  currency: Currency,
  names: TrendSeriesNames,
): EChartOption {
  const { income, netExpenses, surplus } = names;
  return useMemo(() => {
    const series = householdTrendSeries(points, currency);
    const palette = chartPalette();
    return {
      color: [...palette],
      tooltip: {
        trigger: "axis",
        valueFormatter: (value) =>
          typeof value === "number" && Number.isFinite(value) ? formatMoney(value, currency) : "—",
      },
      legend: { top: 0, textStyle: { color: chartTextColor() } },
      grid: { left: 64, right: 20, top: 40, bottom: 32 },
      xAxis: {
        type: "category",
        data: points.map(({ periodStart }) => displayIsoDate(periodStart)),
        axisLabel: { color: chartTextColor(), hideOverlap: true },
      },
      yAxis: {
        type: "value",
        axisLabel: {
          color: chartTextColor(),
          formatter: (value: number) => formatCompact(value),
        },
        splitLine: { lineStyle: { opacity: 0.15 } },
      },
      series: [
        {
          name: income,
          type: "line",
          showSymbol: true,
          connectNulls: false,
          data: [...series.income],
        },
        {
          name: netExpenses,
          type: "line",
          showSymbol: true,
          connectNulls: false,
          data: [...series.netExpenses],
        },
        {
          name: surplus,
          type: "line",
          showSymbol: true,
          connectNulls: false,
          data: [...series.surplus],
        },
      ],
    };
  }, [currency, income, netExpenses, points, surplus]);
}

function IncomeBreakdownTable({
  categories,
  unclassifiedIncome,
  filters,
  onDrilldown,
  onReviewUnclassified,
}: {
  readonly categories: readonly HouseholdCategoryRollup[];
  readonly unclassifiedIncome: {
    readonly count: number;
    readonly amount: ReportCurrencyPair;
  } | null;
  readonly filters: HouseholdFilterValues;
  readonly onDrilldown: (filters: HouseholdFilterValues) => void;
  readonly onReviewUnclassified?: (() => void) | undefined;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  return (
    <TableScroll>
      <Table size="small" aria-label={t("dashboard.incomeTableLabel")}>
        <TableHead>
          <TableRow>
            <TableCell>{t("dashboard.columns.category")}</TableCell>
            <TableCell align="right">{t("metrics.income")}</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {categories.map((category) => (
            <TableRow key={category.id} hover>
              <TableCell>
                <Button
                  onClick={() => onDrilldown(categoryDrilldownFilters(filters, category.id))}
                  sx={{
                    justifyContent: "flex-start",
                    pl: Math.min(category.depth, 5) * 2,
                    textTransform: "none",
                    fontWeight: category.depth === 0 ? 600 : 400,
                  }}
                >
                  {category.label}
                </Button>
              </TableCell>
              <TableCell align="right" sx={{ fontWeight: category.depth === 0 ? 600 : 400 }}>
                <ReportingAmount
                  eur={category.totals.income.eur}
                  dkk={category.totals.income.dkk}
                />
              </TableCell>
            </TableRow>
          ))}
          {unclassifiedIncome !== null ? (
            <TableRow hover>
              <TableCell>
                {onReviewUnclassified !== undefined ? (
                  <Button
                    onClick={onReviewUnclassified}
                    sx={{ justifyContent: "flex-start", textTransform: "none", fontWeight: 600 }}
                  >
                    {t("dashboard.unclassifiedIncome")}
                  </Button>
                ) : (
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    {t("dashboard.unclassifiedIncome")}
                  </Typography>
                )}
              </TableCell>
              <TableCell align="right" sx={{ fontWeight: 600 }}>
                <ReportingAmount
                  eur={unclassifiedIncome.amount.eur}
                  dkk={unclassifiedIncome.amount.dkk}
                />
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
    </TableScroll>
  );
}
