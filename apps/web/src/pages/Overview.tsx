/** Overview: net-worth trend, tracked accounts, allocation. */

import { useMemo, useState } from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import { alpha } from "@mui/material/styles";
import Typography from "@mui/material/Typography";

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
import {
  formatCompact,
  formatMoney,
  formatShare,
  formatSignedMoney,
  isoDate,
  isoDaysAgo,
  parseDecimal,
} from "../money";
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
import { paletteTokens } from "../theme/tokens";
import type { ColorTokens } from "../theme/tokens";
import { describeTimeframe, presetTimeframe, timeframeToday } from "../timeframe";
import type { Timeframe, TimeframePreset } from "../timeframe";
import {
  accountBalanceSnapshots,
  allocationData,
  allocationSlices,
  latestNetWorth,
  netWorthSeries,
  periodChange,
} from "../transforms";
import type {
  AccountBalanceSnapshot,
  AccountDisplayMode,
  ColoredAllocationDatum,
} from "../transforms";

const dimensionLabels: Record<AllocationDimension, string> = {
  kind: "Asset kind",
  currency: "Currency",
  entity: "Household member",
};

const dimensionOptions: readonly SegmentedOption<AllocationDimension>[] = (
  Object.keys(dimensionLabels) as AllocationDimension[]
).map((key) => ({ value: key, label: dimensionLabels[key] }));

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

// Calendar dates (YYYY-MM-DD) are formatted in UTC so the day never shifts
// with the viewer's timezone.
const calendarDateFormat = new Intl.DateTimeFormat("en-DK", {
  dateStyle: "medium",
  timeZone: "UTC",
});
const netWorthAxisFormats: Record<Currency, Intl.NumberFormat> = {
  EUR: new Intl.NumberFormat("en-DK", {
    style: "currency",
    currency: "EUR",
    notation: "compact",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }),
  DKK: new Intl.NumberFormat("en-DK", {
    style: "currency",
    currency: "DKK",
    notation: "compact",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }),
};

function convertedBalance(point: NetWorthTotalPoint, currency: Currency): number | null {
  return parseDecimal(currency === "EUR" ? point.balance_eur : point.balance_dkk);
}

function formatCalendarDate(value: string): string {
  return calendarDateFormat.format(new Date(`${value}T00:00:00Z`));
}

export function OverviewPage(): React.JSX.Element {
  return (
    <>
      <PageHeader title="Overview" />
      <NetWorthSection />
      <AccountsSection />
      <AllocationSection />
    </>
  );
}

const netWorthPresets: readonly TimeframePreset[] = [
  "last-3-months",
  "this-month",
  "last-month",
  "this-year",
];

function NetWorthSection(): React.JSX.Element {
  const currency = useDisplayCurrency();
  const [timeframe, setTimeframe] = useState<Timeframe>(() =>
    presetTimeframe("last-3-months", timeframeToday()),
  );

  return (
    <Panel
      title="Household net worth"
      actions={
        <TimeframeSelector
          value={timeframe}
          presets={netWorthPresets}
          onChange={setTimeframe}
          ariaLabel="Net worth timeframe"
        />
      }
    >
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
    ...requireCompleteTotals(currency),
  });
  const { theme } = useThemeMode();

  if (netWorth.isPending) {
    return <LoadingState label="net worth" />;
  }
  if (netWorth.isError) {
    return (
      <ErrorState
        label="net worth"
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
    return <EmptyState label="net-worth history" />;
  }
  const option = buildNetWorthOption(points, paletteTokens[theme], currency);

  return (
    <Stack spacing={2}>
      <NetWorthSummary points={points} currency={currency} />
      <EChart
        option={option}
        height={200}
        ariaLabel={`Household net worth in ${currency}, ${describeTimeframe(timeframe)}`}
      />
    </Stack>
  );
}

export function buildNetWorthOption(
  points: readonly NetWorthTotalPoint[],
  tokens: ColorTokens,
  currency: Currency,
): EChartOption {
  return {
    color: [tokens.chart[0]],
    tooltip: { trigger: "axis", confine: true },
    grid: { left: 72, right: 16, top: 12, bottom: 28 },
    xAxis: {
      type: "time",
      min: "dataMin",
      max: "dataMax",
      axisLabel: { color: tokens.textMuted, hideOverlap: true },
    },
    yAxis: {
      type: "value",
      scale: true,
      axisLabel: {
        color: tokens.textMuted,
        formatter: (value: number) => netWorthAxisFormats[currency].format(value),
      },
      splitLine: { lineStyle: { color: tokens.border, opacity: 0.55 } },
    },
    series: [
      {
        name: `Net worth (${currency})`,
        type: "line",
        showSymbol: false,
        connectNulls: false,
        markPoint: {
          symbol: "circle",
          symbolSize: 8,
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
        lineStyle: { width: 2 },
        data: points.map((point) => [point.as_of, convertedBalance(point, currency)]),
        tooltip: {
          valueFormatter: (value) => formatMoney(parseDecimal(String(value)), currency),
        },
      },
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
  const balance = latest === null ? null : convertedBalance(latest, currency);
  const lastIncomplete = points.findLastIndex(
    (point) => convertedBalance(point, currency) === null,
  );
  const series = netWorthSeries(points.slice(lastIncomplete + 1), currency);
  const change = balance === null || series.length < 2 ? null : periodChange(series);
  const since = series[0]?.[0] ?? null;

  return (
    <Box>
      <Box component="dl" sx={{ m: 0 }}>
        <Box component="dt" sx={visuallyHidden}>
          Net worth in {currency}
        </Box>
        <Box
          component="dd"
          sx={{
            m: 0,
            fontSize: { xs: "1.625rem", sm: "1.875rem", xl: "2rem" },
            fontWeight: 600,
            letterSpacing: "-0.02em",
            lineHeight: 1.15,
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {formatMoney(balance, currency)}
        </Box>
      </Box>
      <Box component="p" sx={{ m: 0, mt: 0.75, color: "text.secondary" }}>
        {change === null || since === null ? (
          "Change over this window unavailable"
        ) : (
          <>
            <Box
              component="span"
              sx={{
                color: change < 0 ? "warning.main" : "success.main",
                fontWeight: 600,
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {change > 0 ? "+" : ""}
              {formatShare(change)}
            </Box>{" "}
            since <time dateTime={since}>{formatCalendarDate(since)}</time>
          </>
        )}
      </Box>
    </Box>
  );
}

export function AllocationSection(): React.JSX.Element {
  const currency = useDisplayCurrency();
  const [dimension, setDimension] = useState<AllocationDimension>("kind");
  const allocation = useAllocation(dimension);

  return (
    <Panel
      title="Allocation"
      actions={
        <SegmentedControl
          options={dimensionOptions}
          value={dimension}
          onChange={setDimension}
          ariaLabel="Allocation dimension"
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
  if (state.isPending) {
    return <LoadingState label="allocation" />;
  }
  if (state.isError) {
    return (
      <ErrorState
        label="allocation"
        error={state.error}
        onRetry={() => {
          void state.refetch();
        }}
      />
    );
  }

  const data = allocationData(state.data.slices, currency);
  if (data.length === 0) {
    return <EmptyState label="allocation" />;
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
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const option: EChartOption = {
    tooltip: { trigger: "item" },
    series: [
      {
        name: dimensionLabels[dimension],
        type: "pie",
        radius: ["66%", "86%"],
        center: ["50%", "50%"],
        // Gaps come from padAngle rather than a thick border, and minAngle
        // keeps sub-2 % slices visible without rounding them into blobs.
        padAngle: 1.5,
        minAngle: 3,
        itemStyle: { borderRadius: 2, borderWidth: 0 },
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
      <Box sx={{ position: "relative", width: 156, height: 156, mx: "auto" }}>
        <EChart
          option={option}
          height={156}
          ariaLabel={`Allocation by ${dimensionLabels[dimension]} (${currency})`}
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
          <Typography sx={{ fontWeight: 600, fontSize: "1.125rem", lineHeight: 1.1 }}>
            {formatCompact(total)}
          </Typography>
          <Typography sx={{ color: "text.secondary", fontSize: "0.75rem" }}>
            {currency} TOTAL
          </Typography>
        </Box>
      </Box>
      <Typography variant="caption" color="text.secondary">
        Total and shares include only balances converted to {currency}.
      </Typography>
      <TableScroll>
        <table className="dataTable" style={{ marginTop: 0 }}>
          <thead>
            <tr>
              <th scope="col">{dimensionLabels[dimension]}</th>
              <th scope="col" className="num">
                Balance ({currency})
              </th>
              <th scope="col" className="num">
                Share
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
                        width: 10,
                        height: 10,
                        borderRadius: "3px",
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

function AccountsSection(): React.JSX.Element {
  const params = useMemo(() => ({ since: isoDaysAgo(400), until: isoDate(new Date()) }), []);
  const overview = useAccountOverview(params);

  if (overview.isPending) {
    return <LoadingState label="accounts" />;
  }
  if (overview.isError) {
    return (
      <ErrorState
        label="accounts"
        error={overview.error}
        onRetry={() => {
          void overview.refetch();
        }}
      />
    );
  }
  if (overview.data.accounts.length === 0) {
    return <EmptyState label="accounts" />;
  }

  return <AccountOverview accounts={overview.data.accounts} snapshots={overview.data.snapshots} />;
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

const updateDateFormat = new Intl.DateTimeFormat("en-DK", {
  dateStyle: "medium",
  timeStyle: "short",
});

function LastUpdated({ value }: { readonly value: string | null }): React.JSX.Element {
  if (value === null) {
    return (
      <Box component="span" aria-label="Last data import unavailable" color="text.secondary">
        —
      </Box>
    );
  }
  const formatted = updateDateFormat.format(new Date(value));
  return (
    <time dateTime={value} aria-label={`Last data import ${formatted}`}>
      {formatted}
    </time>
  );
}

function BalanceChanged({ value }: { readonly value: string | null }): React.JSX.Element {
  if (value === null) {
    return (
      <Box component="span" aria-label="Last balance change unavailable" color="text.secondary">
        —
      </Box>
    );
  }
  const formatted = formatCalendarDate(value);
  return (
    <time dateTime={value} aria-label={`Balance last changed ${formatted}`}>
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
  if (snapshot?.monthDelta === null || snapshot === undefined) {
    return (
      <Box
        component="span"
        aria-label="Monthly change unavailable"
        sx={{ color: "text.secondary" }}
      >
        —
      </Box>
    );
  }

  const currency = supportedCurrency(currencyCode);
  const value =
    currency === null
      ? `${snapshot.monthDelta >= 0 ? "+" : ""}${formatCompact(snapshot.monthDelta)} ${currencyCode}`
      : formatSignedMoney(snapshot.monthDelta, currency);
  const direction =
    snapshot.monthDelta > 0 ? "Increased" : snapshot.monthDelta < 0 ? "Decreased" : "Unchanged";

  return (
    <Box
      component="span"
      aria-label={`${direction} by ${value} since ${snapshot.comparisonAsOf ?? "last month"}`}
      title={`Compared with ${snapshot.comparisonAsOf ?? "last month"}`}
      sx={{
        color:
          snapshot.monthDelta > 0
            ? "success.main"
            : snapshot.monthDelta < 0
              ? "error.main"
              : "text.secondary",
        fontVariantNumeric: "tabular-nums",
        fontWeight: 600,
      }}
    >
      {value}
    </Box>
  );
}

// Shared by the column header and every row so balances align in one column.
const accountRowColumns = "1fr auto 1.25rem";

const ellipsis = {
  display: "block",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} as const;

export function AccountOverview({
  accounts,
  snapshots: accountSnapshots,
}: AccountOverviewProps): React.JSX.Element {
  const displayCurrency = useDisplayCurrency();
  const { theme } = useThemeMode();
  const [mode, setMode] = useState(readAccountDisplayMode);
  const [saveFailed, setSaveFailed] = useState(false);
  const snapshots = useMemo(
    () => accountBalanceSnapshots(accountSnapshots, mode, displayCurrency),
    [accountSnapshots, mode, displayCurrency],
  );
  const orderedAccounts = useMemo(() => sortAccountsByKindGroup(accounts), [accounts]);
  // A faint wash of the group's donut colour; dark mode needs a touch more to register.
  const tintOpacity = theme === "dark" ? 0.08 : 0.07;
  const modeOptions: readonly SegmentedOption<AccountDisplayMode>[] = [
    { value: "display", label: displayCurrency },
    { value: "account", label: "Account currency" },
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
      title="Tracked accounts"
      actions={
        <SegmentedControl
          ariaLabel="Account balance display"
          options={modeOptions}
          value={mode}
          onChange={changeMode}
        />
      }
    >
      {saveFailed && (
        <Typography role="status" variant="body2" color="text.secondary">
          This browser could not save your currency preference.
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
          fontSize: "0.78rem",
          fontWeight: 600,
          letterSpacing: "0.05em",
          textTransform: "uppercase",
        }}
      >
        <span>Account</span>
        <Box component="span" sx={{ textAlign: "right" }}>
          Balance · 1-month change
        </Box>
      </Box>
      <Box
        component="ul"
        // Explicit role: Safari drops list semantics once list-style is removed.
        role="list"
        aria-label="Tracked accounts"
        sx={{ listStyle: "none", m: 0, p: 0 }}
      >
        {orderedAccounts.map((account) => {
          const group = overviewKindGroup(account.reporting_kind);
          return (
            <AccountRow
              key={account.account_id}
              account={account}
              group={group}
              tint={alpha(overviewKindGroupColor(group, paletteTokens[theme].chart), tintOpacity)}
              currencyCode={mode === "account" ? account.currency : displayCurrency}
              snapshot={snapshots.get(account.account_id)}
            />
          );
        })}
      </Box>
    </Panel>
  );
}

/** One aligned account row; identifiers and freshness sit behind a native
 * disclosure so the list scans as names and balances first. */
function AccountRow({
  account,
  group,
  tint,
  currencyCode,
  snapshot,
}: {
  readonly account: AccountSummary;
  readonly group: OverviewKindGroup;
  readonly tint: string;
  readonly currencyCode: string;
  readonly snapshot: AccountBalanceSnapshot | undefined;
}): React.JSX.Element {
  const meta = [account.provider, account.kind, account.entity_name]
    .filter((part) => part !== "")
    .join(" · ");

  return (
    <Box
      component="li"
      data-kind-group={group}
      sx={{
        bgcolor: tint,
        borderBottom: "1px solid",
        borderColor: "divider",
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
            <Box component="span" sx={visuallyHidden}>
              {overviewKindGroupLabel(group)}:{" "}
            </Box>
            <Box component="span" title={account.name} sx={{ ...ellipsis, fontWeight: 600 }}>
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
              title={snapshot ? `Balance as of ${snapshot.asOf}` : undefined}
              sx={{ display: "block", fontWeight: 600, fontVariantNumeric: "tabular-nums" }}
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
          <dt>IBAN</dt>
          <Box component="dd" className="mono">
            {account.iban_masked === "" ? (
              <Box component="span" aria-label="IBAN not applicable">
                —
              </Box>
            ) : (
              account.iban_masked
            )}
          </Box>
          <dt>Currency</dt>
          <dd>{account.currency}</dd>
          <dt>Last import</dt>
          <dd>
            <LastUpdated value={account.last_updated_at} />
          </dd>
          <dt>Balance changed</dt>
          <dd>
            <BalanceChanged value={account.balance_changed_on} />
          </dd>
        </Box>
      </Box>
    </Box>
  );
}
