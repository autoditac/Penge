import { useMemo } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import Stack from "@mui/material/Stack";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";
import { useTranslation } from "react-i18next";

import type { EChartOption } from "../EChart";
import { EChart } from "../EChart";
import { HouseholdFilters } from "./HouseholdFilters";
import { ReportingAmount } from "./ReportingAmount";
import { ExpenseDriversPanel } from "./ExpenseDriversPanel";
import type { DriverComparisonMode } from "./ExpenseDriversPanel";
import { LineIcon } from "../LineIcon";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  MetricCard,
  Panel,
  TableScroll,
} from "../primitives";
import type { HouseholdReportData, HouseholdTrendPoint } from "../../household/reporting";
import {
  categoryDrilldownFilters,
  householdTrendSeries,
  periodDrilldownFilters,
  reportCurrencyView,
} from "../../household/reporting";
import type {
  HouseholdFilterOptions,
  HouseholdFilters as HouseholdFilterValues,
} from "../../household/types";
import { formatCompact } from "../../money";
import { formatHouseholdSourceAmount } from "../../household/money";
import { displayHouseholdCount, displayHouseholdTimestamp } from "../../household/display";
import { displayIsoDate } from "../../i18n/format";
import type {
  HouseholdExpenseDriversResponse,
  HouseholdReportTransaction,
} from "../../api/schemas";
import { useDisplayCurrency } from "../../displayCurrency";
import type { Currency } from "../../money";
import { chartPalette, chartTextColor } from "../../theme";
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
      <CoverageNotice coverage={report.coverage} filters={filters} freshness={report.freshness} />
      <Panel title={t("dashboard.summaryTitle")}>
        <SummaryMetrics
          current={report.current}
          previous={report.previous}
          change={report.change}
        />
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

function SummaryMetrics({
  current,
  previous,
  change,
}: {
  readonly current: HouseholdReportData["current"];
  readonly previous: HouseholdReportData["previous"];
  readonly change: HouseholdReportData["change"];
}): React.JSX.Element {
  const { t } = useTranslation("household");
  const metrics = [
    {
      key: "income",
      label: t("metrics.income"),
      current: current.income,
      previous: previous.income,
      change: change.income,
      tone: "good" as const,
    },
    {
      key: "grossExpenses",
      label: t("metrics.grossExpenses"),
      current: current.grossExpenses,
      previous: previous.grossExpenses,
      change: change.grossExpenses,
      tone: "watch" as const,
    },
    {
      key: "refunds",
      label: t("metrics.refunds"),
      current: current.refunds,
      previous: previous.refunds,
      change: change.refunds,
      tone: "info" as const,
    },
    {
      key: "netExpenses",
      label: t("metrics.netExpenses"),
      current: current.netExpenses,
      previous: previous.netExpenses,
      change: change.netExpenses,
      tone: "watch" as const,
    },
    {
      key: "surplus",
      label: t("metrics.surplus"),
      current: current.surplus,
      previous: previous.surplus,
      change: change.surplus,
      tone: "info" as const,
    },
  ];

  return (
    <Stack spacing={1.25}>
      {metrics.map((metric) => (
        <MetricCard
          key={metric.key}
          label={metric.label}
          tone={metric.tone}
          detail={t("metrics.currentPeriod")}
        >
          <ReportingAmount eur={metric.current.eur} dkk={metric.current.dkk} />
          <Box
            component="span"
            sx={{ display: "block", mt: 0.75, fontSize: "0.75rem", color: "text.secondary" }}
          >
            {t("metrics.change")}
          </Box>
          <ReportingAmount eur={metric.change.eur} dkk={metric.change.dkk} />
          <Box
            component="span"
            sx={{ display: "block", mt: 0.75, fontSize: "0.75rem", color: "text.secondary" }}
          >
            {t("metrics.previous")}
          </Box>
          <ReportingAmount eur={metric.previous.eur} dkk={metric.previous.dkk} />
        </MetricCard>
      ))}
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
  const onPointClick = (index: number): void => {
    const point = points[index];
    if (point !== undefined) {
      onDrilldown(periodDrilldownFilters(filters, point));
    }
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
      <Stack spacing={0.5} sx={{ mt: 1 }}>
        {points.map((point) => (
          <Button
            key={`${point.periodStart}:${point.periodEnd}`}
            onClick={() => onDrilldown(periodDrilldownFilters(filters, point))}
            sx={{ alignSelf: "flex-start", minHeight: 44, textTransform: "none" }}
          >
            {t("dashboard.reviewPeriod", {
              start: displayIsoDate(point.periodStart),
              end: displayIsoDate(point.periodEnd),
            })}
          </Button>
        ))}
      </Stack>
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
      tooltip: { trigger: "axis" },
      legend: { textStyle: { color: chartTextColor() } },
      grid: { left: 64, right: 20, top: 36, bottom: 42 },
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

function CoverageNotice({
  coverage,
  filters,
  freshness,
}: {
  readonly coverage: HouseholdReportData["coverage"];
  readonly filters: HouseholdFilterValues;
  readonly freshness: HouseholdReportData["freshness"];
}): React.JSX.Element {
  const { t } = useTranslation("household");
  const startsAfterWindow = coverage.historyStart !== null && coverage.historyStart > filters.since;
  const incomplete =
    startsAfterWindow ||
    coverage.historyCompleteness === "unknown" ||
    coverage.unclassifiedTransactionCount > 0 ||
    coverage.missingFxAllocationCount > 0 ||
    coverage.paymentDetailReviewCount > 0 ||
    coverage.paymentDetailStaleCount > 0 ||
    coverage.sourceSnapshotDriftCount > 0 ||
    coverage.allocationMismatchCount > 0;
  const headline = incomplete ? t("coverage.partialTitle") : t("coverage.title");
  const secondaryText =
    coverage.historyStart === null
      ? t("coverage.historyStartUnavailable")
      : t("coverage.historyStart", { date: displayIsoDate(coverage.historyStart) });

  return (
    <Panel title={headline}>
      <Stack spacing={1}>
        {coverage.historyCompleteness === "unknown" ? (
          <Typography color="warning.main">
            {coverage.historyStart === null
              ? t("coverage.uncertifiedUnknownStart")
              : t("coverage.uncertified", { date: displayIsoDate(coverage.historyStart) })}
          </Typography>
        ) : null}
        {startsAfterWindow ? (
          <Typography color="warning.main">{t("coverage.startsAfterWindow")}</Typography>
        ) : null}
        {coverage.missingFxAllocationCount > 0 ? (
          <Typography color="warning.main">
            {t("coverage.missingFx", {
              count: coverage.missingFxAllocationCount,
              n: displayHouseholdCount(coverage.missingFxAllocationCount),
            })}
          </Typography>
        ) : null}
        {coverage.unclassifiedTransactionCount > 0 ? (
          <Typography color="warning.main">
            {t("coverage.unclassified", {
              count: coverage.unclassifiedTransactionCount,
              n: displayHouseholdCount(coverage.unclassifiedTransactionCount),
              expenses: displayHouseholdCount(coverage.unclassifiedExpenseCount),
            })}
          </Typography>
        ) : null}
        {coverage.paymentDetailReviewCount + coverage.paymentDetailStaleCount > 0 ? (
          <Typography color="warning.main">
            {t("coverage.paymentDetails", {
              review: displayHouseholdCount(coverage.paymentDetailReviewCount),
              stale: displayHouseholdCount(coverage.paymentDetailStaleCount),
            })}
          </Typography>
        ) : null}
        <Typography color="text.secondary">{secondaryText}</Typography>
        <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: "wrap" }}>
          <Chip
            icon={<LineIcon name="wallet" />}
            label={t("coverage.included", {
              included: displayHouseholdCount(coverage.includedTransactionCount),
              total: displayHouseholdCount(coverage.bankTransactionCount),
            })}
            variant="outlined"
          />
          <Chip
            label={t("coverage.transfersExcluded", {
              count: coverage.transferExcludedCount,
              n: displayHouseholdCount(coverage.transferExcludedCount),
            })}
            variant="outlined"
          />
          <Chip
            label={t("coverage.classificationsNeedReview", {
              count: coverage.classificationReviewCount,
              n: displayHouseholdCount(coverage.classificationReviewCount),
            })}
            variant="outlined"
            color={coverage.classificationReviewCount > 0 ? "warning" : "default"}
          />
          <FreshnessText
            label={t("freshness.reportGenerated")}
            value={freshness.reportGeneratedAt}
          />
          <FreshnessText
            label={t("freshness.latestBankBooking")}
            value={freshness.latestBankBookingDate}
          />
          <FreshnessText
            label={t("freshness.latestBankImport")}
            value={freshness.latestBankImportAt}
          />
          <FreshnessText label={t("freshness.latestFxRate")} value={freshness.latestFxRateDate} />
          <FreshnessText
            label={t("freshness.paymentDetailSync")}
            value={freshness.latestPaymentDetailSyncAt}
          />
        </Stack>
      </Stack>
    </Panel>
  );
}

function FreshnessText({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string | null;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  return (
    <Chip
      label={t("freshness.item", {
        label,
        value: value === null ? t("freshness.unavailable") : displayHouseholdTimestamp(value),
      })}
      variant="outlined"
      color={value === null ? "warning" : "default"}
    />
  );
}
