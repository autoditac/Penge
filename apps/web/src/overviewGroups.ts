/** Overview-only grouping of account kinds into household-level categories.
 *
 * The Overview's tracked-accounts list and its "Asset kind" allocation donut
 * read in these coarser groups, and both use one fixed chart-palette colour
 * per group so a row tint and its donut slice match. Source `kind` and
 * `reporting_kind` are unchanged; Performance, planning targets and tax keep
 * using them directly.
 */

import type { ColorTokens } from "./theme/tokens";
import type { AllocationDatum, ColoredAllocationDatum } from "./transforms";

export type OverviewKindGroup =
  "cash" | "investment-funds" | "private-pension" | "real-estate" | "other";

type ChartPalette = ColorTokens["chart"];
type PaletteIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

type GroupDefinition = {
  readonly label: string;
  readonly paletteIndex: PaletteIndex;
  readonly kinds: readonly string[];
};

// Ordered by liquidity; the list sorts in this order. Red (index 4) is left
// out because the page uses it for losses; the neutral last colour is Other.
const groupDefinitions: Readonly<Record<OverviewKindGroup, GroupDefinition>> = {
  cash: { label: "Cash", paletteIndex: 1, kinds: ["checking", "savings"] },
  "investment-funds": {
    label: "Investment funds",
    paletteIndex: 0,
    kinds: ["aktiedepot", "aktiesparekonto", "investment"],
  },
  "private-pension": {
    label: "Private pension",
    paletteIndex: 3,
    kinds: ["ratepension", "livrente", "aldersopsparing", "pension"],
  },
  "real-estate": { label: "Real estate", paletteIndex: 2, kinds: ["real_estate"] },
  other: { label: "Other", paletteIndex: 7, kinds: [] },
};

export const overviewKindGroupOrder: readonly OverviewKindGroup[] = [
  "cash",
  "investment-funds",
  "private-pension",
  "real-estate",
  "other",
];

const groupByKind: ReadonlyMap<string, OverviewKindGroup> = new Map(
  overviewKindGroupOrder.flatMap((group) =>
    groupDefinitions[group].kinds.map((kind) => [kind, group] as const),
  ),
);

/** The Overview group for a `reporting_kind`; unmapped kinds fall into Other. */
export function overviewKindGroup(reportingKind: string): OverviewKindGroup {
  return groupByKind.get(reportingKind) ?? "other";
}

export function overviewKindGroupLabel(group: OverviewKindGroup): string {
  return groupDefinitions[group].label;
}

export function overviewKindGroupColor(group: OverviewKindGroup, palette: ChartPalette): string {
  return palette[groupDefinitions[group].paletteIndex];
}

/** Accounts ordered by Overview group; the incoming order is kept within a group. */
export function sortAccountsByKindGroup<T extends { readonly reporting_kind: string }>(
  accounts: readonly T[],
): T[] {
  const rank = (account: T): number =>
    overviewKindGroupOrder.indexOf(overviewKindGroup(account.reporting_kind));
  return [...accounts].sort((a, b) => rank(a) - rank(b));
}

/** Donut slices for allocation-by-kind data, summed per Overview group.
 *
 * Each group keeps its fixed colour whatever its rank. A group's share is
 * unknown when any member's share is unknown. Slices are sorted descending.
 */
export function kindGroupAllocationSlices(
  data: readonly AllocationDatum[],
  palette: ChartPalette,
): ColoredAllocationDatum[] {
  const totals = new Map<OverviewKindGroup, { value: number; share: number | null }>();
  for (const datum of data) {
    const group = overviewKindGroup(datum.name);
    const current = totals.get(group) ?? { value: 0, share: 0 };
    totals.set(group, {
      value: current.value + datum.value,
      share: current.share === null || datum.share === null ? null : current.share + datum.share,
    });
  }
  return [...totals]
    .map(([group, total]) => ({
      name: overviewKindGroupLabel(group),
      value: total.value,
      share: total.share,
      color: overviewKindGroupColor(group, palette),
    }))
    .sort((a, b) => b.value - a.value);
}
