import { describe, expect, it } from "vitest";

import type { NetWorthTotalPoint } from "../src/api/schemas";
import { buildNetWorthOption } from "../src/pages/Overview";
import { paletteTokens } from "../src/theme/tokens";

const points: NetWorthTotalPoint[] = [
  { as_of: "2025-01-01", balance_dkk: "1000000", balance_eur: "134000" },
  { as_of: "2025-02-01", balance_dkk: "1100000", balance_eur: "147400" },
];

describe("buildNetWorthOption", () => {
  it("uses separate currency axes while linking both timelines", () => {
    const option = buildNetWorthOption(points, paletteTokens.dark);

    expect(option.axisPointer).toEqual({ link: [{ xAxisIndex: [0, 1] }] });
    expect(option.yAxis).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "DKK", gridIndex: 0, scale: true }),
        expect.objectContaining({ name: "EUR", gridIndex: 1, scale: true }),
      ]),
    );
    expect(option.series).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Net worth (DKK)", xAxisIndex: 0, yAxisIndex: 0 }),
        expect.objectContaining({ name: "Net worth (EUR)", xAxisIndex: 1, yAxisIndex: 1 }),
      ]),
    );
  });

  it("uses the full point window for both currencies when one starts later", () => {
    const option = buildNetWorthOption(
      [
        { as_of: "2025-01-01", balance_dkk: "1000000", balance_eur: null },
        { as_of: "2025-02-01", balance_dkk: "1100000", balance_eur: "147400" },
      ],
      paletteTokens.dark,
    );

    expect(option.xAxis).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ min: "2025-01-01", max: "2025-02-01" }),
        expect.objectContaining({ min: "2025-01-01", max: "2025-02-01" }),
      ]),
    );
  });
});
