import { useMemo } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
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
import { ExpenseDriversPanel } from "./ExpenseDriversPanel";
import type { DriverComparisonMode } from "./ExpenseDriversPanel";
import { LineIcon } from "../LineIcon";
import { EmptyState, ErrorState, LoadingState, Panel, TableScroll } from "../primitives";
import type { HouseholdReportData, HouseholdTrendPoint } from "../../household/reporting";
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

type HouseholdDashboardViewProps = {
  readonly filters: HouseholdFilterValues;
  readonly timeframePreset: TimeframeChoice;
  readonly filterOptions: HouseholdFilterOptions;
  readonly report: HouseholdReportData;
  readonly onFiltersChange: (filters: HouseholdFilterValues, preset: TimeframeChoice) => void;
  readonly onDrilldown: (filters: HouseholdFilterValues) => void;
  readonly transactions?: readonly HouseholdReportTransaction[] | undefined;
  readonly transactionTotal?: number | undefined;
  readonly transactionOffset?: number | undefined;
  readonly onLoadMoreTransactions?: (() => void) | undefined;
  readonly showTransactions?: boolean | undefined;
  readonly transactionsLoading?: boolean | undefined;
  readonly transactionsError?: Error | null | undefined;
  readonly onRetryTransactions?: (() => void) | undefined;
  readonly driversMode?: DriverComparisonMode | undefined;
  readonly onDriversModeChange?: ((mode: DriverComparisonMode) => void) | undefined;
  readonly driversExcludeOptions?:
    readonly { readonly id: string; readonly label: string }[] | undefined;
  readonly driversExcludedCategoryIds?: readonly string[] | undefined;
  readonly onDriversExcludedCategoryIdsChange?: ((ids: readonly string[]) => void) | undefined;
  readonly driversData?: HouseholdExpenseDriversResponse | undefined;
  readonly driversLoading?: boolean | undefined;
  readonly driversError?: Error | null | undefined;
  readonly onRetryDrivers?: (() => void) | undefined;
};

export function HouseholdDashboardView({
  filters,
  timeframePreset,
  filterOptions,
  report,
  onFiltersChange,
  onDrilldown,
  transactions,
  transactionTotal,
  transactionOffset = 0,
  onLoadMoreTransactions,
  showTransactions = false,
  transactionsLoading = false,
  transactionsError = null,
  onRetryTransactions,
  driversMode = "rolling3m",
  onDriversModeChange,
  driversExcludeOptions = [],
  driversExcludedCategoryIds = [],
  onDriversExcludedCategoryIdsChange,
  driversData,
  driversLoading = false,
  driversError = null,
  onRetryDrivers,
}: HouseholdDashboardViewProps): React.JSX.Element {
  const { t } = useTranslation("household");
  return (
    <>
      <Panel title={t("dashboard.filtersTitle")}>
        <HouseholdFilters
          value={filters}
          timeframePreset={timeframePreset}
          options={filterOptions}
          onChange={onFiltersChange}
        />
      </Panel>
      <Panel title={t("dashboard.summaryTitle")}>
        <SummaryChart current={report.current} previous={report.previous} change={report.change} />
      </Panel>
      {onDriversModeChange !== undefined && onDriversExcludedCategoryIdsChange !== undefined ? (
        <ExpenseDriversPanel
          mode={driversMode}
          onModeChange={onDriversModeChange}
          excludeCategoryOptions={driversExcludeOptions}
          excludedCategoryIds={driversExcludedCategoryIds}
          onExcludedCategoryIdsChange={onDriversExcludedCategoryIdsChange}
          data={driversData}
          loading={driversLoading}
          error={driversError}
          onRetry={onRetryDrivers ?? (() => undefined)}
          onDrilldownCategory={(categoryId, since, until) =>
            onDrilldown({ ...filters, since, until, categoryId })
          }
        />
      ) : null}
      <Panel title={t("dashboard.trendTitle")}>
        {report.points.length === 0 ? (
          <EmptyState label={t("dashboard.trendEmpty")} />
        ) : (
          <TrendCharts points={report.points} filters={filters} onDrilldown={onDrilldown} />
        )}
      </Panel>
      <Panel title={t("dashboard.categoriesTitle")}>
        {report.categories.length === 0 ? (
          <EmptyState label={t("dashboard.categoriesEmpty")} />
        ) : (
          <CategoryRollupTable
            categories={report.categories}
            filters={filters}
            onDrilldown={onDrilldown}
          />
        )}
      </Panel>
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
  change,
}: {
  readonly current: HouseholdReportData["current"];
  readonly previous: HouseholdReportData["previous"];
  readonly change: HouseholdReportData["change"];
}): React.JSX.Element {
  const { t } = useTranslation("household");
  const currency = useDisplayCurrency();
  const theme = useTheme();
  const tokens = paletteTokens[theme.palette.mode];
  const textColor = chartTextColor();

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
      legend: {
        top: 0,
        textStyle: { color: textColor },
      },
      grid: { left: 64, right: 20, top: 36, bottom: 28 },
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
      series: [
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
      ],
    };
  }, [current, previous, currency, t, textColor, tokens]);

  return (
    <Stack spacing={1.5}>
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
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: "block", mt: 0.25 }}
            >
              {t("metrics.change")}: <ReportingAmount eur={item.change.eur} dkk={item.change.dkk} />
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
              {t("metrics.previous")}:{" "}
              <ReportingAmount eur={item.previous.eur} dkk={item.previous.dkk} />
            </Typography>
          </Box>
        ))}
      </Box>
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

function hasPeriodActivity(point: HouseholdTrendPoint): boolean {
  const amounts = [
    point.income.eur,
    point.income.dkk,
    point.grossExpenses.eur,
    point.grossExpenses.dkk,
    point.refunds.eur,
    point.refunds.dkk,
    point.netExpenses.eur,
    point.netExpenses.dkk,
    point.surplus.eur,
    point.surplus.dkk,
  ];
  return amounts.some((entry) => !entry.complete || (parseDecimal(entry.amount) ?? 0) !== 0);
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
  const periodLabel = (point: HouseholdTrendPoint): string => {
    const start = displayIsoDate(point.periodStart);
    const end = displayIsoDate(point.periodEnd);
    return point.periodStart === point.periodEnd
      ? start
      : t("dashboard.reviewPeriodRange", { start, end });
  };

  return (
    <Box>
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
          <InputLabel id="trend-review-period-label" shrink>
            {t("dashboard.reviewPeriodLabel")}
          </InputLabel>
          <Select
            labelId="trend-review-period-label"
            label={t("dashboard.reviewPeriodLabel")}
            value=""
            displayEmpty
            notched
            onChange={(event) => {
              const selectedKey = event.target.value;
              const match = activePoints.find(
                (point) => `${point.periodStart}:${point.periodEnd}` === selectedKey,
              );
              if (match !== undefined) {
                onDrilldown(periodDrilldownFilters(filters, match));
              }
            }}
          >
            <MenuItem value="" disabled>
              {t("dashboard.reviewPeriodPlaceholder")}
            </MenuItem>
            {activePoints.map((point) => {
              const key = `${point.periodStart}:${point.periodEnd}`;
              return (
                <MenuItem key={key} value={key}>
                  {periodLabel(point)}
                </MenuItem>
              );
            })}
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

function CategoryRollupTable({
  categories,
  filters,
  onDrilldown,
}: {
  readonly categories: HouseholdReportData["categories"];
  readonly filters: HouseholdFilterValues;
  readonly onDrilldown: (filters: HouseholdFilterValues) => void;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  return (
    <TableScroll>
      <Table size="small" aria-label={t("dashboard.rollupLabel")}>
        <TableHead>
          <TableRow>
            <TableCell>{t("dashboard.columns.category")}</TableCell>
            <TableCell>{t("dashboard.columns.type")}</TableCell>
            <TableCell align="right">{t("metrics.income")}</TableCell>
            <TableCell align="right">{t("metrics.netExpenses")}</TableCell>
            <TableCell align="right">{t("metrics.surplus")}</TableCell>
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
                  }}
                >
                  {category.label}
                </Button>
              </TableCell>
              <TableCell>
                <Chip
                  size="small"
                  icon={
                    category.kind === "income" ? (
                      <LineIcon name="income" />
                    ) : (
                      <LineIcon name="expense" />
                    )
                  }
                  label={t(`enums.categoryKind.${category.kind}`)}
                />
              </TableCell>
              <TableCell align="right">
                <ReportingAmount
                  eur={category.totals.income.eur}
                  dkk={category.totals.income.dkk}
                />
              </TableCell>
              <TableCell align="right">
                <ReportingAmount
                  eur={category.totals.netExpenses.eur}
                  dkk={category.totals.netExpenses.dkk}
                />
              </TableCell>
              <TableCell align="right">
                <ReportingAmount
                  eur={category.totals.surplus.eur}
                  dkk={category.totals.surplus.dkk}
                />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableScroll>
  );
}
