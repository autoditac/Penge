/** Overview net worth: a single EUR amount, change and timeline.
 * @vitest-environment jsdom
 */
import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NetWorthTotalPoint } from "../src/api/schemas";
import type { EChartOption } from "../src/components/EChart";
import { formatMoney } from "../src/money";
import { renderWithTheme } from "./test-utils";

const { query, chart } = vi.hoisted(() => ({
  query: vi.fn(),
  chart: vi.fn<(props: { option: EChartOption }) => null>(() => null),
}));
vi.mock("../src/api/queries", () => ({
  useNetWorthTotal: query,
  useAccountOverview: () => ({ data: { accounts: [], snapshots: [] } }),
  useAllocation: () => ({ data: { slices: [] } }),
}));
vi.mock("../src/components/EChart", () => ({ EChart: chart }));

const { NetWorthSummary, OverviewPage } = await import("../src/pages/Overview");
// Testing Library collapses the non-breaking spaces Intl puts in currency strings.
function money(value: number | null, currency: "DKK" | "EUR"): string {
  return formatMoney(value, currency).replace(/\s+/g, " ");
}

function point(asOf: string, dkk: string | null, eur: string | null): NetWorthTotalPoint {
  return { as_of: asOf, balance_dkk: dkk, balance_eur: eur };
}

describe("Overview history", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("bounds the chart and change to the same three calendar months, clamped to month end", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-05-31T00:01:00Z"));
    query.mockReturnValue({
      data: {
        points: [
          point("2024-02-28", null, "1"),
          point("2024-02-29", "750", "100"),
          point("2024-05-31", "810", "110"),
        ],
      },
    });
    renderWithTheme(<OverviewPage />);

    expect(query).toHaveBeenCalledWith({
      since: "2024-02-29",
      until: "2024-05-31",
      require_complete_eur: true,
    });
    expect(chart.mock.calls[0]?.[0].option.series).toMatchObject([
      {
        data: [
          ["2024-02-29", 100],
          ["2024-05-31", 110],
        ],
      },
    ]);
    expect(screen.getByText(/^\+10\s?%$/)).toBeInTheDocument();
    expect(screen.getByText("29 Feb 2024")).toBeInTheDocument();
    expect(screen.getByText("Last 3 months")).toBeInTheDocument();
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
      },
    ]);
    expect(screen.getByText(money(110, "EUR"))).toBeInTheDocument();
    expect(screen.getByText(/^\+10\s?%$/)).toBeInTheDocument();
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
      />,
    );

    expect(screen.queryByText(/DKK/)).not.toBeInTheDocument();
    expect(screen.queryByText(money(8_800_000, "DKK"))).not.toBeInTheDocument();
    expect(screen.getByText("Net worth in EUR")).toBeInTheDocument();
    expect(screen.getByText(money(1_180_000, "EUR"))).toBeInTheDocument();
    expect(screen.getByText(/^\+18\s?%$/)).toBeInTheDocument();
    expect(document.querySelector('time[datetime="2025-11-03"]')).toHaveTextContent("3 Nov 2025");
  });

  it("omits the plus sign on declines", () => {
    renderWithTheme(
      <NetWorthSummary
        points={[point("2025-11-03", null, "100"), point("2026-04-29", null, "95")]}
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
      />,
    );
    expect(screen.getByText(money(null, "EUR"))).toBeInTheDocument();
    expect(screen.getByText("Change over this window unavailable")).toBeInTheDocument();
  });

  it("does not report zero change for a single observation", () => {
    renderWithTheme(<NetWorthSummary points={[point("2026-04-29", null, "1180000")]} />);
    expect(screen.getByText("Change over this window unavailable")).toBeInTheDocument();
  });
});
