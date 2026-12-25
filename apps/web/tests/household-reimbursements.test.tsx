/** @vitest-environment jsdom */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { HouseholdReimbursementsResponse } from "../src/api/schemas";
import { ReimbursementReportView } from "../src/components/household/ReimbursementReportView";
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

const pair = (eur: string, dkk: string) => ({
  eur: { amount: eur, known_subtotal: eur, complete: true, missing_count: 0 },
  dkk: { amount: dkk, known_subtotal: dkk, complete: true, missing_count: 0 },
});

const sampleReimbursements: HouseholdReimbursementsResponse = {
  filters: {
    since: "2025-11-01",
    until: "2026-01-31",
    granularity: "month",
    account_ids: ["acc-1"],
    entity_ids: [],
    category_id: "pkv",
  },
  category_ids: ["pkv"],
  totals: {
    gross_expenses: pair("1200.00", "9000.00"),
    total_reimbursements: pair("950.00", "7125.00"),
    open_advance: pair("250.00", "1875.00"),
    reimbursement_rate_pct: { eur: "79.2", dkk: "79.2" },
    expense_count: 2,
    reimbursement_count: 2,
    payers: [
      {
        payer: "Debeka",
        amount: pair("500.00", "3750.00"),
        share_of_expenses_pct: { eur: "41.7", dkk: "41.7" },
        share_of_reimbursements_pct: { eur: "52.6", dkk: "52.6" },
        transaction_count: 1,
      },
      {
        payer: "Beihilfe",
        amount: pair("450.00", "3375.00"),
        share_of_expenses_pct: { eur: "37.5", dkk: "37.5" },
        share_of_reimbursements_pct: { eur: "47.4", dkk: "47.4" },
        transaction_count: 1,
      },
    ],
  },
  years: [
    {
      year: 2026,
      totals: {
        gross_expenses: pair("200.00", "1500.00"),
        total_reimbursements: pair("450.00", "3375.00"),
        open_advance: pair("-250.00", "-1875.00"),
        reimbursement_rate_pct: { eur: "225.0", dkk: "225.0" },
        expense_count: 1,
        reimbursement_count: 1,
        payers: [
          {
            payer: "Beihilfe",
            amount: pair("450.00", "3375.00"),
            share_of_expenses_pct: { eur: "225.0", dkk: "225.0" },
            share_of_reimbursements_pct: { eur: "100.0", dkk: "100.0" },
            transaction_count: 1,
          },
        ],
      },
    },
    {
      year: 2025,
      totals: {
        gross_expenses: pair("1000.00", "7500.00"),
        total_reimbursements: pair("500.00", "3750.00"),
        open_advance: pair("500.00", "3750.00"),
        reimbursement_rate_pct: { eur: "50.0", dkk: "50.0" },
        expense_count: 1,
        reimbursement_count: 1,
        payers: [
          {
            payer: "Debeka",
            amount: pair("500.00", "3750.00"),
            share_of_expenses_pct: { eur: "50.0", dkk: "50.0" },
            share_of_reimbursements_pct: { eur: "100.0", dkk: "100.0" },
            transaction_count: 1,
          },
        ],
      },
    },
  ],
  monthly: [
    {
      month: "2025-11-01",
      gross_expenses: pair("1000.00", "7500.00"),
      reimbursements: pair("0.00", "0.00"),
      cumulative_gross_expenses: pair("1000.00", "7500.00"),
      cumulative_reimbursements: pair("0.00", "0.00"),
      cumulative_open_advance: pair("1000.00", "7500.00"),
    },
    {
      month: "2025-12-01",
      gross_expenses: pair("0.00", "0.00"),
      reimbursements: pair("500.00", "3750.00"),
      cumulative_gross_expenses: pair("1000.00", "7500.00"),
      cumulative_reimbursements: pair("500.00", "3750.00"),
      cumulative_open_advance: pair("500.00", "3750.00"),
    },
    {
      month: "2026-01-01",
      gross_expenses: pair("200.00", "1500.00"),
      reimbursements: pair("450.00", "3375.00"),
      cumulative_gross_expenses: pair("1200.00", "9000.00"),
      cumulative_reimbursements: pair("950.00", "7125.00"),
      cumulative_open_advance: pair("250.00", "1875.00"),
    },
  ],
  items: [
    {
      transaction_id: "exp-2",
      value_date: "2026-01-20",
      kind: "expense",
      payer_or_provider: "Stadt Apotheke",
      description: "Prescription",
      counterparty: "Stadt Apotheke",
      category_id: "pkv",
      category_name: "PKV & Beihilfe (DE)",
      amount_native: "200.00",
      currency: "EUR",
      amount_reporting: pair("200.00", "1500.00"),
    },
    {
      transaction_id: "reimb-beihilfe-1",
      value_date: "2026-01-15",
      kind: "reimbursement",
      payer_or_provider: "Beihilfe",
      description: "Beihilfe payout",
      counterparty: "Beihilfe",
      category_id: "pkv",
      category_name: "PKV & Beihilfe (DE)",
      amount_native: "450.00",
      currency: "EUR",
      amount_reporting: pair("450.00", "3375.00"),
    },
  ],
  total_items: 2,
  coverage: {
    history_start: "2025-11-01",
    history_completeness: "unknown",
    bank_transaction_count: 4,
    included_transaction_count: 4,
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
    latest_bank_booking_date: "2026-01-20",
    latest_bank_import_at: null,
    latest_fx_rate_date: null,
    latest_payment_detail_sync_at: null,
  },
};

describe("ReimbursementReportView", () => {
  it("displays KPIs, payer breakdown, annual summary, and filters ledger rows", async () => {
    const user = userEvent.setup();
    const onYearChange = vi.fn();

    renderWithTheme(
      <ReimbursementReportView
        categoryOptions={[{ id: "pkv", label: "Health / PKV & Beihilfe (DE)" }]}
        selectedCategoryIds={["pkv"]}
        onSelectedCategoryIdsChange={vi.fn()}
        memberOptions={[{ id: "member-1", label: "Member one" }]}
        selectedEntityIds={[]}
        onSelectedEntityIdsChange={vi.fn()}
        selectedYear={null}
        onSelectedYearChange={onYearChange}
        availableYears={[2026, 2025]}
        showSetupHint={false}
        onManageCategories={vi.fn()}
        data={sampleReimbursements}
        loading={false}
        error={null}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText(/Reimbursement rate: 79[.,]2%/)).toBeInTheDocument();
    expect(screen.getByText(/Debeka:.*41[.,]7%/)).toBeInTheDocument();
    expect(screen.getByText(/Beihilfe:.*37[.,]5%/)).toBeInTheDocument();
    expect(
      screen.getByRole("img", {
        name: /Monthly expenses, reimbursements, and cumulative open advance/,
      }),
    ).toBeInTheDocument();

    const yearsTable = screen.getByRole("table", { name: "Annual reimbursement summary" });
    await user.click(within(yearsTable).getByRole("button", { name: "2025" }));
    expect(onYearChange).toHaveBeenCalledWith(2025);

    const ledgerTable = screen.getByRole("table", { name: "Tracked reimbursement transactions" });
    expect(within(ledgerTable).getByText("Stadt Apotheke")).toBeInTheDocument();
    expect(within(ledgerTable).getByText("Beihilfe")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Reimbursements" }));
    expect(within(ledgerTable).queryByText("Stadt Apotheke")).not.toBeInTheDocument();
    expect(within(ledgerTable).getByText("Beihilfe")).toBeInTheDocument();
  });

  it("renders German labels and setup hint cleanly", async () => {
    await i18n.changeLanguage("de");
    const onManage = vi.fn();
    renderWithTheme(
      <ReimbursementReportView
        categoryOptions={[{ id: "health", label: "Gesundheit" }]}
        selectedCategoryIds={["health"]}
        onSelectedCategoryIdsChange={vi.fn()}
        memberOptions={[]}
        selectedEntityIds={[]}
        onSelectedEntityIdsChange={vi.fn()}
        selectedYear={null}
        onSelectedYearChange={vi.fn()}
        availableYears={[2026]}
        showSetupHint={true}
        onManageCategories={onManage}
        data={sampleReimbursements}
        loading={false}
        error={null}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText("Erstattungs-Abgleich (z. B. PKV & Beihilfe)")).toBeInTheDocument();
    expect(screen.getByText(/Erstattungsquote: 79,2%/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Kategorien verwalten" }));
    expect(onManage).toHaveBeenCalledTimes(1);
  });
});
