/** Overview: net-worth trend, allocation donut, account dimension. */

import { useMemo, useState } from "react";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";

import {
  useAccounts,
  useAllocation,
  useAllNetWorthByAccount,
  useNetWorthTotal,
} from "../api/queries";
import type {
  AccountSummary,
  AllocationDimension,
  NetWorthPoint,
  NetWorthTotalPoint,
} from "../api/schemas";
import { EChart } from "../components/EChart";
import type { EChartOption } from "../components/EChart";
import { LineIcon } from "../components/LineIcon";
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
  isoDaysAgo,
  parseDecimal,
} from "../money";
import type { Currency } from "../money";
import { useThemeMode } from "../theme";
import { paletteTokens } from "../theme/tokens";
import type { ColorTokens } from "../theme/tokens";
import {
  accountBalanceSnapshots,
  allocationData,
  allocationSlices,
  latestNetWorth,
  netWorthSeries,
  periodChange,
} from "../transforms";
import type { AccountBalanceSnapshot, ColoredAllocationDatum } from "../transforms";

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
const netWorthAxisFormat = new Intl.NumberFormat("en-DK", {
  notation: "compact",
  maximumFractionDigits: 2,
});

function formatCalendarDate(value: string): string {
  return calendarDateFormat.format(new Date(`${value}T00:00:00Z`));
}

export function OverviewPage(): React.JSX.Element {
  return (
    <>
      <PageHeader title="Overview" />
      <NetWorthSection />
      <Box
        sx={{
          display: "grid",
          gap: 2,
          gridTemplateColumns: { xs: "1fr", lg: "repeat(12, minmax(0, 1fr))" },
          alignItems: "start",
        }}
      >
        <Box sx={{ gridColumn: { lg: "span 7" }, minWidth: 0 }}>
          <AccountsSection />
        </Box>
        <Box sx={{ gridColumn: { lg: "span 5" }, minWidth: 0 }}>
          <AllocationSection />
        </Box>
      </Box>
    </>
  );
}

function NetWorthSection(): React.JSX.Element {
  const params = useMemo(() => ({ since: isoDaysAgo(365) }), []);
  const netWorth = useNetWorthTotal(params);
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
  if (netWorth.data.points.length === 0) {
    return <EmptyState label="net-worth history" />;
  }

  const points = netWorth.data.points;
  const option = buildNetWorthOption(points, paletteTokens[theme]);

  return (
    <Panel title="Household net worth">
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: "minmax(0, 1fr)",
          gap: 2,
          alignItems: "center",
          "@media (min-width: 1200px)": {
            gridTemplateColumns: "minmax(15rem, 0.32fr) minmax(0, 1fr)",
            gap: 2,
          },
        }}
      >
        <NetWorthSummary points={points} />
        <EChart
          option={option}
          height={284}
          ariaLabel="Linked DKK and EUR household net-worth trends with separate currency scales"
        />
      </Box>
    </Panel>
  );
}

export function buildNetWorthOption(
  points: readonly NetWorthTotalPoint[],
  tokens: ColorTokens,
): EChartOption {
  const dkkSeries = netWorthSeries(points, "DKK");
  const eurSeries = netWorthSeries(points, "EUR");
  const dateBounds = points.reduce<{ min: string; max: string } | null>((bounds, point) => {
    if (bounds === null) {
      return { min: point.as_of, max: point.as_of };
    }
    return {
      min: point.as_of < bounds.min ? point.as_of : bounds.min,
      max: point.as_of > bounds.max ? point.as_of : bounds.max,
    };
  }, null);
  return {
    color: [tokens.chart[0], tokens.chart[1]],
    tooltip: { trigger: "axis", axisPointer: { type: "line" } },
    axisPointer: { link: [{ xAxisIndex: [0, 1] }] },
    grid: [
      { left: 82, right: 16, top: 12, height: 108 },
      { left: 82, right: 16, top: 154, height: 108 },
    ],
    xAxis: [
      {
        type: "time",
        gridIndex: 0,
        ...(dateBounds ? { min: dateBounds.min, max: dateBounds.max } : {}),
        axisLabel: { show: false },
      },
      {
        type: "time",
        gridIndex: 1,
        ...(dateBounds ? { min: dateBounds.min, max: dateBounds.max } : {}),
        axisLabel: { color: tokens.textMuted },
      },
    ],
    yAxis: [
      {
        type: "value",
        gridIndex: 0,
        scale: true,
        name: "DKK",
        nameTextStyle: { color: tokens.chart[0], fontWeight: 600, fontSize: 11 },
        axisLabel: {
          color: tokens.textMuted,
          formatter: (value: number) => netWorthAxisFormat.format(value),
        },
        splitLine: { lineStyle: { color: tokens.border, opacity: 0.55 } },
      },
      {
        type: "value",
        gridIndex: 1,
        scale: true,
        name: "EUR",
        nameTextStyle: { color: tokens.chart[1], fontWeight: 600, fontSize: 11 },
        axisLabel: {
          color: tokens.textMuted,
          formatter: (value: number) => netWorthAxisFormat.format(value),
        },
        splitLine: { lineStyle: { color: tokens.border, opacity: 0.55 } },
      },
    ],
    series: [
      {
        name: "Net worth (DKK)",
        type: "line",
        xAxisIndex: 0,
        yAxisIndex: 0,
        showSymbol: false,
        lineStyle: { width: 2 },
        data: dkkSeries.map((point) => [...point]),
        tooltip: { valueFormatter: (value) => formatMoney(Number(value), "DKK") },
      },
      {
        name: "Net worth (EUR)",
        type: "line",
        xAxisIndex: 1,
        yAxisIndex: 1,
        showSymbol: false,
        lineStyle: { width: 2 },
        data: eurSeries.map((point) => [...point]),
        tooltip: { valueFormatter: (value) => formatMoney(Number(value), "EUR") },
      },
    ],
  };
}

/** Latest DKK and EUR totals side by side (ADR-0004), then the change across
 * the loaded window, measured on the DKK series. */
export function NetWorthSummary({
  points,
}: {
  readonly points: readonly NetWorthTotalPoint[];
}): React.JSX.Element {
  const latest = latestNetWorth(points);
  const dkkSeries = netWorthSeries(points, "DKK");
  const change = periodChange(dkkSeries);
  const since = dkkSeries[0]?.[0] ?? null;
  const legs = [
    ["DKK", latest === null ? null : parseDecimal(latest.balance_dkk), "text.primary"],
    ["EUR", latest === null ? null : parseDecimal(latest.balance_eur), "text.secondary"],
  ] as const;

  return (
    <Box sx={{ minWidth: 0, "@media (min-width: 1200px)": { pr: 1 } }}>
      <Box
        component="dl"
        sx={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "baseline",
          columnGap: 3,
          rowGap: 0.25,
          m: 0,
        }}
      >
        {legs.map(([currency, value, color]) => (
          <div key={currency}>
            <Box component="dt" sx={visuallyHidden}>
              Net worth in {currency}
            </Box>
            <Box
              component="dd"
              sx={{
                m: 0,
                color,
                fontSize: { xs: "1.625rem", sm: "1.875rem", xl: "2rem" },
                fontWeight: 600,
                letterSpacing: "-0.02em",
                lineHeight: 1.15,
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {formatMoney(value, currency)}
            </Box>
          </div>
        ))}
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
            in DKK since <time dateTime={since}>{formatCalendarDate(since)}</time>
          </>
        )}
      </Box>
    </Box>
  );
}

export function AllocationSection(): React.JSX.Element {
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
      <AllocationBody dimension={dimension} state={allocation} />
    </Panel>
  );
}

function AllocationBody({
  dimension,
  state,
}: {
  readonly dimension: AllocationDimension;
  readonly state: ReturnType<typeof useAllocation>;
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

  const data = allocationData(state.data.slices);
  if (data.length === 0) {
    return <EmptyState label="allocation" />;
  }

  return (
    <AllocationDonut
      dimension={dimension}
      slices={allocationSlices(data, paletteTokens[theme].chart)}
    />
  );
}

export function AllocationDonut({
  dimension,
  slices,
}: {
  readonly dimension: AllocationDimension;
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
    <Box
      sx={{
        display: "grid",
        gap: { xs: 1.5, sm: 2.5 },
        alignItems: "center",
        // Side-by-side only where the panel is wide: full-width below lg,
        // and the 5/12 column from xl. At lg the column is too narrow for
        // donut + table, so they stack instead of scrolling the table.
        gridTemplateColumns: {
          xs: "1fr",
          sm: "156px minmax(0, 1fr)",
          lg: "1fr",
          xl: "156px minmax(0, 1fr)",
        },
        mt: 1,
      }}
    >
      <Box sx={{ position: "relative", width: 156, height: 156, mx: "auto" }}>
        <EChart
          option={option}
          height={156}
          ariaLabel={`Allocation by ${dimensionLabels[dimension]} (EUR leg)`}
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
          <Typography sx={{ color: "text.secondary", fontSize: "0.75rem" }}>EUR TOTAL</Typography>
        </Box>
      </Box>
      <TableScroll>
        <table className="dataTable" style={{ marginTop: 0 }}>
          <thead>
            <tr>
              <th scope="col">{dimensionLabels[dimension]}</th>
              <th scope="col" className="num">
                Balance (EUR)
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
    </Box>
  );
}

function AccountsSection(): React.JSX.Element {
  const accounts = useAccounts();
  const historyParams = useMemo(() => ({ since: isoDaysAgo(400), limit: 10_000 }), []);
  const balances = useAllNetWorthByAccount(historyParams);

  if (accounts.isPending || balances.isPending) {
    return <LoadingState label="accounts" />;
  }
  if (accounts.isError || balances.isError) {
    const error =
      accounts.error ??
      balances.error ??
      new Error("The accounts query failed without providing error details.");
    return (
      <ErrorState
        label="accounts"
        error={error}
        onRetry={() => {
          void accounts.refetch();
          void balances.refetch();
        }}
      />
    );
  }
  if (accounts.data.length === 0) {
    return <EmptyState label="accounts" />;
  }

  return (
    <Panel title="Tracked accounts">
      <AccountOverview accounts={accounts.data} points={balances.data.points} />
    </Panel>
  );
}

type AccountOverviewProps = {
  readonly accounts: readonly AccountSummary[];
  readonly points: readonly NetWorthPoint[];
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
const accountRowColumns = "minmax(0, 1fr) auto 1.25rem";

const ellipsis = {
  display: "block",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} as const;

export function AccountOverview({ accounts, points }: AccountOverviewProps): React.JSX.Element {
  const snapshots = useMemo(() => accountBalanceSnapshots(points), [points]);

  return (
    <>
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
        {accounts.map((account) => (
          <AccountRow
            key={account.account_id}
            account={account}
            snapshot={snapshots.get(account.account_id)}
          />
        ))}
      </Box>
    </>
  );
}

/** One aligned account row; identifiers and freshness sit behind a native
 * disclosure so the list scans as names and balances first. */
function AccountRow({
  account,
  snapshot,
}: {
  readonly account: AccountSummary;
  readonly snapshot: AccountBalanceSnapshot | undefined;
}): React.JSX.Element {
  const meta = [account.provider, account.kind, account.entity_name]
    .filter((part) => part !== "")
    .join(" · ");

  return (
    <Box
      component="li"
      sx={{ borderBottom: "1px solid", borderColor: "divider", "&:last-of-type": { border: 0 } }}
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
              {balanceLabel(snapshot, account.currency)}
            </Box>
            <Box component="span" sx={{ display: "block", fontSize: "0.8rem" }}>
              <DeltaValue snapshot={snapshot} currencyCode={account.currency} />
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
