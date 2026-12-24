import { describe, expect, it } from "vitest";

import type { NetWorthTotalPoint } from "../src/api/schemas";
import { i18n } from "../src/i18n";
import { buildNetWorthOption } from "../src/pages/Overview";
import { paletteTokens } from "../src/theme/tokens";

function totalPoint(
  as_of: string,
  balance_dkk: string | null,
  balance_eur: string | null,
  overrides: Partial<NetWorthTotalPoint> = {},
): NetWorthTotalPoint {
  return {
    as_of,
    balance_dkk,
    balance_eur,
    estimated: false,
    statement_balance_dkk: balance_dkk,
    statement_balance_eur: balance_eur,
    ...overrides,
  };
}

describe("buildNetWorthOption", () => {
  it("plots only EUR and leaves missing conversions as gaps", () => {
    const points: NetWorthTotalPoint[] = [
      totalPoint("2025-01-01", "1000000", "134000"),
      totalPoint("2025-01-02", "1050000", null),
      totalPoint("2025-01-03", "1100000", "147400"),
    ];
    const option = buildNetWorthOption(points, paletteTokens.dark, "EUR");

    expect(option.xAxis).toMatchObject({ type: "time" });
    expect(option.yAxis).toMatchObject({ type: "value", scale: true });
    expect(option.series).toMatchObject([
      {
        name: "Net worth (EUR)",
        connectNulls: false,
        data: [
          ["2025-01-01", 134000],
          ["2025-01-02", null],
          ["2025-01-03", 147400],
        ],
        markPoint: {
          symbol: "circle",
          data: [{ coord: ["2025-01-01", 134000] }, { coord: ["2025-01-03", 147400] }],
        },
      },
      { name: "Latest", silent: true, data: [["2025-01-03", 147400]] },
    ]);
    // A single complete point after the gap gives no change baseline.
    expect((option.series as { markLine?: unknown }[])[0]?.markLine).toBeUndefined();
  });

  it("plots the DKK leg when DKK is the display currency", () => {
    const option = buildNetWorthOption(
      [totalPoint("2025-01-01", "1000000", "134000"), totalPoint("2025-01-02", null, "140000")],
      paletteTokens.dark,
      "DKK",
    );

    expect(option.series).toMatchObject([
      {
        name: "Net worth (DKK)",
        data: [
          ["2025-01-01", 1000000],
          ["2025-01-02", null],
        ],
      },
    ]);
  });

  it("marks isolated observations without connecting across missing dates", () => {
    const option = buildNetWorthOption(
      [
        totalPoint("2025-01-01", "100", null),
        totalPoint("2025-01-02", "110", "14"),
        totalPoint("2025-01-03", "120", null),
      ],
      paletteTokens.dark,
      "EUR",
    );

    expect(option.series).toMatchObject([
      {
        connectNulls: false,
        showSymbol: false,
        markPoint: { data: [{ coord: ["2025-01-02", 14] }] },
      },
    ]);
    // No endpoint dot when the latest day has no converted total.
    expect(option.series).toHaveLength(1);
  });

  it("draws the change baseline and reads long windows by month", () => {
    const option = buildNetWorthOption(
      [
        totalPoint("2025-01-01", "100", "10"),
        totalPoint("2025-02-15", "120", "12"),
        totalPoint("2025-03-31", "130", "13"),
      ],
      paletteTokens.dark,
      "EUR",
    );

    expect(option.series).toMatchObject([
      { markLine: { silent: true, data: [{ yAxis: 10 }] } },
      { name: "Latest", data: [["2025-03-31", 13]] },
    ]);
    expect(option.xAxis).toMatchObject({ minInterval: 28 * 86_400_000 });
  });

  it("marks estimated points in the tooltip with their reported statement value", async () => {
    const points = [
      totalPoint("2025-01-01", "750", "100"),
      totalPoint("2025-01-15", "825", "110", {
        estimated: true,
        statement_balance_dkk: "750",
        statement_balance_eur: "100",
      }),
      totalPoint("2025-02-01", "900", "120"),
    ];

    await i18n.changeLanguage("en");
    const enOption = buildNetWorthOption(points, paletteTokens.light, "EUR");
    const enFormatter = (enOption.tooltip as { formatter: (params: unknown) => string }).formatter;
    const estHtml = enFormatter([{ seriesIndex: 0, value: ["2025-01-15", 110] }]);
    expect(estHtml).toContain("estimated");
    expect(estHtml).toContain("Reported:");
    expect(estHtml).toContain("100");

    const exactHtml = enFormatter([{ seriesIndex: 0, value: ["2025-02-01", 120] }]);
    expect(exactHtml).not.toContain("estimated");
    expect(exactHtml).not.toContain("Reported:");

    await i18n.changeLanguage("de");
    const deOption = buildNetWorthOption(points, paletteTokens.light, "EUR");
    const deFormatter = (deOption.tooltip as { formatter: (params: unknown) => string }).formatter;
    const deEstHtml = deFormatter([{ seriesIndex: 0, value: ["2025-01-15", 110] }]);
    expect(deEstHtml).toContain("geschätzt");
    expect(deEstHtml).toContain("Berichtsstand:");
    await i18n.changeLanguage("en");
  });
});
