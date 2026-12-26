// @vitest-environment jsdom
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type {
  HouseholdPaymentDetailResponse,
  HouseholdTransactionResponse,
} from "../src/api/schemas";
import { TransactionDetailPanel } from "../src/components/household/TransactionDetailPanel";
import { TransactionReviewList } from "../src/components/household/TransactionReviewList";
import {
  isMatchingPayPalCandidate,
  mapHouseholdTransactionDetail,
  mapReviewTransaction,
  mapUnmatchedPaymentDetail,
} from "../src/household/adapters";
import type { HouseholdCategory } from "../src/household/types";
import { i18n } from "../src/i18n";
import { renderWithTheme } from "./test-utils";

const categories: readonly HouseholdCategory[] = [
  {
    id: "cat-shopping",
    label: "Shopping",
    kind: "expense",
    parentId: null,
    archived: false,
    revision: 1,
    sortOrder: 0,
    children: [],
  },
];

function makeDetail(
  overrides: Partial<HouseholdPaymentDetailResponse> = {},
): HouseholdPaymentDetailResponse {
  return {
    id: "pp-1",
    provider: "paypal",
    source_account_id: "DE:synthetic",
    external_id: "ext-1",
    connection_id: null,
    ts: "2026-12-16T00:00:00Z",
    amount: "-19.9500",
    currency: "EUR",
    merchant_name: "Example Bookshop",
    reference: null,
    event_kind: "unknown",
    revision: 1,
    last_seen_at: "2026-12-26T00:00:00Z",
    ...overrides,
  };
}

function makeBankRow(
  overrides: Partial<HouseholdTransactionResponse> = {},
): HouseholdTransactionResponse {
  return {
    transaction_id: "tx-pp-1",
    account_id: "acc-gls",
    provider: "gls",
    ts: "2026-12-18T00:00:00Z",
    amount: "-19.95",
    currency: "EUR",
    kind: "debit",
    counterparty: "PayPal Europe S.a.r.l. et Cie S.C.A",
    description: "1055282765843/PP.6260.PP/., Ihr Einkauf bei",
    reporting_role: "bank_movement",
    classification: null,
    suggested_payment_detail: null,
    ...overrides,
  };
}

describe("PayPal enrichment preview and matching", () => {
  it("matches exact cents and currency within the -1..+5 day settlement window", () => {
    const bank = { date: "2026-12-18", amount: "-19.95", currency: "EUR" };
    expect(
      isMatchingPayPalCandidate(bank, {
        originalDate: "2026-12-16",
        originalAmount: "-19.9500",
        originalCurrency: "EUR",
        eventKind: "unknown",
      }),
    ).toBe(true);
    expect(
      isMatchingPayPalCandidate(bank, {
        originalDate: "2026-12-10",
        originalAmount: "-19.95",
        originalCurrency: "EUR",
        eventKind: "unknown",
      }),
    ).toBe(false);
    expect(
      isMatchingPayPalCandidate(bank, {
        originalDate: "2026-12-16",
        originalAmount: "-19.95",
        originalCurrency: "DKK",
        eventKind: "unknown",
      }),
    ).toBe(false);
    expect(
      isMatchingPayPalCandidate(bank, {
        originalDate: "2026-12-16",
        originalAmount: "-19.95",
        originalCurrency: "EUR",
        eventKind: "funding",
      }),
    ).toBe(false);
  });

  it("maps backend suggestions, approved links, and marks stale or source-changed links for review", () => {
    const matching = makeDetail();

    const suggested = mapReviewTransaction(
      makeBankRow({ suggested_payment_detail: matching }),
      [],
      categories,
      [matching],
    );
    expect(suggested.paypalDetail).toEqual({
      status: "suggested",
      label: "Example Bookshop",
    });

    const unlinkedWithoutSuggestion = mapReviewTransaction(makeBankRow(), [], categories, [
      matching,
    ]);
    expect(unlinkedWithoutSuggestion.paypalDetail).toBeNull();

    const baseClassification = {
      transaction_id: "tx-pp-1",
      review_state: "classified" as const,
      treatment: "expense" as const,
      provenance: "manual" as const,
      default_source: null,
      merchant_id: null,
      identity_confirmed: false,
      rule_id: null,
      explanation: "manual",
      revision: 1,
      source_amount: "-19.95",
      source_counterparty: "PayPal Europe S.a.r.l. et Cie S.C.A",
      source_currency: "EUR",
      source_kind: "debit",
      source_ts: "2026-12-18T00:00:00Z",
      source_changed: false,
      detail_changed: false,
      allocations: [{ category_id: "cat-shopping", amount: "-19.95" }],
      links: [],
      detail_links: [{ detail_id: "pp-1", detail_revision: 1, bank_amount: "-19.95" }],
    };

    const approved = mapReviewTransaction(
      makeBankRow({ classification: baseClassification }),
      [],
      categories,
      [matching],
    );
    expect(approved.paypalDetail).toEqual({
      status: "approved",
      label: "Example Bookshop",
    });

    // Refreshed provider detail (revision mismatch) must NEVER show as approved.
    const refreshedDetail = makeDetail({ revision: 2, merchant_name: "Changed Name" });
    const staleRevision = mapReviewTransaction(
      makeBankRow({ classification: baseClassification }),
      [],
      categories,
      [refreshedDetail],
    );
    expect(staleRevision.paypalDetail).toEqual({
      status: "review",
      label: "Changed Name",
    });

    // Source-changed bank snapshot must also surface as review, not approved.
    const staleSource = mapReviewTransaction(
      makeBankRow({
        classification: { ...baseClassification, source_changed: true },
      }),
      [],
      categories,
      [matching],
    );
    expect(staleSource.paypalDetail).toEqual({
      status: "review",
      label: "Example Bookshop",
    });
  });

  it("renders suggested and review PayPal labels in TransactionReviewList and supports searching", async () => {
    await i18n.changeLanguage("de");
    const matching = makeDetail({ merchant_name: "Beispiel Buchladen" });
    const paypalTx = mapReviewTransaction(
      makeBankRow({ suggested_payment_detail: matching }),
      [],
      categories,
      [matching],
    );
    const otherTx = mapReviewTransaction(
      makeBankRow({
        transaction_id: "tx-other",
        counterparty: "Supermarkt",
        description: "Wocheneinkauf",
        amount: "-42.00",
      }),
      [],
      categories,
      [matching],
    );

    renderWithTheme(
      <TransactionReviewList
        transactions={[paypalTx, otherTx]}
        categories={categories}
        onOpen={vi.fn()}
        onBulkAssign={vi.fn()}
      />,
    );

    expect(screen.getByText("PayPal (Vorschlag) · Beispiel Buchladen")).toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Buchladen" } });
    expect(screen.getByText("PayPal (Vorschlag) · Beispiel Buchladen")).toBeInTheDocument();
    expect(screen.queryByText("Supermarkt")).not.toBeInTheDocument();
  });

  it("prioritizes likely PayPal matches only for PayPal-eligible bank debits", async () => {
    await i18n.changeLanguage("en");
    const unrelated = makeDetail({
      id: "pp-old",
      ts: "2026-12-25T00:00:00Z",
      amount: "-99.00",
      merchant_name: "Unrelated Shop",
    });
    const likely = makeDetail({
      id: "pp-match",
      ts: "2026-12-16T00:00:00Z",
      amount: "-19.9500",
      merchant_name: "Example Bookshop",
    });

    // 1. PayPal-eligible bank row gets Likely match chip, priority ordering, and amount prefill.
    const paypalDetail = mapHouseholdTransactionDetail(makeBankRow(), [], [], categories, [
      unrelated,
      likely,
    ]);
    const { unmount } = renderWithTheme(
      <TransactionDetailPanel
        detail={paypalDetail}
        audit={[]}
        auditLoading={false}
        categories={categories}
        merchants={[]}
        saving={false}
        onManageMerchants={vi.fn()}
        onClose={vi.fn()}
        onSaveCorrection={vi.fn()}
        onSaveSplits={vi.fn()}
        onUndoOverride={vi.fn()}
        onDisableRule={vi.fn()}
        unmatchedPaymentDetails={[unrelated, likely].map(mapUnmatchedPaymentDetail)}
        onApprovePaymentDetails={vi.fn()}
      />,
    );

    expect(screen.getByText("Likely match")).toBeInTheDocument();
    const checkboxes = screen.getAllByRole("checkbox", { name: /Select PayPal detail/i });
    expect(checkboxes[0]).toHaveAccessibleName("Select PayPal detail Example Bookshop");

    fireEvent.click(checkboxes[0]!);
    expect(screen.getByLabelText("Signed bank amount (EUR)")).toHaveValue("-19.95");
    expect(screen.getByRole("button", { name: "Approve selected PayPal links" })).toBeDisabled();
    unmount();

    // 2. Unrelated supermarket debit with the same amount/date must NOT get Likely match or prefill.
    const supermarketDetail = mapHouseholdTransactionDetail(
      makeBankRow({ counterparty: "Local Supermarket", description: "Groceries" }),
      [],
      [],
      categories,
      [unrelated, likely],
    );
    renderWithTheme(
      <TransactionDetailPanel
        detail={supermarketDetail}
        audit={[]}
        auditLoading={false}
        categories={categories}
        merchants={[]}
        saving={false}
        onManageMerchants={vi.fn()}
        onClose={vi.fn()}
        onSaveCorrection={vi.fn()}
        onSaveSplits={vi.fn()}
        onUndoOverride={vi.fn()}
        onDisableRule={vi.fn()}
        unmatchedPaymentDetails={[unrelated, likely].map(mapUnmatchedPaymentDetail)}
        onApprovePaymentDetails={vi.fn()}
      />,
    );

    expect(screen.queryByText("Likely match")).not.toBeInTheDocument();
    const nonPayPalCheckboxes = screen.getAllByRole("checkbox", { name: /Select PayPal detail/i });
    fireEvent.click(nonPayPalCheckboxes[1]!);
    expect(screen.getByLabelText("Signed bank amount (EUR)")).toHaveValue("");
  });
});
