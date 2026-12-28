/** @vitest-environment jsdom */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { HouseholdExpenseDriversResponse } from "../src/api/schemas";
import { ExpenseDriversPanel } from "../src/components/household/ExpenseDriversPanel";
import type { ReportCurrencyPair } from "../src/household/reporting";
import { i18n } from "../src/i18n";
import { renderWithTheme } from "./test-utils";

vi.mock("../src/components/EChart", () => ({
  EChart: ({ ariaLabel }: { readonly ariaLabel: string }) => (
    <div role="img" aria-label={ariaLabel} />
  ),
}));

afterEach(async () => {
  await i18n.changeLanguage("en");
});

const rate = (eur: string, dkk: string) => ({
  eur: { amount: eur, complete: true },
  dkk: { amount: dkk, complete: true },
});

const pair = (eur: string, dkk: string) => ({
  eur: { amount: eur, known_subtotal: eur, complete: true, missing_count: 0 },
  dkk: { amount: dkk, known_subtotal: dkk, complete: true, missing_count: 0 },
});

const viewPair = (eur: string, dkk: string): ReportCurrencyPair => ({
  eur: { amount: eur, knownSubtotal: eur, complete: true },
  dkk: { amount: dkk, knownSubtotal: dkk, complete: true },
});

const sampleDrivers: HouseholdExpenseDriversResponse = {
  filters: {
    since: "2026-09-01",
    until: "2026-11-30",
    granularity: "month",
    account_ids: ["acc-1"],
    entity_ids: [],
    category_id: null,
  },
  months_in_window: "3",
  baseline_since: "2025-09-01",
  baseline_until: "2026-08-31",
  baseline_month_count: 12,
  requested_baseline_months: 12,
  excluded_category_ids: [],
  summary: {
    current_monthly: rate("1170.00", "8775.00"),
    current_ex_one_offs_monthly: rate("670.00", "5025.00"),
    one_off_impact_monthly: rate("500.00", "3750.00"),
    baseline_median: rate("550.00", "4125.00"),
    baseline_p25: rate("520.00", "3900.00"),
    baseline_p75: rate("580.00", "4350.00"),
    delta_monthly: rate("620.00", "4650.00"),
    delta_pct: { eur: "112.7", dkk: "112.7" },
  },
  categories: [
    {
      category_id: "transport",
      parent_id: null,
      name: "Transport",
      sort_order: 1,
      archived: false,
      transaction_count: 7,
      current_monthly: rate("650.00", "4875.00"),
      baseline_median: rate("150.00", "1125.00"),
      baseline_p25: rate("140.00", "1050.00"),
      baseline_p75: rate("160.00", "1200.00"),
      delta_monthly: rate("500.00", "3750.00"),
      delta_pct: { eur: "333.3", dkk: "333.3" },
      status: "one_off",
      is_one_off: true,
      top_transaction: {
        transaction_id: "tx-repair",
        value_date: "2026-11-12",
        description: "Brake overhaul",
        counterparty: "AUTOHAUS",
        amount: pair("1500.00", "11250.00"),
        share_of_gross_pct: { eur: "76.9", dkk: "76.9" },
      },
      sparkline: [
        { month: "2026-09-01", net_expenses: pair("150.00", "1125.00") },
        { month: "2026-10-01", net_expenses: pair("150.00", "1125.00") },
        { month: "2026-11-01", net_expenses: pair("1650.00", "12375.00") },
      ],
      children: [
        {
          category_id: "car",
          parent_id: "transport",
          name: "Car",
          sort_order: 1,
          archived: false,
          transaction_count: 4,
          current_monthly: rate("600.00", "4500.00"),
          baseline_median: rate("100.00", "750.00"),
          baseline_p25: rate("95.00", "712.50"),
          baseline_p75: rate("105.00", "787.50"),
          delta_monthly: rate("500.00", "3750.00"),
          delta_pct: { eur: "500.0", dkk: "500.0" },
          status: "one_off",
          is_one_off: true,
          top_transaction: {
            transaction_id: "tx-repair",
            value_date: "2026-11-12",
            description: "Brake overhaul",
            counterparty: "AUTOHAUS",
            amount: pair("1500.00", "11250.00"),
            share_of_gross_pct: { eur: "83.3", dkk: "83.3" },
          },
          sparkline: [{ month: "2026-11-01", net_expenses: pair("1600.00", "12000.00") }],
          children: [],
        },
        {
          category_id: "train",
          parent_id: "transport",
          name: "Train",
          sort_order: 2,
          archived: false,
          transaction_count: 3,
          current_monthly: rate("50.00", "375.00"),
          baseline_median: rate("50.00", "375.00"),
          baseline_p25: rate("45.00", "337.50"),
          baseline_p75: rate("55.00", "412.50"),
          delta_monthly: rate("0.00", "0.00"),
          delta_pct: { eur: "0.0", dkk: "0.0" },
          status: "normal",
          is_one_off: false,
          top_transaction: null,
          sparkline: [{ month: "2026-11-01", net_expenses: pair("50.00", "375.00") }],
          children: [],
        },
      ],
    },
    {
      category_id: "groceries",
      parent_id: null,
      name: "Groceries",
      sort_order: 2,
      archived: false,
      transaction_count: 12,
      current_monthly: rate("520.00", "3900.00"),
      baseline_median: rate("400.00", "3000.00"),
      baseline_p25: rate("380.00", "2850.00"),
      baseline_p75: rate("420.00", "3150.00"),
      delta_monthly: rate("120.00", "900.00"),
      delta_pct: { eur: "30.0", dkk: "30.0" },
      status: "above_normal",
      is_one_off: false,
      top_transaction: null,
      sparkline: [
        { month: "2026-09-01", net_expenses: pair("510.00", "3825.00") },
        { month: "2026-10-01", net_expenses: pair("520.00", "3900.00") },
        { month: "2026-11-01", net_expenses: pair("530.00", "3975.00") },
      ],
      children: [],
    },
    {
      category_id: "empty-cat",
      parent_id: null,
      name: "Unused Category",
      sort_order: 3,
      archived: false,
      transaction_count: 0,
      current_monthly: rate("0.00", "0.00"),
      baseline_median: rate("0.00", "0.00"),
      baseline_p25: rate("0.00", "0.00"),
      baseline_p75: rate("0.00", "0.00"),
      delta_monthly: rate("0.00", "0.00"),
      delta_pct: { eur: null, dkk: null },
      status: "normal",
      is_one_off: false,
      top_transaction: null,
      sparkline: [],
      children: [],
    },
  ],
  coverage: {
    history_start: "2025-09-01",
    history_completeness: "unknown",
    bank_transaction_count: 19,
    included_transaction_count: 19,
    unclassified_transaction_count: 0,
    unclassified_expense_count: 0,
    unclassified_expense_amount: pair("0.00", "0.00"),
    transfer_excluded_count: 0,
    excluded_transaction_count: 0,
    classification_review_count: 0,
    source_snapshot_drift_count: 0,
    allocation_mismatch_count: 0,
    missing_fx_allocation_count: 0,
    payment_detail_link_count: 0,
    payment_detail_reconciled_count: 0,
    payment_detail_review_count: 0,
    payment_detail_stale_count: 0,
    payment_detail_unmatched_count: 0,
  },
  freshness: {
    report_generated_at: "2026-12-25T10:00:00Z",
    latest_bank_booking_date: "2026-11-30",
    latest_bank_import_at: null,
    latest_fx_rate_date: null,
    latest_payment_detail_sync_at: null,
  },
};

describe("ExpenseDriversPanel", () => {
  it("shows period totals, filters dead zero rows, expands subcategories, shows unclassified row, and drills down", async () => {
    const user = userEvent.setup();
    const onDrilldown = vi.fn();
    const onReviewUnclassified = vi.fn();
    const periodTotals = new Map<string, ReportCurrencyPair>([
      ["transport", viewPair("1950.00", "14625.00")],
      ["car", viewPair("1800.00", "13500.00")],
      ["train", viewPair("150.00", "1125.00")],
      ["groceries", viewPair("1560.00", "11700.00")],
    ]);

    renderWithTheme(
      <ExpenseDriversPanel
        data={sampleDrivers}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        onDrilldownCategory={onDrilldown}
        periodTotalsByCategory={periodTotals}
        unclassifiedExpenses={{ count: 2, amount: viewPair("85.00", "637.50") }}
        onReviewUnclassified={onReviewUnclassified}
      />,
    );

    expect(screen.getByText("What is driving expenses?")).toBeInTheDocument();
    expect(screen.getByText(/Excl\. one-offs:/)).toBeInTheDocument();
    expect(screen.getByText("One-off")).toBeInTheDocument();
    expect(screen.getByText(/76\.9%.*Brake overhaul/)).toBeInTheDocument();
    expect(screen.getByText("Above normal")).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: /Top expense category changes versus 12-month median/ }),
    ).toBeInTheDocument();

    const table = screen.getByRole("table", { name: "Expense categories versus 12-month median" });
    expect(within(table).getByText("Total")).toBeInTheDocument();
    expect(within(table).getByText("Pace / mo")).toBeInTheDocument();
    expect(within(table).getByText("€1,950")).toBeInTheDocument();
    expect(within(table).getByText("€1,560")).toBeInTheDocument();
    expect(within(table).queryByText("Unused Category")).not.toBeInTheDocument();
    expect(within(table).queryByText("Car")).not.toBeInTheDocument();

    // Unclassified expenses reconciliation row links to Transactions review.
    expect(within(table).getByText("€85")).toBeInTheDocument();
    expect(within(table).getByText("2 transactions")).toBeInTheDocument();
    expect(within(table).getByText("Needs category")).toBeInTheDocument();
    await user.click(within(table).getByRole("button", { name: "Unclassified expenses" }));
    expect(onReviewUnclassified).toHaveBeenCalledOnce();

    await user.click(within(table).getByRole("button", { name: "Expand Transport" }));
    expect(within(table).getByText("Car")).toBeInTheDocument();
    expect(within(table).getByText("Train")).toBeInTheDocument();
    expect(within(table).getByText("€1,800")).toBeInTheDocument();

    await user.click(within(table).getByRole("button", { name: "Car" }));
    expect(onDrilldown).toHaveBeenCalledWith("car", "2026-09-01", "2026-11-30");
  });

  it("scopes to a selected global category and auto-expands its children", () => {
    renderWithTheme(
      <ExpenseDriversPanel
        data={sampleDrivers}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        onDrilldownCategory={vi.fn()}
        selectedCategoryId="transport"
        unclassifiedExpenses={{ count: 2, amount: viewPair("85.00", "637.50") }}
      />,
    );

    const table = screen.getByRole("table", { name: "Expense categories versus 12-month median" });
    expect(within(table).getByText("Transport")).toBeInTheDocument();
    expect(within(table).getByText("Car")).toBeInTheDocument();
    expect(within(table).queryByText("Groceries")).not.toBeInTheDocument();
    expect(within(table).queryByText("Unclassified expenses")).not.toBeInTheDocument();
  });

  it("renders German labels cleanly", async () => {
    await i18n.changeLanguage("de");
    renderWithTheme(
      <ExpenseDriversPanel
        data={sampleDrivers}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        onDrilldownCategory={vi.fn()}
        unclassifiedExpenses={{ count: 1, amount: viewPair("42.00", "315.00") }}
      />,
    );

    expect(screen.getByText("Was treibt die Ausgaben?")).toBeInTheDocument();
    const table = screen.getByRole("table", {
      name: "Ausgabenkategorien im Vergleich zum 12-Monats-Median",
    });
    expect(within(table).getByText("Gesamt")).toBeInTheDocument();
    expect(within(table).getByText("Schnitt / Mon.")).toBeInTheDocument();
    expect(within(table).getByText("Einmaleffekt")).toBeInTheDocument();
    expect(within(table).getByText("Über Normalbereich")).toBeInTheDocument();
    expect(within(table).getByText("Ausgaben ohne Kategorie")).toBeInTheDocument();
    expect(within(table).getByText("1 Umsatz")).toBeInTheDocument();
    expect(within(table).getByText(/76,9 %/)).toBeInTheDocument();
  });

  it("renders signed negative net refund months and negative median reference line in sparkline", () => {
    const withRefund: HouseholdExpenseDriversResponse = {
      ...sampleDrivers,
      categories: [
        {
          ...sampleDrivers.categories[1]!,
          category_id: "refund-cat",
          name: "Health",
          baseline_median: rate("-50.00", "-375.00"),
          sparkline: [
            { month: "2026-09-01", net_expenses: pair("100.00", "750.00") },
            { month: "2026-10-01", net_expenses: pair("-200.00", "-1500.00") },
            { month: "2026-11-01", net_expenses: pair("0.00", "0.00") },
          ],
        },
      ],
    };
    renderWithTheme(
      <ExpenseDriversPanel
        data={withRefund}
        loading={false}
        error={null}
        onRetry={vi.fn()}
        onDrilldownCategory={vi.fn()}
      />,
    );
    const svg = screen.getByRole("img", { name: "12-month monthly expense trend for Health" });
    // Two <line> elements: zero baseline (because minVal < 0) + dashed negative median line.
    expect(svg.querySelectorAll("line")).toHaveLength(2);
    expect(svg.querySelectorAll("rect")).toHaveLength(3);
  });
});
