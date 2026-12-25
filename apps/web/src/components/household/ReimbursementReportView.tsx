import { useMemo, useState } from "react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import ListItemText from "@mui/material/ListItemText";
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

import type { HouseholdReimbursementsResponse } from "../../api/schemas";
import { useDisplayCurrency } from "../../displayCurrency";
import { householdCategoryDisplayName } from "../../household/defaultCategories";
import { formatHouseholdSourceAmount } from "../../household/money";
import { displayIsoDate, numberFormat } from "../../i18n/format";
import { formatCompact, formatMoney, parseDecimal } from "../../money";
import type { Currency } from "../../money";
import { chartTextColor } from "../../theme";
import { paletteTokens } from "../../theme/tokens";
import type { EChartOption } from "../EChart";
import { EChart } from "../EChart";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  MetricCard,
  Panel,
  Pill,
  SegmentedControl,
  TableScroll,
} from "../primitives";
import type { SegmentedOption, Tone } from "../primitives";

type LedgerFilter = "all" | "expense" | "reimbursement";

const ledgerFilters = [
  "all",
  "expense",
  "reimbursement",
] as const satisfies readonly LedgerFilter[];

type OptionItem = {
  readonly id: string;
  readonly label: string;
};

type ReimbursementReportViewProps = {
  readonly categoryOptions: readonly OptionItem[];
  readonly selectedCategoryIds: readonly string[];
  readonly onSelectedCategoryIdsChange: (ids: readonly string[]) => void;
  readonly memberOptions: readonly OptionItem[];
  readonly selectedEntityIds: readonly string[];
  readonly onSelectedEntityIdsChange: (ids: readonly string[]) => void;
  readonly selectedYear: number | null;
  readonly onSelectedYearChange: (year: number | null) => void;
  readonly availableYears: readonly number[];
  readonly showSetupHint: boolean;
  readonly onManageCategories: () => void;
  readonly data: HouseholdReimbursementsResponse | undefined;
  readonly loading: boolean;
  readonly error: Error | null;
  readonly onRetry: () => void;
};

type CurrencyKey = "eur" | "dkk";

function ccyKey(currency: Currency): CurrencyKey {
  return currency === "EUR" ? "eur" : "dkk";
}

function formatPair(
  pair: HouseholdReimbursementsResponse["totals"]["gross_expenses"],
  currency: Currency,
  unavailableLabel: string,
  signed = false,
): string {
  const leg = pair[ccyKey(currency)];
  if (!leg.complete || leg.amount === null) {
    return unavailableLabel;
  }
  const numeric = parseDecimal(leg.amount);
  if (numeric === null) {
    return unavailableLabel;
  }
  if (!signed) {
    return formatMoney(numeric, currency);
  }
  const absFormatted = formatMoney(Math.abs(numeric), currency);
  if (numeric > 0) {
    return `+${absFormatted}`;
  }
  if (numeric < 0) {
    return `−${absFormatted}`;
  }
  return absFormatted;
}

function numericPair(
  pair: HouseholdReimbursementsResponse["totals"]["gross_expenses"],
  currency: Currency,
): number | null {
  const leg = pair[ccyKey(currency)];
  return leg.complete && leg.amount !== null ? parseDecimal(leg.amount) : null;
}

function formatPct(
  pair: HouseholdReimbursementsResponse["totals"]["reimbursement_rate_pct"],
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
  const formatted = numberFormat({
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(numeric);
  return `${formatted}%`;
}

export function ReimbursementReportView({
  categoryOptions,
  selectedCategoryIds,
  onSelectedCategoryIdsChange,
  memberOptions,
  selectedEntityIds,
  onSelectedEntityIdsChange,
  selectedYear,
  onSelectedYearChange,
  availableYears,
  showSetupHint,
  onManageCategories,
  data,
  loading,
  error,
  onRetry,
}: ReimbursementReportViewProps): React.JSX.Element {
  const { t } = useTranslation("household");
  const currency = useDisplayCurrency();
  const [ledgerFilter, setLedgerFilter] = useState<LedgerFilter>("all");
  const ledgerOptions: readonly SegmentedOption<LedgerFilter>[] = ledgerFilters.map((value) => ({
    value,
    label: t(`reimbursements.ledgerFilters.${value}`),
  }));

  const visibleItems = useMemo(() => {
    const items = data?.items ?? [];
    return ledgerFilter === "all" ? items : items.filter((item) => item.kind === ledgerFilter);
  }, [data?.items, ledgerFilter]);

  return (
    <Stack spacing={2}>
      <Panel title={t("reimbursements.panelTitle")}>
        <Stack spacing={1.5}>
          <Typography variant="body2" color="text.secondary">
            {t("reimbursements.intro")}
          </Typography>
          {showSetupHint ? (
            <Alert
              severity="info"
              action={
                <Button size="small" onClick={onManageCategories}>
                  {t("reimbursements.manageCategories")}
                </Button>
              }
            >
              {t("reimbursements.setupHint")}
            </Alert>
          ) : null}
          <Stack
            direction={{ xs: "column", md: "row" }}
            spacing={1.5}
            sx={{ alignItems: { md: "center" }, flexWrap: "wrap" }}
          >
            <FormControl size="small" sx={{ minWidth: 260, maxWidth: 380 }}>
              <InputLabel id="reimbursements-categories-label">
                {t("reimbursements.categoriesLabel")}
              </InputLabel>
              <Select
                labelId="reimbursements-categories-label"
                multiple
                label={t("reimbursements.categoriesLabel")}
                value={[...selectedCategoryIds]}
                onChange={(event) => {
                  const next = event.target.value;
                  onSelectedCategoryIdsChange(typeof next === "string" ? next.split(",") : next);
                }}
                renderValue={(selected) =>
                  selected
                    .map((id) => categoryOptions.find((option) => option.id === id)?.label ?? id)
                    .join(", ")
                }
              >
                {categoryOptions.map((option) => (
                  <MenuItem key={option.id} value={option.id}>
                    <Checkbox checked={selectedCategoryIds.includes(option.id)} size="small" />
                    <ListItemText primary={option.label} />
                  </MenuItem>
                ))}
              </Select>
            </FormControl>

            {memberOptions.length > 0 ? (
              <FormControl size="small" sx={{ minWidth: 190 }}>
                <InputLabel id="reimbursements-members-label" shrink>
                  {t("reimbursements.membersLabel")}
                </InputLabel>
                <Select
                  labelId="reimbursements-members-label"
                  multiple
                  displayEmpty
                  notched
                  label={t("reimbursements.membersLabel")}
                  value={[...selectedEntityIds]}
                  onChange={(event) => {
                    const next = event.target.value;
                    onSelectedEntityIdsChange(typeof next === "string" ? next.split(",") : next);
                  }}
                  renderValue={(selected) =>
                    selected.length === 0
                      ? t("reimbursements.allMembers")
                      : selected
                          .map(
                            (id) => memberOptions.find((option) => option.id === id)?.label ?? id,
                          )
                          .join(", ")
                  }
                >
                  {memberOptions.map((option) => (
                    <MenuItem key={option.id} value={option.id}>
                      <Checkbox checked={selectedEntityIds.includes(option.id)} size="small" />
                      <ListItemText primary={option.label} />
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            ) : null}

            <FormControl size="small" sx={{ minWidth: 200 }}>
              <InputLabel id="reimbursements-year-label">
                {t("reimbursements.yearLabel")}
              </InputLabel>
              <Select
                labelId="reimbursements-year-label"
                label={t("reimbursements.yearLabel")}
                value={selectedYear === null ? "all" : String(selectedYear)}
                onChange={(event) => {
                  const raw = event.target.value;
                  onSelectedYearChange(raw === "all" ? null : Number(raw));
                }}
              >
                <MenuItem value="all">{t("reimbursements.allYears")}</MenuItem>
                {availableYears.map((year) => (
                  <MenuItem key={year} value={String(year)}>
                    {year}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Stack>
        </Stack>
      </Panel>

      {selectedCategoryIds.length === 0 ? (
        <Panel title={t("reimbursements.panelTitle")}>
          <Typography color="text.secondary">{t("reimbursements.emptyCategories")}</Typography>
        </Panel>
      ) : loading ? (
        <LoadingState label={t("reimbursements.loading")} />
      ) : error !== null ? (
        <ErrorState label={t("reimbursements.loading")} error={error} onRetry={onRetry} />
      ) : data === undefined ||
        (data.totals.expense_count === 0 && data.totals.reimbursement_count === 0) ? (
        <EmptyState label={t("reimbursements.emptyActivity")} />
      ) : (
        <>
          <ReimbursementKpiStrip data={data} currency={currency} />
          {data.monthly.length > 0 ? (
            <Panel title={t("reimbursements.chartTitle")}>
              <ReimbursementMonthlyChart points={data.monthly} currency={currency} />
            </Panel>
          ) : null}
          {data.years.length > 0 ? (
            <Panel title={t("reimbursements.yearsTitle")}>
              <ReimbursementYearsTable
                years={data.years}
                currency={currency}
                selectedYear={selectedYear}
                onSelectYear={onSelectedYearChange}
              />
            </Panel>
          ) : null}
          <Panel title={t("reimbursements.ledgerTitle")}>
            <Stack spacing={1.5}>
              <Stack
                direction={{ xs: "column", sm: "row" }}
                spacing={1}
                sx={{ alignItems: { sm: "center" }, justifyContent: "space-between" }}
              >
                <SegmentedControl
                  options={ledgerOptions}
                  value={ledgerFilter}
                  onChange={setLedgerFilter}
                  ariaLabel={t("reimbursements.ledgerFilterLabel")}
                />
                <Typography variant="body2" color="text.secondary">
                  {t("reimbursements.showingCount", {
                    shown: visibleItems.length,
                    total: data.total_items,
                  })}
                </Typography>
              </Stack>
              <ReimbursementLedgerTable items={visibleItems} currency={currency} />
            </Stack>
          </Panel>
        </>
      )}
    </Stack>
  );
}

function ReimbursementKpiStrip({
  data,
  currency,
}: {
  readonly data: HouseholdReimbursementsResponse;
  readonly currency: Currency;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  const unavailable = t("reimbursements.metrics.unavailable");
  const { totals } = data;
  const openValue = numericPair(totals.open_advance, currency);
  const openTone: Tone = openValue === null ? "neutral" : openValue > 0 ? "watch" : "good";
  const rateText = formatPct(totals.reimbursement_rate_pct, currency);

  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: {
          xs: "1fr",
          sm: "repeat(2, minmax(0, 1fr))",
          lg: "repeat(4, minmax(0, 1fr))",
        },
        gap: 1.5,
      }}
    >
      <MetricCard
        label={t("reimbursements.metrics.grossExpenses")}
        tone="info"
        detail={t("reimbursements.metrics.expenseCount", { count: totals.expense_count })}
      >
        {formatPair(totals.gross_expenses, currency, unavailable)}
      </MetricCard>
      <MetricCard
        label={t("reimbursements.metrics.reimbursements")}
        tone="good"
        detail={
          rateText === null
            ? t("reimbursements.metrics.rateUnavailable")
            : t("reimbursements.metrics.rate", { rate: rateText })
        }
      >
        {formatPair(totals.total_reimbursements, currency, unavailable)}
      </MetricCard>
      <MetricCard label={t("reimbursements.metrics.openAdvance")} tone={openTone}>
        {formatPair(totals.open_advance, currency, unavailable)}
      </MetricCard>
      <Box
        component="article"
        sx={{
          px: 0,
          py: 1,
          borderBottom: "1px solid",
          borderColor: "divider",
        }}
      >
        <Box
          component="span"
          sx={{ display: "block", fontSize: "0.8125rem", fontWeight: 500, color: "text.secondary" }}
        >
          {t("reimbursements.metrics.payers")}
        </Box>
        {totals.payers.length === 0 ? (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>
            {t("reimbursements.metrics.noPayers")}
          </Typography>
        ) : (
          <Stack spacing={0.25} sx={{ mt: 0.25 }}>
            {totals.payers.slice(0, 4).map((payer) => {
              const share = formatPct(payer.share_of_expenses_pct, currency);
              const amount = formatPair(payer.amount, currency, unavailable);
              return (
                <Typography
                  key={payer.payer}
                  variant="body2"
                  sx={{ fontWeight: 500, fontVariantNumeric: "tabular-nums" }}
                >
                  {share === null
                    ? t("reimbursements.metrics.payerLineNoShare", { payer: payer.payer, amount })
                    : t("reimbursements.metrics.payerLine", {
                        payer: payer.payer,
                        amount,
                        share,
                      })}
                </Typography>
              );
            })}
          </Stack>
        )}
      </Box>
    </Box>
  );
}

function ReimbursementMonthlyChart({
  points,
  currency,
}: {
  readonly points: HouseholdReimbursementsResponse["monthly"];
  readonly currency: Currency;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  const theme = useTheme();
  const tokens = paletteTokens[theme.palette.mode];
  const textColor = chartTextColor();

  const option: EChartOption = {
    tooltip: {
      trigger: "axis",
      valueFormatter: (value) => {
        const numeric = typeof value === "number" ? value : Number(value);
        return Number.isFinite(numeric) ? formatMoney(numeric, currency) : "—";
      },
    },
    legend: {
      top: 0,
      textStyle: { color: textColor },
    },
    grid: { left: 64, right: 20, top: 36, bottom: 28 },
    xAxis: {
      type: "category",
      data: points.map((point) => point.month.slice(0, 7)),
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
        name: t("reimbursements.series.expenses"),
        type: "bar",
        barMaxWidth: 20,
        itemStyle: { color: tokens.watch, borderRadius: [3, 3, 0, 0] },
        data: points.map((point) => numericPair(point.gross_expenses, currency)),
      },
      {
        name: t("reimbursements.series.reimbursements"),
        type: "bar",
        barMaxWidth: 20,
        itemStyle: { color: tokens.good, borderRadius: [3, 3, 0, 0] },
        data: points.map((point) => numericPair(point.reimbursements, currency)),
      },
      {
        name: t("reimbursements.series.openAdvance"),
        type: "line",
        smooth: false,
        symbolSize: 6,
        lineStyle: { color: tokens.text, width: 2 },
        itemStyle: { color: tokens.text },
        data: points.map((point) => numericPair(point.cumulative_open_advance, currency)),
      },
    ],
  };

  return (
    <EChart option={option} height={260} ariaLabel={t("reimbursements.chartLabel", { currency })} />
  );
}

function ReimbursementYearsTable({
  years,
  currency,
  selectedYear,
  onSelectYear,
}: {
  readonly years: HouseholdReimbursementsResponse["years"];
  readonly currency: Currency;
  readonly selectedYear: number | null;
  readonly onSelectYear: (year: number | null) => void;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  const unavailable = t("reimbursements.metrics.unavailable");

  return (
    <TableScroll>
      <Table size="small" aria-label={t("reimbursements.yearsLabel")}>
        <TableHead>
          <TableRow>
            <TableCell>{t("reimbursements.yearColumns.year")}</TableCell>
            <TableCell align="right">{t("reimbursements.yearColumns.expenses")}</TableCell>
            <TableCell align="right">{t("reimbursements.yearColumns.reimbursements")}</TableCell>
            <TableCell>{t("reimbursements.yearColumns.payers")}</TableCell>
            <TableCell align="right">{t("reimbursements.yearColumns.openAdvance")}</TableCell>
            <TableCell align="right">{t("reimbursements.yearColumns.rate")}</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {years.map((row) => {
            const openVal = numericPair(row.totals.open_advance, currency);
            const rateText = formatPct(row.totals.reimbursement_rate_pct, currency);
            const isSelected = selectedYear === row.year;
            return (
              <TableRow key={row.year} hover selected={isSelected}>
                <TableCell>
                  <Button
                    size="small"
                    variant="text"
                    onClick={() => onSelectYear(isSelected ? null : row.year)}
                    sx={{ fontWeight: 600, minWidth: 0 }}
                  >
                    {row.year}
                  </Button>
                </TableCell>
                <TableCell align="right">
                  {formatPair(row.totals.gross_expenses, currency, unavailable)}
                </TableCell>
                <TableCell align="right">
                  {formatPair(row.totals.total_reimbursements, currency, unavailable)}
                </TableCell>
                <TableCell>
                  {row.totals.payers.length === 0
                    ? "—"
                    : row.totals.payers
                        .map(
                          (payer) =>
                            `${payer.payer}: ${formatPair(payer.amount, currency, unavailable)}`,
                        )
                        .join(" · ")}
                </TableCell>
                <TableCell
                  align="right"
                  sx={{
                    fontWeight: 600,
                    color:
                      openVal === null
                        ? "text.secondary"
                        : openVal > 0
                          ? "warning.main"
                          : "success.main",
                  }}
                >
                  {formatPair(row.totals.open_advance, currency, unavailable, true)}
                </TableCell>
                <TableCell align="right">{rateText ?? "—"}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableScroll>
  );
}

function ReimbursementLedgerTable({
  items,
  currency,
}: {
  readonly items: HouseholdReimbursementsResponse["items"];
  readonly currency: Currency;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  const unavailable = t("reimbursements.metrics.unavailable");

  return (
    <TableScroll>
      <Table size="small" aria-label={t("reimbursements.ledgerLabel")}>
        <TableHead>
          <TableRow>
            <TableCell>{t("reimbursements.ledgerColumns.date")}</TableCell>
            <TableCell>{t("reimbursements.ledgerColumns.counterparty")}</TableCell>
            <TableCell>{t("reimbursements.ledgerColumns.type")}</TableCell>
            <TableCell>{t("reimbursements.ledgerColumns.category")}</TableCell>
            <TableCell align="right">{t("reimbursements.ledgerColumns.originalAmount")}</TableCell>
            <TableCell align="right">
              {t("reimbursements.ledgerColumns.reportingAmount", { currency })}
            </TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {items.map((item, index) => (
            <TableRow
              key={`${item.transaction_id}-${item.category_id}-${item.kind}-${index}`}
              hover
            >
              <TableCell>{displayIsoDate(item.value_date)}</TableCell>
              <TableCell>
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                  {item.payer_or_provider}
                </Typography>
                {item.description !== null && item.description !== item.payer_or_provider ? (
                  <Typography variant="caption" color="text.secondary">
                    {item.description}
                  </Typography>
                ) : null}
              </TableCell>
              <TableCell>
                <Pill tone={item.kind === "reimbursement" ? "good" : "watch"}>
                  {t(`reimbursements.kinds.${item.kind}`)}
                </Pill>
              </TableCell>
              <TableCell>
                {householdCategoryDisplayName(item.category_id, item.category_name)}
              </TableCell>
              <TableCell align="right">
                {formatHouseholdSourceAmount(
                  item.kind === "expense" ? `-${item.amount_native}` : item.amount_native,
                  item.currency,
                )}
              </TableCell>
              <TableCell align="right">
                {formatPair(item.amount_reporting, currency, unavailable)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableScroll>
  );
}
