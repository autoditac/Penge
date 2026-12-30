/** Overview net worth: one display-currency amount, change and timeline.
 * @vitest-environment jsdom
 */
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NetWorthTotalPoint } from "../src/api/schemas";
import type { EChartOption } from "../src/components/EChart";
import { DisplayCurrencyProvider } from "../src/displayCurrency";
import { i18n } from "../src/i18n";
import { formatMoney } from "../src/money";
import { renderWithTheme } from "./test-utils";

const { query, chart, accountQuery } = vi.hoisted(() => ({
  query: vi.fn(),
  chart: vi.fn<(props: { option: EChartOption }) => null>(() => null),
  accountQuery: vi.fn<(params: unknown) => unknown>(() => ({
    data: { accounts: [], snapshots: [] },
  })),
}));
vi.mock("../src/api/queries", () => ({
  useNetWorthTotal: query,
  useAccountOverview: accountQuery,
  useAllocation: () => ({ data: { slices: [] } }),
}));
vi.mock("../src/components/EChart", () => ({ EChart: chart }));

const { NetWorthSummary, OverviewPage } = await import("../src/pages/Overview");
// Testing Library collapses the non-breaking spaces Intl puts in currency strings.
function money(value: number | null, currency: "DKK" | "EUR"): string {
  return formatMoney(value, currency).replace(/\s+/g, " ");
}

function point(
  asOf: string,
  dkk: string | null,
  eur: string | null,
  overrides: Partial<NetWorthTotalPoint> = {},
): NetWorthTotalPoint {
  return {
    as_of: asOf,
    balance_dkk: dkk,
    balance_eur: eur,
    estimated: false,
    statement_balance_dkk: dkk,
    statement_balance_eur: eur,
    ...overrides,
  };
}

describe("Overview history", () => {
  afterEach(() => {
    vi.useRealTimers();
    window.localStorage.clear();
    query.mockClear();
    chart.mockClear();
    accountQuery.mockClear();
  });

  it("applies the page timeframe to tracked-account balances and changes", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-29T12:00:00Z"));
    query.mockReturnValue({ data: { points: [point("2026-04-29", "825", "110")] } });
    accountQuery.mockReturnValue({
      data: {
        accounts: [
          {
            account_id: "cash",
            currency: "EUR",
            entity_id: "person-a",
            entity_name: "Person A",
            iban_masked: "",
            kind: "checking",
            reporting_kind: "checking",
            last_updated_at: null,
            balance_changed_on: null,
            name: "Cash account",
            provider: "bank",
          },
        ],
        snapshots: [],
      },
    });
    renderWithTheme(<OverviewPage />);

    expect(accountQuery).toHaveBeenLastCalledWith({
      since: "2026-01-01",
      until: "2026-04-29",
      compare_to: "2026-01-01",
    });
    expect(screen.getByText("Balance · Change since 1 Jan 2026")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Last month" }));

    expect(accountQuery).toHaveBeenLastCalledWith({
      since: "2026-03-01",
      until: "2026-03-31",
      compare_to: "2026-03-01",
    });
    expect(
      screen.getByText("Balance on 31 Mar 2026 · Change since 1 Mar 2026"),
    ).toBeInTheDocument();
  });

  it("labels the page and the account columns in German", async () => {
    await i18n.changeLanguage("de");
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-29T12:00:00Z"));
    query.mockReturnValue({ data: { points: [point("2026-04-29", "825", "110")] } });
    accountQuery.mockReturnValue({
      data: {
        accounts: [
          {
            account_id: "cash",
            currency: "EUR",
            entity_id: "person-a",
            entity_name: "Person A",
            iban_masked: "",
            kind: "checking",
            reporting_kind: "checking",
            last_updated_at: null,
            balance_changed_on: null,
            name: "Cash account",
            provider: "bank",
          },
        ],
        snapshots: [],
      },
    });
    renderWithTheme(<OverviewPage />);

    expect(screen.getByRole("heading", { name: "Übersicht" })).toBeInTheDocument();
    expect(screen.getByText("Nettovermögen des Haushalts")).toBeInTheDocument();
    expect(screen.getByText("Kontostand · Veränderung seit 1. Jan. 2026")).toBeInTheDocument();
    expect(screen.getByText("Guthaben")).toBeInTheDocument();
  });

  it("defaults to this calendar year and clamps Last 3 months to month end", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-05-31T00:01:00Z"));
    query.mockReturnValue({
      data: {
        points: [
          point("2024-01-01", "700", "90"),
          point("2024-02-28", null, "1"),
          point("2024-02-29", "750", "100"),
          point("2024-05-31", "810", "110"),
        ],
      },
    });
    renderWithTheme(<OverviewPage />);

    expect(query).toHaveBeenCalledWith({
      since: "2024-01-01",
      until: "2024-05-31",
      valuation: "chart",
      require_complete_eur: true,
    });
    expect(screen.getByRole("button", { name: "This year" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "Last 3 months" }));

    expect(query).toHaveBeenLastCalledWith({
      since: "2024-02-29",
      until: "2024-05-31",
      valuation: "chart",
      require_complete_eur: true,
    });
    expect(chart.mock.calls.at(-1)?.[0].option.series).toMatchObject([
      {
        data: [
          ["2024-02-29", 100],
          ["2024-05-31", 110],
        ],
      },
      { name: "Latest", data: [["2024-05-31", 110]] },
    ]);
    expect(screen.getByText(/^\+10\s?%$/)).toBeInTheDocument();
    expect(screen.getByText("29 Feb 2024")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Last 3 months" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("re-queries a preset range and plots the DKK leg when DKK is selected", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-29T12:00:00Z"));
    window.localStorage.setItem("penge-webui-display-currency", "DKK");
    query.mockReturnValue({
      data: {
        points: [
          point("2026-01-31", "700", "94"),
          point("2026-04-01", "750", "100"),
          point("2026-04-29", "825", "110"),
        ],
      },
    });
    renderWithTheme(
      <DisplayCurrencyProvider>
        <OverviewPage />
      </DisplayCurrencyProvider>,
    );

    expect(query).toHaveBeenLastCalledWith({
      since: "2026-01-01",
      until: "2026-04-29",
      valuation: "chart",
      require_complete_dkk: true,
    });
    expect(screen.getByText(money(825, "DKK"))).toBeInTheDocument();
    expect(screen.queryByText(money(110, "EUR"))).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "This month" }));

    expect(query).toHaveBeenLastCalledWith({
      since: "2026-04-01",
      until: "2026-04-29",
      valuation: "chart",
      require_complete_dkk: true,
    });
    expect(chart.mock.lastCall?.[0].option.series).toMatchObject([
      {
        name: "Net worth (DKK)",
        data: [
          ["2026-04-01", 750],
          ["2026-04-29", 825],
        ],
      },
      { name: "Latest", data: [["2026-04-29", 825]] },
    ]);
    expect(screen.getByText(/^\+10\s?%$/)).toBeInTheDocument();
  });

  it("keeps API-marked incomplete EUR totals as gaps and calculates change after recovery", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-29T12:00:00Z"));
    query.mockReturnValue({
      data: {
        points: [
          point("2026-04-27", "750", null),
          point("2026-04-28", "750", "100"),
          point("2026-04-29", "825", "110"),
        ],
      },
    });
    renderWithTheme(<OverviewPage />);

    expect(chart.mock.calls[0]?.[0].option.series).toMatchObject([
      {
        data: [
          ["2026-04-27", null],
          ["2026-04-28", 100],
          ["2026-04-29", 110],
        ],
        // The baseline is where the change is measured from: after recovery.
        markLine: { data: [{ yAxis: 100 }] },
      },
      { name: "Latest", data: [["2026-04-29", 110]] },
    ]);
    expect(screen.getByText(money(110, "EUR"))).toBeInTheDocument();
    expect(screen.getByText(/^\+10\s?%$/)).toBeInTheDocument();
  });

  it("keeps the headline total and period change on statement values while plotting chart values", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-29T12:00:00Z"));
    query.mockReturnValue({
      data: {
        points: [
          point("2026-04-01", "787.5", "105", {
            estimated: true,
            statement_balance_dkk: "750",
            statement_balance_eur: "100",
          }),
          point("2026-04-29", "825", "110"),
        ],
      },
    });
    renderWithTheme(<OverviewPage />);

    // Chart plots the estimated start value (105), while the baseline and
    // headline % change measure from the reported statement value (100 -> 110 = +10%).
    expect(chart.mock.calls[0]?.[0].option.series).toMatchObject([
      {
        data: [
          ["2026-04-01", 105],
          ["2026-04-29", 110],
        ],
        markLine: { data: [{ yAxis: 100 }] },
      },
      { name: "Latest", data: [["2026-04-29", 110]] },
    ]);
    expect(screen.getByText(/^\+10\s?%$/)).toBeInTheDocument();
    expect(
      screen.queryByText(/Between monthly statements, the line estimates changes/),
    ).not.toBeInTheDocument();
  });
});

describe("NetWorthSummary", () => {
  it("shows only the latest EUR total and change since the first EUR observation", () => {
    renderWithTheme(
      <NetWorthSummary
        points={[
          point("2025-11-01", "8000000", null),
          point("2025-11-03", null, "1000000"),
          point("2026-04-29", "8800000", "1180000"),
        ]}
        currency="EUR"
      />,
    );

    expect(screen.queryByText(/DKK/)).not.toBeInTheDocument();
    expect(screen.queryByText(money(8_800_000, "DKK"))).not.toBeInTheDocument();
    expect(screen.getByText("Net worth in EUR")).toBeInTheDocument();
    expect(screen.getByText(money(1_180_000, "EUR"))).toBeInTheDocument();
    expect(screen.getByText(/^\+18\s?%$/)).toBeInTheDocument();
    expect(document.querySelector('time[datetime="2025-11-03"]')).toHaveTextContent("3 Nov 2025");
  });

  it("shows only the DKK total when DKK is the display currency", () => {
    renderWithTheme(
      <NetWorthSummary
        points={[point("2025-11-03", "7500", "1000"), point("2026-04-29", "8250", "1100")]}
        currency="DKK"
      />,
    );

    expect(screen.getByText("Net worth in DKK")).toBeInTheDocument();
    expect(screen.getByText(money(8250, "DKK"))).toBeInTheDocument();
    expect(screen.queryByText(/€/)).not.toBeInTheDocument();
  });

  it("shows the change sentence with German number and date formats", async () => {
    await i18n.changeLanguage("de");
    renderWithTheme(
      <NetWorthSummary
        points={[point("2025-11-03", "7500", "1000"), point("2026-04-29", "8250", "1180")]}
        currency="EUR"
      />,
    );

    expect(screen.getByText("Nettovermögen in EUR")).toBeInTheDocument();
    expect(screen.getByText(/^\+18\s?%$/)).toBeInTheDocument();
    expect(document.querySelector('time[datetime="2025-11-03"]')).toHaveTextContent("3. Nov. 2025");
    expect(screen.getByText(/seit/)).toBeInTheDocument();
  });

  it("omits the plus sign on declines", () => {
    renderWithTheme(
      <NetWorthSummary
        points={[point("2025-11-03", null, "100"), point("2026-04-29", null, "95")]}
        currency="EUR"
      />,
    );
    expect(screen.getByText(/^-5\s?%$/)).toBeInTheDocument();
  });

  it("does not present a stale amount or change when the latest EUR value is missing", () => {
    renderWithTheme(
      <NetWorthSummary
        points={[
          point("2026-04-27", null, "100"),
          point("2026-04-28", null, "125"),
          point("2026-04-29", "950", null),
        ]}
        currency="EUR"
      />,
    );
    expect(screen.getByText(money(null, "EUR"))).toBeInTheDocument();
    expect(screen.getByText("Change over this window unavailable")).toBeInTheDocument();
  });

  it("does not report zero change for a single observation", () => {
    renderWithTheme(
      <NetWorthSummary points={[point("2026-04-29", null, "1180000")]} currency="EUR" />,
    );
    expect(screen.getByText("Change over this window unavailable")).toBeInTheDocument();
  });
});
