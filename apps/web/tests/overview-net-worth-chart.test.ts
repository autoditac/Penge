import { describe, expect, it } from "vitest";

import type { NetWorthTotalPoint } from "../src/api/schemas";
import { buildNetWorthOption } from "../src/pages/Overview";
import { paletteTokens } from "../src/theme/tokens";

describe("buildNetWorthOption", () => {
  it("plots only EUR and leaves missing conversions as gaps", () => {
    const points: NetWorthTotalPoint[] = [
      { as_of: "2025-01-01", balance_dkk: "1000000", balance_eur: "134000" },
      { as_of: "2025-01-02", balance_dkk: "1050000", balance_eur: null },
      { as_of: "2025-01-03", balance_dkk: "1100000", balance_eur: "147400" },
    ];
    const option = buildNetWorthOption(points, paletteTokens.dark);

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
    ]);
  });

  it("marks isolated observations without connecting across missing dates", () => {
    const option = buildNetWorthOption(
      [
        { as_of: "2025-01-01", balance_dkk: "100", balance_eur: null },
        { as_of: "2025-01-02", balance_dkk: "110", balance_eur: "14" },
        { as_of: "2025-01-03", balance_dkk: "120", balance_eur: null },
      ],
      paletteTokens.dark,
    );

    expect(option.series).toMatchObject([
      {
        connectNulls: false,
        showSymbol: false,
        markPoint: { data: [{ coord: ["2025-01-02", 14] }] },
      },
    ]);
  });
});
