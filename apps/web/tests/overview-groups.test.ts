import { describe, expect, it } from "vitest";

import { i18n } from "../src/i18n";

import {
  kindGroupAllocationSlices,
  overviewKindGroup,
  overviewKindGroupColor,
  sortAccountsByKindGroup,
} from "../src/overviewGroups";
import { paletteTokens } from "../src/theme/tokens";

const palette = paletteTokens.light.chart;

describe("overviewKindGroup", () => {
  it("folds source kinds into the Overview groups and leaves unknown kinds as Other", () => {
    expect(
      ["checking", "savings", "aktiedepot", "aktiesparekonto", "ratepension", "livrente"].map(
        overviewKindGroup,
      ),
    ).toEqual([
      "cash",
      "cash",
      "investment-funds",
      "investment-funds",
      "private-pension",
      "private-pension",
    ]);
    expect(overviewKindGroup("real_estate")).toBe("real-estate");
    expect(overviewKindGroup("credit_card")).toBe("other");
  });
});

describe("sortAccountsByKindGroup", () => {
  it("orders by group and keeps the incoming order within a group", () => {
    const accounts = [
      { id: "pension", reporting_kind: "livrente" },
      { id: "house", reporting_kind: "real_estate" },
      { id: "giro-b", reporting_kind: "checking" },
      { id: "unknown", reporting_kind: "credit_card" },
      { id: "ask", reporting_kind: "aktiesparekonto" },
      { id: "giro-a", reporting_kind: "savings" },
      { id: "rate", reporting_kind: "ratepension" },
    ];
    expect(sortAccountsByKindGroup(accounts).map((account) => account.id)).toEqual([
      "giro-b",
      "giro-a",
      "ask",
      "pension",
      "rate",
      "house",
      "unknown",
    ]);
  });
});

describe("kindGroupAllocationSlices", () => {
  it("sums kinds per group and keeps each group's colour regardless of rank", () => {
    const slices = kindGroupAllocationSlices(
      [
        { name: "real_estate", value: 500, share: 0.5 },
        { name: "livrente", value: 200, share: 0.2 },
        { name: "ratepension", value: 150, share: 0.15 },
        { name: "checking", value: 100, share: 0.1 },
        { name: "savings", value: 50, share: 0.05 },
      ],
      palette,
    );

    expect(slices).toEqual([
      {
        name: "Real estate",
        value: 500,
        share: 0.5,
        color: overviewKindGroupColor("real-estate", palette),
      },
      {
        name: "Private pension",
        value: 350,
        share: expect.closeTo(0.35) as number,
        color: overviewKindGroupColor("private-pension", palette),
      },
      {
        name: "Cash",
        value: 150,
        share: expect.closeTo(0.15) as number,
        color: overviewKindGroupColor("cash", palette),
      },
    ]);
    expect(new Set(slices.map((slice) => slice.color)).size).toBe(3);
  });

  it("names the groups in the active UI language", async () => {
    await i18n.changeLanguage("de");
    const slices = kindGroupAllocationSlices(
      [
        { name: "ratepension", value: 30, share: 0.3 },
        { name: "aktiedepot", value: 20, share: 0.2 },
        { name: "checking", value: 10, share: 0.1 },
      ],
      palette,
    );
    expect(slices.map((slice) => slice.name)).toEqual([
      "Private Altersvorsorge",
      "Geldanlagen",
      "Guthaben",
    ]);
  });

  it("reports an unknown group share when any member share is unknown", () => {
    const slices = kindGroupAllocationSlices(
      [
        { name: "aktiedepot", value: 10, share: 0.1 },
        { name: "aktiesparekonto", value: 5, share: null },
      ],
      palette,
    );
    expect(slices).toEqual([
      expect.objectContaining({ name: "Investment funds", value: 15, share: null }),
    ]);
  });
});
