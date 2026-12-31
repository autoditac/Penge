/** Performance chart tooltips & demo statement-table regressions (ADR-0070).
 * @vitest-environment jsdom
 */
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AccountSummary, NetWorthPoint, NetWorthTotalPoint } from "../src/api/schemas";
import type { EChartOption } from "../src/components/EChart";
import { demoAccountOverview, demoNetWorthByAccountFor } from "../src/demo/fixtures";
import { formatShare } from "../src/money";
import { renderWithTheme } from "./test-utils";

const {
  useAccountsMock,
  useAllNetWorthByAccountMock,
  useAllocationMock,
  useNetWorthTotalMock,
  chartMock,
} = vi.hoisted(() => ({
  useAccountsMock: vi.fn(),
  useAllNetWorthByAccountMock: vi.fn(),
  useAllocationMock: vi.fn(),
  useNetWorthTotalMock: vi.fn(),
  chartMock: vi.fn<(props: { option: EChartOption; ariaLabel: string }) => null>(() => null),
}));

vi.mock("../src/api/queries", () => ({
  useAccounts: useAccountsMock,
  useAllNetWorthByAccount: useAllNetWorthByAccountMock,
  useAllocation: useAllocationMock,
  useBenchmarkDaily: () => ({ data: undefined, isPending: false, isError: false }),
  useBenchmarks: () => ({ data: [], isPending: false, isError: false }),
  useCashflowDaily: () => ({ data: { points: [] }, isPending: false, isError: false }),
  useFees: () => ({ data: { rows: [] }, isPending: false, isError: false }),
  useNetWorthTotal: useNetWorthTotalMock,
  useReturnsDaily: () => ({ data: { points: [] }, isPending: false, isError: false }),
  useReturnsSummary: () => ({ data: { entries: [] }, isPending: false, isError: false }),
}));
vi.mock("../src/components/EChart", () => ({ EChart: chartMock }));

const { PerformancePage } = await import("../src/pages/Performance");

function makeAccount(id: string, name: string, kind: string): AccountSummary {
  return {
    account_id: id,
    balance_changed_on: "2026-01-15",
    currency: "EUR",
    entity_id: "e1",
    entity_name: "Person A",
    iban_masked: "",
    kind,
    last_updated_at: null,
    name,
    provider: "nordnet",
    reporting_kind: kind,
  };
}

function makeAccountPoint(
  accountId: string,
  asOf: string,
  chartEur: string,
  stmtEur: string,
  estimated: boolean,
): NetWorthPoint {
  return {
    account_currency: "EUR",
    account_id: accountId,
    as_of: asOf,
    balance_acct_ccy: chartEur,
    balance_dkk: null,
    balance_eur: chartEur,
    entity_id: "e1",
    estimated,
    statement_balance_acct_ccy: stmtEur,
    statement_balance_dkk: null,
    statement_balance_eur: stmtEur,
  };
}

function makeTotalPoint(
  asOf: string,
  chartEur: string,
  stmtEur: string,
  estimated: boolean,
): NetWorthTotalPoint {
  return {
    as_of: asOf,
    balance_dkk: null,
    balance_eur: chartEur,
    estimated,
    statement_balance_dkk: null,
    statement_balance_eur: stmtEur,
  };
}

describe("Performance estimated tooltips and demo statement parity", () => {
  afterEach(() => {
    chartMock.mockClear();
    useAccountsMock.mockReset();
    useAllNetWorthByAccountMock.mockReset();
    useAllocationMock.mockReset();
    useNetWorthTotalMock.mockReset();
  });

  it("demoAccountOverview uses statement-mode points for mid-month dates", () => {
    const midMonth = "2026-01-15";
    const overview = demoAccountOverview({ since: "2026-01-01", until: midMonth });
    const statementPoints = demoNetWorthByAccountFor("statement").points;
    const expectedNordnet = statementPoints.find(
      (p) => p.account_id === "acct-nordnet-ask" && p.as_of === midMonth,
    );
    const actualNordnet = overview.snapshots.find((s) => s.account_id === "acct-nordnet-ask");

    expect(expectedNordnet).toBeDefined();
    expect(actualNordnet?.balance_eur).toBe(expectedNordnet?.statement_balance_eur);
    expect(actualNordnet?.balance_acct_ccy).toBe(expectedNordnet?.statement_balance_acct_ccy);
  });

  it("shows reported shares in DriftSection and distinct reported balances when account labels collide", () => {
    const accounts: readonly AccountSummary[] = [
      makeAccount("acct-cash", "Cash", "checking"),
      // Two distinct investment accounts whose masked labels collide.
      makeAccount("acct-inv-1", "Depot ****ot", "investment"),
      makeAccount("acct-inv-2", "Depot ****ot", "investment"),
    ];
    const acctPoints: readonly NetWorthPoint[] = [
      makeAccountPoint("acct-cash", "2026-01-15", "200.0000", "200.0000", false),
      makeAccountPoint("acct-inv-1", "2026-01-15", "300.0000", "100.0000", true),
      makeAccountPoint("acct-inv-2", "2026-01-15", "500.0000", "700.0000", true),
    ];
    const totalPoints: readonly NetWorthTotalPoint[] = [
      makeTotalPoint("2026-01-15", "1000.0000", "1000.0000", true),
    ];

    useAccountsMock.mockReturnValue({ data: accounts, isPending: false, isError: false });
    useAllNetWorthByAccountMock.mockReturnValue({
      data: { points: acctPoints, limit: 10000, offset: 0, total: acctPoints.length },
      isPending: false,
      isError: false,
    });
    useAllocationMock.mockReturnValue({
      data: { as_of: "2026-01-15", by: "kind", slices: [] },
      isPending: false,
      isError: false,
    });
    useNetWorthTotalMock.mockReturnValue({
      data: { points: totalPoints, limit: 1000, offset: 0, total: totalPoints.length },
      isPending: false,
      isError: false,
    });

    renderWithTheme(<PerformancePage />);

    // 1. DriftSection tooltip includes reported shares from statementHistory.
    const driftCall = chartMock.mock.calls.find(([props]) =>
      props.ariaLabel.includes("Asset-class weights over time"),
    );
    expect(driftCall).toBeDefined();
    const driftFormatter = (
      driftCall![0].option.tooltip as { formatter: (params: unknown) => string }
    ).formatter;
    const driftHtml = driftFormatter([
      { axisValue: "2026-01-15", seriesIndex: 0, seriesName: "Checking", value: 0.2 },
      { axisValue: "2026-01-15", seriesIndex: 1, seriesName: "Investment", value: 0.8 },
    ]);
    expect(driftHtml).toContain("estimated");
    expect(driftHtml).toContain("Reported:");

    // 2. Switch DrilldownSection to Accounts and verify colliding masked labels keep their own reported balances.
    chartMock.mockClear();
    const drilldownGroup = screen.getByRole("group", { name: "Drill-down dimension" });
    fireEvent.click(
      drilldownGroup.querySelector('button[aria-pressed="false"]') as HTMLButtonElement,
    );

    const drillCall = chartMock.mock.calls.find(([props]) =>
      props.ariaLabel.includes("Balances over time by account"),
    );
    expect(drillCall).toBeDefined();
    const drillFormatter = (
      drillCall![0].option.tooltip as { formatter: (params: unknown) => string }
    ).formatter;
    // Series order sorted by label: 0="Cash", 1="Depot ****ot" (acct-inv-1: stmt 100), 2="Depot ****ot" (acct-inv-2: stmt 700).
    const drillHtml = drillFormatter([
      { seriesIndex: 0, seriesName: "Cash", value: ["2026-01-15", 200] },
      { seriesIndex: 1, seriesName: "Depot ****ot", value: ["2026-01-15", 300] },
      { seriesIndex: 2, seriesName: "Depot ****ot", value: ["2026-01-15", 500] },
    ]);
    expect(drillHtml).toContain("100");
    expect(drillHtml).toContain("700");
  });

  it("computes trend drawdown and max drawdown from chart valuation so bridged transfer cliffs stay smoothed", () => {
    const accounts: readonly AccountSummary[] = [makeAccount("acct-cash", "Cash", "checking")];
    const totalPoints: readonly NetWorthTotalPoint[] = [
      makeTotalPoint("2026-10-10", "100000.0000", "100000.0000", false),
      // Unbridged statement drops 10% during an in-transit transfer; bridged chart drops only 1%.
      makeTotalPoint("2026-10-11", "99000.0000", "90000.0000", true),
      makeTotalPoint("2026-10-12", "100000.0000", "100000.0000", false),
    ];

    useAccountsMock.mockReturnValue({ data: accounts, isPending: false, isError: false });
    useAllNetWorthByAccountMock.mockReturnValue({
      data: { points: [], limit: 10000, offset: 0, total: 0 },
      isPending: false,
      isError: false,
    });
    useAllocationMock.mockReturnValue({
      data: { as_of: "2026-10-12", by: "kind", slices: [] },
      isPending: false,
      isError: false,
    });
    useNetWorthTotalMock.mockReturnValue({
      data: { points: totalPoints, limit: 1000, offset: 0, total: totalPoints.length },
      isPending: false,
      isError: false,
    });

    renderWithTheme(<PerformancePage />);

    // Max drawdown KPI and drawdown series reflect the bridged -1%, not the raw unbridged -10%.
    const maxDdCard = screen.getByText("Max drawdown").closest("article");
    expect(maxDdCard?.textContent).toContain(formatShare(-0.01));
    expect(maxDdCard?.textContent).not.toContain(formatShare(-0.1));
    const trendCall = chartMock.mock.calls.find(([props]) =>
      props.ariaLabel.includes("Zoomable net worth trend"),
    );
    expect(trendCall).toBeDefined();
    const series = trendCall![0].option.series as ReadonlyArray<{
      readonly data: ReadonlyArray<readonly [string, number | null]>;
    }>;
    expect(series[1]?.data?.[0]).toEqual(["2026-10-10", 0]);
    expect(series[1]?.data?.[1]?.[0]).toBe("2026-10-11");
    expect(series[1]?.data?.[1]?.[1]).toBeCloseTo(-0.01, 6);
    expect(series[1]?.data?.[2]).toEqual(["2026-10-12", 0]);
  });
});
