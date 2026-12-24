import { describe, expect, it } from "vitest";

import { i18n } from "../src/i18n";

import type {
  AccountSummary,
  CashflowPoint,
  NetWorthPoint,
  NetWorthTotalPoint,
} from "../src/api/schemas";
import { liquidKinds } from "../src/config/targets";
import {
  accountBalanceSnapshots,
  accountGroupTotal,
  allocationData,
  allocationSlices,
  allocationDrift,
  accountOverviewSnapshots,
  drawdownSeries,
  kindWeightHistory,
  latestNetWorth,
  liquidShare,
  maxDrawdown,
  monthOverMonthChange,
  monthlyCashflow,
  netWorthSeries,
  perAccountSeries,
  perKindSeries,
  periodChange,
  savingsRateSeries,
} from "../src/transforms";

const points: NetWorthTotalPoint[] = [
  {
    as_of: "2026-01-01",
    balance_dkk: "1000.0000",
    balance_eur: "134.0000",
    estimated: false,
    statement_balance_dkk: "1000.0000",
    statement_balance_eur: "134.0000",
  },
  {
    as_of: "2026-01-02",
    balance_dkk: null,
    balance_eur: "135.0000",
    estimated: false,
    statement_balance_dkk: null,
    statement_balance_eur: "135.0000",
  },
  {
    as_of: "2026-01-03",
    balance_dkk: "1100.0000",
    balance_eur: "147.0000",
    estimated: false,
    statement_balance_dkk: "1100.0000",
    statement_balance_eur: "147.0000",
  },
];

describe("netWorthSeries", () => {
  it("builds [date, value] pairs and skips null balances", () => {
    expect(netWorthSeries(points, "DKK")).toEqual([
      ["2026-01-01", 1000],
      ["2026-01-03", 1100],
    ]);
    expect(netWorthSeries(points, "EUR")).toHaveLength(3);
  });
});

describe("latestNetWorth / periodChange", () => {
  it("returns the last point and the relative change", () => {
    expect(latestNetWorth(points)?.as_of).toBe("2026-01-03");
    expect(latestNetWorth([])).toBeNull();
    const change = periodChange(netWorthSeries(points, "DKK"));
    expect(change).toBeCloseTo(0.1);
  });

  it("returns null change for empty or zero-base series", () => {
    expect(periodChange([])).toBeNull();
    expect(periodChange([["2026-01-01", 0]])).toBeNull();
  });
});

describe("allocationData", () => {
  const slices = [
    {
      label: "checking",
      balance_eur: "100.0",
      balance_dkk: "746.0",
      weight_eur: "0.2",
      weight_dkk: "0.25",
    },
    {
      label: "pension",
      balance_eur: "400.0",
      balance_dkk: "2238.0",
      weight_eur: "0.8",
      weight_dkk: "0.75",
    },
    {
      label: "eur-only",
      balance_eur: "1.0",
      balance_dkk: null,
      weight_eur: null,
      weight_dkk: null,
    },
  ];

  it("sorts by EUR balance and keeps the EUR weight", () => {
    const data = allocationData(slices, "EUR");
    expect(data.map((datum) => datum.name)).toEqual(["pension", "checking", "eur-only"]);
    expect(data[0]?.share).toBeCloseTo(0.8);
  });

  it("uses the DKK leg and DKK weight without substituting missing DKK balances", () => {
    const data = allocationData(slices, "DKK");
    expect(data.map((datum) => datum.name)).toEqual(["pension", "checking"]);
    expect(data[0]).toEqual({ name: "pension", value: 2238, share: 0.75 });
  });
});

describe("allocationSlices", () => {
  const palette = ["c1", "c2", "c3", "c4"];
  const datum = (name: string, value: number, share: number | null = value / 100) => ({
    name,
    value,
    share,
  });

  it("gives every category a distinct colour when they fit the palette", () => {
    const slices = allocationSlices([datum("a", 50), datum("b", 30), datum("c", 20)], palette);
    expect(slices.map((slice) => slice.color)).toEqual(["c1", "c2", "c3"]);
  });

  it("groups the tail into Other with the last palette colour", () => {
    const slices = allocationSlices(
      [datum("a", 40), datum("b", 30), datum("c", 15), datum("d", 10), datum("e", 5)],
      palette,
    );
    expect(slices.map((slice) => slice.name)).toEqual(["a", "b", "c", "Other"]);
    expect(slices.map((slice) => slice.color)).toEqual(["c1", "c2", "c3", "c4"]);
    expect(slices[3]?.value).toBe(15);
    expect(slices[3]?.share).toBeCloseTo(0.15);
  });

  it("names the tail slice in the active UI language", async () => {
    await i18n.changeLanguage("de");
    const slices = allocationSlices(
      [datum("a", 40), datum("b", 30), datum("c", 15), datum("d", 10), datum("e", 5)],
      palette,
    );
    expect(slices[3]?.name).toBe("Sonstiges");
  });

  it("reports an unknown Other share when any grouped share is missing", () => {
    const slices = allocationSlices(
      [datum("a", 40), datum("b", 30), datum("c", 15), datum("d", 10), datum("e", 5, null)],
      palette,
    );
    expect(slices[3]?.share).toBeNull();
  });

  it("rejects an empty palette", () => {
    expect(() => allocationSlices([datum("a", 1)], [])).toThrow();
  });
});

describe("monthlyCashflow", () => {
  it("aggregates account-day points into sorted months", () => {
    const base: Omit<CashflowPoint, "as_of" | "inflow_eur" | "outflow_eur" | "net_eur"> = {
      account_currency: "DKK",
      account_id: "a",
      entity_id: "e",
      inflow_acct_ccy: "0",
      inflow_dkk: "0",
      net_acct_ccy: "0",
      net_dkk: "0",
      outflow_acct_ccy: "0",
      outflow_dkk: "0",
    };
    const points: CashflowPoint[] = [
      { ...base, as_of: "2026-02-10", inflow_eur: "50.0", outflow_eur: "20.0", net_eur: "30.0" },
      { ...base, as_of: "2026-01-05", inflow_eur: "100.0", outflow_eur: "40.0", net_eur: "60.0" },
      { ...base, as_of: "2026-01-20", inflow_eur: "10.0", outflow_eur: "5.0", net_eur: "5.0" },
    ];
    const months = monthlyCashflow(points, "EUR");
    expect(months.map((month) => month.month)).toEqual(["2026-01", "2026-02"]);
    expect(months[0]?.inflow).toBeCloseTo(110);
    expect(months[0]?.net).toBeCloseTo(65);

    const dkk = monthlyCashflow(
      points.map((point) => ({
        ...point,
        inflow_dkk: String(Number(point.inflow_eur) * 7.5),
        outflow_dkk: String(Number(point.outflow_eur) * 7.5),
        net_dkk: String(Number(point.net_eur) * 7.5),
      })),
      "DKK",
    );
    expect(dkk[0]?.inflow).toBeCloseTo(825);
    expect(dkk[1]?.net).toBeCloseTo(225);
  });

  it("keeps a month unknown when a non-zero flow lacks the selected conversion", () => {
    const base: CashflowPoint = {
      account_currency: "DKK",
      account_id: "a",
      as_of: "2026-01-05",
      entity_id: "e",
      inflow_acct_ccy: "750",
      inflow_dkk: "750",
      inflow_eur: "100",
      net_acct_ccy: "750",
      net_dkk: "750",
      net_eur: "100",
      outflow_acct_ccy: "0",
      outflow_dkk: "0",
      outflow_eur: "0",
    };
    const months = monthlyCashflow(
      [
        base,
        // Unconverted non-zero inflow; the zero outflow without EUR stays zero.
        { ...base, as_of: "2026-01-20", inflow_eur: null, net_eur: null, outflow_eur: null },
        { ...base, as_of: "2026-02-03" },
      ],
      "EUR",
    );
    expect(months).toEqual([
      { month: "2026-01", inflow: null, outflow: 0, net: null },
      { month: "2026-02", inflow: 100, outflow: 0, net: 100 },
    ]);
  });
});

describe("drawdownSeries / maxDrawdown", () => {
  it("measures the distance from the running peak", () => {
    const series: [string, number][] = [
      ["2026-01-01", 100],
      ["2026-01-02", 120],
      ["2026-01-03", 90],
      ["2026-01-04", 130],
    ];
    const drawdown = drawdownSeries(series);
    expect(drawdown[0]?.[1]).toBeCloseTo(0);
    expect(drawdown[1]?.[1]).toBeCloseTo(0);
    expect(drawdown[2]?.[1]).toBeCloseTo(-0.25);
    expect(drawdown[3]?.[1]).toBeCloseTo(0);
    expect(maxDrawdown(series)).toBeCloseTo(-0.25);
  });

  it("handles empty and non-positive-peak series", () => {
    expect(maxDrawdown([])).toBeNull();
    expect(drawdownSeries([["2026-01-01", -5]])[0]?.[1]).toBe(0);
  });

  it("keeps unknown values as gaps without moving the peak", () => {
    const series: [string, number | null][] = [
      ["2026-01-01", 100],
      ["2026-01-02", null],
      ["2026-01-03", 80],
    ];
    expect(drawdownSeries(series)).toEqual([
      ["2026-01-01", 0],
      ["2026-01-02", null],
      ["2026-01-03", -0.19999999999999996],
    ]);
    expect(maxDrawdown(series)).toBeCloseTo(-0.2);
    expect(maxDrawdown([["2026-01-01", null]])).toBeNull();
  });
});

describe("savingsRateSeries", () => {
  const months = [
    { month: "2026-01", inflow: 1000, outflow: 600, net: 400 },
    { month: "2026-02", inflow: 1000, outflow: 900, net: 100 },
    { month: "2026-03", inflow: 0, outflow: 500, net: -500 },
  ];

  it("computes a rolling (inflow − outflow) / inflow rate", () => {
    const rates = savingsRateSeries(months, 2);
    expect(rates[0]?.rate).toBeCloseTo(0.4);
    expect(rates[1]?.rate).toBeCloseTo((2000 - 1500) / 2000);
    expect(rates[2]?.rate).toBeCloseTo((1000 - 1400) / 1000);
  });

  it("returns null when the window has no inflow", () => {
    expect(savingsRateSeries([months[2] ?? months[0]!], 1)[0]?.rate).toBeNull();
  });

  it("returns null for windows that include a month with an unconverted flow", () => {
    const rates = savingsRateSeries(
      [months[0]!, { month: "2026-02", inflow: null, outflow: 900, net: null }, months[0]!],
      2,
    );
    expect(rates.map((entry) => entry.rate)).toEqual([0.4, null, null]);
  });
});

const drillAccounts: AccountSummary[] = [
  {
    account_id: "a1",
    currency: "EUR",
    entity_id: "e1",
    entity_name: "Person A",
    iban_masked: "****1",
    kind: "checking",
    reporting_kind: "checking",
    last_updated_at: "2026-01-03T08:00:00Z",
    balance_changed_on: "2026-01-02",
    name: "Giro",
    provider: "gls",
  },
  {
    account_id: "a2",
    currency: "DKK",
    entity_id: "e2",
    entity_name: "Person B",
    iban_masked: "****2",
    kind: "investment",
    reporting_kind: "investment",
    last_updated_at: "2026-01-03T09:00:00Z",
    balance_changed_on: "2026-01-02",
    name: "Depot",
    provider: "nordnet",
  },
];

function netWorthPoint(accountId: string, asOf: string, eur: string | null): NetWorthPoint {
  return {
    account_currency: "EUR",
    account_id: accountId,
    as_of: asOf,
    balance_acct_ccy: eur ?? "0",
    balance_dkk: null,
    balance_eur: eur,
    entity_id: "e1",
    estimated: false,
    statement_balance_acct_ccy: eur ?? "0",
    statement_balance_dkk: null,
    statement_balance_eur: eur,
  };
}

const drillPoints: NetWorthPoint[] = [
  netWorthPoint("a1", "2026-01-01", "100.0"),
  netWorthPoint("a2", "2026-01-01", "300.0"),
  netWorthPoint("a1", "2026-01-02", "110.0"),
  netWorthPoint("a2", "2026-01-02", "290.0"),
  netWorthPoint("a2", "2026-01-03", null),
];

describe("accountBalanceSnapshots", () => {
  it("uses the latest observation and the last balance on or before one month earlier", () => {
    const snapshots = accountBalanceSnapshots(
      accountOverviewSnapshots([
        netWorthPoint("a1", "2026-02-26", "95.0"),
        netWorthPoint("a1", "2026-02-27", "100.0"),
        { ...netWorthPoint("a1", "2026-02-28", null), balance_acct_ccy: "" },
        netWorthPoint("a1", "2026-03-01", "110.0"),
        netWorthPoint("a1", "2026-03-31", "150.0"),
        { ...netWorthPoint("a1", "2026-04-01", null), balance_acct_ccy: "" },
      ]),
      "account",
      "EUR",
    );

    expect(snapshots.get("a1")).toEqual({
      accountId: "a1",
      asOf: "2026-03-31",
      balance: 150,
      comparisonAsOf: "2026-02-27",
      change: 50,
    });
  });

  it("clamps month-end dates and returns null when no baseline exists", () => {
    const clamped = accountBalanceSnapshots(
      accountOverviewSnapshots([
        netWorthPoint("a1", "2026-02-28", "90.0"),
        netWorthPoint("a1", "2026-03-31", "100.0"),
      ]),
      "account",
      "EUR",
    );
    expect(clamped.get("a1")?.change).toBe(10);
    expect(clamped.get("a1")?.comparisonAsOf).toBe("2026-02-28");

    const unavailable = accountBalanceSnapshots(
      accountOverviewSnapshots([
        netWorthPoint("a2", "2026-03-15", "200.0"),
        netWorthPoint("a2", "2026-03-31", "220.0"),
      ]),
      "account",
      "EUR",
    );
    expect(unavailable.get("a2")?.change).toBeNull();
    expect(unavailable.get("a2")?.comparisonAsOf).toBeNull();
  });

  it("does not substitute old EUR values or native balances when FX is missing", () => {
    const history = [
      netWorthPoint("a1", "2026-02-27", "100"),
      { ...netWorthPoint("a1", "2026-02-28", null), balance_acct_ccy: "750" },
      netWorthPoint("a1", "2026-03-31", "110"),
      netWorthPoint("a2", "2026-03-30", "120"),
      { ...netWorthPoint("a2", "2026-03-31", null), balance_acct_ccy: "900" },
    ].map((point) => ({ ...point, account_currency: "DKK" }));
    const converted = accountBalanceSnapshots(accountOverviewSnapshots(history), "display", "EUR");
    expect(converted.get("a1")).toMatchObject({ balance: 110, change: null });
    expect(converted.has("a2")).toBe(false);
    expect(
      accountBalanceSnapshots(accountOverviewSnapshots(history), "account", "EUR").get("a2")
        ?.balance,
    ).toBe(900);
  });

  it("reads the DKK legs in display mode when DKK is selected", () => {
    const snapshots = accountOverviewSnapshots([
      { ...netWorthPoint("a1", "2026-02-27", "100"), balance_dkk: "746" },
      { ...netWorthPoint("a1", "2026-03-31", "110"), balance_dkk: "820" },
      { ...netWorthPoint("a2", "2026-03-31", "50"), balance_dkk: null },
    ]);
    const dkk = accountBalanceSnapshots(snapshots, "display", "DKK");
    expect(dkk.get("a1")).toMatchObject({ balance: 820, change: 74 });
    expect(dkk.has("a2")).toBe(false);
  });
});

describe("accountGroupTotal", () => {
  const history = [
    { ...netWorthPoint("a1", "2026-02-27", "100"), balance_dkk: "746" },
    { ...netWorthPoint("a1", "2026-03-31", "110"), balance_dkk: "820" },
    { ...netWorthPoint("a2", "2026-02-27", "20"), balance_dkk: "149" },
    { ...netWorthPoint("a2", "2026-03-31", "25"), balance_dkk: "186" },
  ];

  it("sums balances and one-month changes in the requested currency", () => {
    const snapshots = accountOverviewSnapshots(history);
    expect(accountGroupTotal(["a1", "a2"], snapshots, "EUR")).toEqual({
      balance: 135,
      change: 15,
    });
    expect(accountGroupTotal(["a1", "a2"], snapshots, "DKK")).toEqual({
      balance: 1006,
      change: 111,
    });
  });

  it("stays unknown rather than partial when any member lacks data", () => {
    const unconverted = accountOverviewSnapshots([
      ...history,
      { ...netWorthPoint("a3", "2026-02-27", "5"), balance_dkk: "37" },
      { ...netWorthPoint("a3", "2026-03-31", null), balance_acct_ccy: "40", balance_dkk: "40" },
    ]);
    expect(accountGroupTotal(["a1", "a3"], unconverted, "EUR")).toEqual({
      balance: null,
      change: null,
    });

    const newAccount = accountOverviewSnapshots([
      ...history,
      netWorthPoint("a4", "2026-03-31", "7"),
    ]);
    expect(accountGroupTotal(["a1", "a4"], newAccount, "EUR")).toEqual({
      balance: 117,
      change: null,
    });

    expect(accountGroupTotal(["a1", "missing"], newAccount, "EUR")).toEqual({
      balance: null,
      change: null,
    });
  });

  it("counts an unconverted native zero as zero", () => {
    const snapshots = accountOverviewSnapshots([
      ...history,
      netWorthPoint("a5", "2026-02-27", "0"),
      { ...netWorthPoint("a5", "2026-03-31", null), balance_acct_ccy: "0" },
    ]);
    expect(accountGroupTotal(["a1", "a5"], snapshots, "EUR")).toEqual({
      balance: 110,
      change: 10,
    });
  });
});

describe("perAccountSeries / perKindSeries", () => {
  it("builds one labelled DKK series per account from the DKK leg", () => {
    const series = perAccountSeries(
      [
        { ...netWorthPoint("a1", "2026-01-01", "100.0"), balance_dkk: "746.0" },
        netWorthPoint("a2", "2026-01-01", "300.0"),
      ],
      drillAccounts,
      "DKK",
    );
    expect(series).toEqual([
      { label: "Depot", series: [["2026-01-01", null]] },
      { label: "Giro", series: [["2026-01-01", 746]] },
    ]);
  });

  it("builds one labelled EUR series per account, sorted by label", () => {
    const series = perAccountSeries(drillPoints, drillAccounts, "EUR");
    expect(series.map((entry) => entry.label)).toEqual(["Depot", "Giro"]);
    expect(series[1]?.series).toEqual([
      ["2026-01-01", 100],
      ["2026-01-02", 110],
    ]);
  });

  it("sums balances per kind and counts a zero balance without conversion as zero", () => {
    const series = perKindSeries(drillPoints, drillAccounts, "EUR");
    expect(series.map((entry) => entry.label)).toEqual(["checking", "investment"]);
    expect(series[1]?.series).toEqual([
      ["2026-01-01", 300],
      ["2026-01-02", 290],
      ["2026-01-03", 0],
    ]);
  });

  it("keeps unconverted non-zero balances as dated gaps instead of dropping them", () => {
    const accounts: AccountSummary[] = [
      ...drillAccounts,
      { ...drillAccounts[0]!, account_id: "a3", name: "Second giro" },
    ];
    const points = [
      netWorthPoint("a1", "2026-01-01", "100.0"),
      netWorthPoint("a3", "2026-01-01", "50.0"),
      netWorthPoint("a1", "2026-01-02", "110.0"),
      { ...netWorthPoint("a3", "2026-01-02", null), balance_acct_ccy: "375.0" },
      netWorthPoint("a1", "2026-01-03", "120.0"),
      netWorthPoint("a3", "2026-01-03", "60.0"),
    ];
    expect(perAccountSeries(points, accounts, "EUR")[1]).toEqual({
      label: "Second giro",
      series: [
        ["2026-01-01", 50],
        ["2026-01-02", null],
        ["2026-01-03", 60],
      ],
    });
    expect(perKindSeries(points, accounts, "EUR")).toEqual([
      {
        label: "checking",
        series: [
          ["2026-01-01", 150],
          ["2026-01-02", null],
          ["2026-01-03", 180],
        ],
      },
    ]);
  });

  it("falls back to the account id / unknown kind when unmapped", () => {
    const series = perAccountSeries([netWorthPoint("ghost", "2026-01-01", "5.0")], [], "EUR");
    expect(series[0]?.label).toBe("ghost");
    const kinds = perKindSeries([netWorthPoint("ghost", "2026-01-01", "5.0")], [], "EUR");
    expect(kinds[0]?.label).toBe("unknown");
  });

  it("groups source savings kinds under one reporting kind without changing other kinds", () => {
    const accounts: AccountSummary[] = [
      ...drillAccounts,
      {
        ...drillAccounts[0]!,
        account_id: "nordnet-savings",
        kind: "opsparingskonto",
        reporting_kind: "savings",
      },
      {
        ...drillAccounts[0]!,
        account_id: "bank-savings",
        kind: "savings",
        reporting_kind: "savings",
      },
    ];
    const points = [
      netWorthPoint("a1", "2026-01-01", "100.0"),
      netWorthPoint("a2", "2026-01-01", "300.0"),
      netWorthPoint("nordnet-savings", "2026-01-01", "50.0"),
      netWorthPoint("bank-savings", "2026-01-01", "25.0"),
      netWorthPoint("a1", "2026-01-02", "110.0"),
      netWorthPoint("a2", "2026-01-02", "290.0"),
      netWorthPoint("nordnet-savings", "2026-01-02", "75.0"),
      netWorthPoint("bank-savings", "2026-01-02", "50.0"),
    ];

    const series = perKindSeries(points, accounts, "EUR");
    expect(series.map((entry) => entry.label)).toEqual(["checking", "investment", "savings"]);
    expect(series[2]?.series).toEqual([
      ["2026-01-01", 75],
      ["2026-01-02", 125],
    ]);
    expect(accounts.find((account) => account.account_id === "nordnet-savings")?.kind).toBe(
      "opsparingskonto",
    );
  });
});

describe("kindWeightHistory / allocationDrift", () => {
  it("computes per-date kind weights that sum to one", () => {
    const history = kindWeightHistory(drillPoints, drillAccounts, "EUR");
    expect(history.dates).toEqual(["2026-01-01", "2026-01-02", "2026-01-03"]);
    expect(history.kinds).toEqual(["checking", "investment"]);
    expect(history.weights[0]?.[0]).toBeCloseTo(0.25);
    expect(history.weights[1]?.[0]).toBeCloseTo(0.75);
    expect(history.weights[0]?.[1]).toBeCloseTo(110 / 400);
  });

  it("compares the latest weights against targets", () => {
    const history = kindWeightHistory(drillPoints.slice(0, 4), drillAccounts, "EUR");
    const drift = allocationDrift(history, { checking: 0.5, pension: 0.2 });
    const checking = drift.find((entry) => entry.kind === "checking");
    expect(checking?.current).toBeCloseTo(110 / 400);
    expect(checking?.drift).toBeCloseTo(110 / 400 - 0.5);
    const pension = drift.find((entry) => entry.kind === "pension");
    expect(pension?.current).toBe(0);
    expect(pension?.target).toBeCloseTo(0.2);
  });

  it("weights and drifts the combined savings reporting kind", () => {
    const accounts: AccountSummary[] = [
      ...drillAccounts,
      {
        ...drillAccounts[0]!,
        account_id: "nordnet-savings",
        kind: "opsparingskonto",
        reporting_kind: "savings",
      },
      {
        ...drillAccounts[0]!,
        account_id: "bank-savings",
        kind: "savings",
        reporting_kind: "savings",
      },
    ];
    const points = [
      netWorthPoint("a1", "2026-01-02", "110.0"),
      netWorthPoint("a2", "2026-01-02", "290.0"),
      netWorthPoint("nordnet-savings", "2026-01-02", "75.0"),
      netWorthPoint("bank-savings", "2026-01-02", "50.0"),
    ];

    const history = kindWeightHistory(points, accounts, "EUR");
    expect(history.kinds).toEqual(["checking", "investment", "savings"]);
    expect(history.weights.map((row) => row[0])).toEqual([110 / 525, 290 / 525, 125 / 525]);
    expect(history.weights.reduce((sum, row) => sum + (row[0] ?? 0), 0)).toBeCloseTo(1);

    const savingsDrift = allocationDrift(history, { savings: 0.2 }).find(
      (entry) => entry.kind === "savings",
    );
    expect(savingsDrift?.current).toBeCloseTo(125 / 525);
    expect(savingsDrift?.drift).toBeCloseTo(125 / 525 - 0.2);
  });

  it("leaves a day's weights and the latest drift unknown when a balance lacks conversion", () => {
    const points = [
      ...drillPoints.slice(0, 2),
      netWorthPoint("a1", "2026-01-02", "110.0"),
      { ...netWorthPoint("a2", "2026-01-02", null), balance_acct_ccy: "2200.0" },
    ];
    const history = kindWeightHistory(points, drillAccounts, "EUR");
    expect(history.weights.map((row) => row[0])).toEqual([0.25, 0.75]);
    expect(history.weights.map((row) => row[1])).toEqual([null, null]);

    const drift = allocationDrift(history, { checking: 0.5, pension: 0.2 });
    expect(drift.map((entry) => [entry.kind, entry.current, entry.drift])).toEqual([
      ["checking", null, null],
      ["investment", null, null],
      ["pension", null, null],
    ]);
    expect(drift.find((entry) => entry.kind === "pension")?.target).toBeCloseTo(0.2);
  });

  it("returns no drift entries for an empty history", () => {
    expect(allocationDrift({ dates: [], kinds: [], weights: [] }, { checking: 1 })).toEqual([]);
  });
});

describe("monthOverMonthChange", () => {
  it("compares the latest value with the previous month end", () => {
    const change = monthOverMonthChange([
      ["2026-01-30", 100],
      ["2026-01-31", 110],
      ["2026-02-15", 121],
    ]);
    expect(change).toBeCloseTo(0.1);
  });

  it("returns null without a previous-month reference", () => {
    expect(monthOverMonthChange([])).toBeNull();
    expect(monthOverMonthChange([["2026-02-01", 100]])).toBeNull();
  });

  it("does not fall back to an earlier day when the month-end or latest value is unknown", () => {
    expect(
      monthOverMonthChange([
        ["2026-05-30", 100],
        ["2026-05-31", null],
        ["2026-06-01", 120],
      ]),
    ).toBeNull();
    expect(
      monthOverMonthChange([
        ["2026-05-31", 100],
        ["2026-06-01", 120],
        ["2026-06-02", null],
      ]),
    ).toBeNull();
  });
});

describe("liquidShare", () => {
  it("includes the combined savings category in liquid share", () => {
    const share = liquidShare(
      [
        {
          label: "checking",
          balance_eur: "100.0",
          balance_dkk: null,
          weight_eur: null,
          weight_dkk: null,
        },
        {
          label: "savings",
          balance_eur: "325.0",
          balance_dkk: null,
          weight_eur: null,
          weight_dkk: null,
        },
        {
          label: "pension",
          balance_eur: "300.0",
          balance_dkk: null,
          weight_eur: null,
          weight_dkk: null,
        },
      ],
      liquidKinds,
      "EUR",
    );
    expect(liquidKinds.has("savings")).toBe(true);
    expect(share).toBeCloseTo(425 / 725);
  });

  it("returns null when the total is not positive", () => {
    expect(liquidShare([], new Set(["checking"]), "EUR")).toBeNull();
  });

  it("returns null when a slice has no value in the selected currency", () => {
    const slices = [
      { label: "checking", balance_eur: "100.0", balance_dkk: "746.0" },
      { label: "pension", balance_eur: "300.0", balance_dkk: null },
    ].map((slice) => ({ ...slice, weight_eur: null, weight_dkk: null }));
    expect(liquidShare(slices, liquidKinds, "DKK")).toBeNull();
    expect(liquidShare(slices, liquidKinds, "EUR")).toBeCloseTo(0.25);
  });
});
