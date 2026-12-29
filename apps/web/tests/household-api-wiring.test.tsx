/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HouseholdPage } from "../src/pages/Household";
import { NotificationsProvider } from "../src/components/Notifications";
import { fetchHouseholdReportSummary } from "../src/api/householdReportsClient";
import { PKV_CATEGORY_ID } from "../src/household/defaultCategories";
import type { components } from "../src/api/schema";
import {
  householdClassificationSchema,
  type HouseholdTransactionResponse,
} from "../src/api/schemas";
import { reportCurrencyView } from "../src/household/reporting";
import { mapHouseholdRules } from "../src/household/adapters";
import { renderWithTheme } from "./test-utils";

type ClassificationWrite = components["schemas"]["ClassificationWrite"];

it("shows only the current counterparty rule for each bank, without a merchant identity", () => {
  const rule: components["schemas"]["RuleOut"] = {
    id: "first",
    merchant_id: null,
    provider: "gls",
    normalized: "example shop",
    version: 1,
    category_id: "example",
    treatment: "expense",
    state: "active",
    evidence: [],
    explanation: "Two corrections agree",
    created_at: "2026-10-03T12:00:00Z",
  };
  const rows = mapHouseholdRules(
    [
      { ...rule, id: "latest", version: 2, state: "conflict", category_id: null, treatment: null },
      rule,
      { ...rule, id: "other-bank", provider: "lunar" },
    ],
    [],
    [],
  );
  expect(rows.map(({ merchantName, state }) => [merchantName, state])).toEqual([
    ["gls: example shop", "conflict"],
    ["lunar: example shop", "active"],
  ]);
});

vi.mock("../src/components/EChart", () => ({
  EChart: ({ ariaLabel }: { readonly ariaLabel: string }) => (
    <div role="img" aria-label={ariaLabel} />
  ),
}));

const amount = { amount: "100.00", known_subtotal: "100.00", complete: true, missing_count: 0 };
const pair = { eur: amount, dkk: amount };
const totals = {
  income: pair,
  gross_expenses: pair,
  refunds: pair,
  net_expenses: pair,
  surplus: pair,
};
const coverage = {
  history_start: "2025-07-01",
  history_completeness: "unknown",
  bank_transaction_count: 1,
  included_transaction_count: 1,
  unclassified_transaction_count: 1,
  unclassified_expense_count: 1,
  unclassified_expense_amount: pair,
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
};
const freshness = {
  report_generated_at: "2026-10-03T12:00:00Z",
  latest_bank_booking_date: "2026-10-01",
  latest_bank_import_at: null,
  latest_fx_rate_date: null,
  latest_payment_detail_sync_at: null,
};
const category = {
  id: "category-expense",
  parent_id: null,
  name: "Synthetic groceries",
  kind: "expense",
  sort_order: 0,
  archived: false,
  revision: 1,
};
const merchant = {
  archived: false,
  confirmed: true,
  id: "merchant-1",
  identity_kind: "stable",
  name: "Synthetic Grocer",
  reference_key: null,
  reference_source: null,
  reference_version: null,
  revision: 2,
  rule_version: 0,
};
const transaction: HouseholdTransactionResponse = {
  account_id: "account-1",
  amount: "-42.30",
  classification: null,
  counterparty: "SYNTHETIC GROCER 004",
  currency: "EUR",
  description: "Synthetic card payment",
  kind: "card",
  provider: "synthetic-bank",
  reporting_role: "bank_movement",
  transaction_id: "transaction-1",
  ts: "2026-10-03T12:00:00Z",
};

function classificationFromRequest(
  body: ClassificationWrite,
  sourceTransaction: HouseholdTransactionResponse = transaction,
) {
  return householdClassificationSchema.parse({
    allocations: body.allocations ?? [],
    default_source: null,
    detail_changed: false,
    detail_links: body.detail_links ?? [],
    explanation: body.explanation,
    identity_confirmed: body.identity_confirmed ?? false,
    links: body.links ?? [],
    merchant_id: body.merchant_id ?? null,
    provenance: "manual",
    review_state: "classified",
    revision: 1,
    rule_id: null,
    source_amount: sourceTransaction.amount,
    source_changed: false,
    source_counterparty: sourceTransaction.counterparty,
    source_currency: sourceTransaction.currency,
    source_kind: sourceTransaction.kind,
    source_ts: sourceTransaction.ts,
    transaction_id: sourceTransaction.transaction_id,
    treatment: body.treatment,
  });
}

function installReviewApi(
  requests: Array<{ readonly url: URL; readonly init: RequestInit | undefined }>,
  patchStatus = 200,
  sourceTransaction = transaction,
  additionalTransactions: HouseholdTransactionResponse[] = [],
): void {
  let currentTransaction = sourceTransaction;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: URL, init?: RequestInit) => {
      const url = new URL(input);
      requests.push({ url, init });
      if (url.pathname === "/accounts") {
        return new Response("[]", { status: 200 });
      }
      if (url.pathname === "/household/categories") {
        return new Response(JSON.stringify([category]), { status: 200 });
      }
      if (url.pathname === "/household/merchants") {
        return new Response(JSON.stringify([merchant]), { status: 200 });
      }
      if (
        url.pathname === "/household/aliases" ||
        url.pathname === "/household/rules" ||
        url.pathname === "/household/payment-details" ||
        url.pathname === "/household/audit"
      ) {
        return new Response("[]", { status: 200 });
      }
      if (url.pathname === `/household/transactions/${sourceTransaction.transaction_id}`) {
        return new Response(JSON.stringify(currentTransaction), { status: 200 });
      }
      if (url.pathname === "/household/classifications" && init?.method === "PATCH") {
        const writes = JSON.parse(
          String(init.body),
        ) as components["schemas"]["TransactionCorrection"][];
        return new Response(JSON.stringify(writes.length), { status: 200 });
      }
      if (
        url.pathname ===
          `/household/transactions/${sourceTransaction.transaction_id}/classification` &&
        init?.method === "PATCH"
      ) {
        if (patchStatus !== 200) {
          return new Response(JSON.stringify({ detail: "stale revision; reload and retry" }), {
            status: patchStatus,
          });
        }
        const body = JSON.parse(String(init.body)) as ClassificationWrite;
        const saved = {
          ...classificationFromRequest(body, currentTransaction),
          revision: (currentTransaction.classification?.revision ?? 0) + 1,
        };
        currentTransaction = { ...currentTransaction, classification: saved };
        return new Response(JSON.stringify(saved), { status: 200 });
      }
      if (url.pathname === "/household/transactions") {
        return new Response(JSON.stringify([currentTransaction, ...additionalTransactions]), {
          status: 200,
        });
      }
      throw new Error(`Unexpected API route ${url.pathname}`);
    }),
  );
}

function filtersFromUrl(url: URL) {
  return {
    since: url.searchParams.get("since"),
    until: url.searchParams.get("until"),
    granularity: url.searchParams.get("granularity"),
    account_ids: url.searchParams.getAll("account_id"),
    entity_ids: url.searchParams.getAll("entity_id"),
    category_id: url.searchParams.get("category_id"),
  };
}

function renderPage(path: string): void {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  renderWithTheme(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <NotificationsProvider>
          <HouseholdPage />
        </NotificationsProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("household live API wiring", () => {
  it("writes explicit first-time merchant confirmation with the category correction", async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: URL; readonly init: RequestInit | undefined }> = [];
    installReviewApi(requests);

    renderPage("/household");
    await user.click(
      await screen.findByRole("button", {
        name: "SYNTHETIC GROCER 004 Synthetic card payment",
      }),
    );
    await user.click(await screen.findByRole("combobox", { name: "Household merchant" }));
    await user.click(await screen.findByRole("option", { name: "Synthetic Grocer" }));
    await user.click(
      screen.getByRole("checkbox", {
        name: "I confirm this transaction is from the selected merchant",
      }),
    );
    await user.click(screen.getByRole("combobox", { name: "Treatment" }));
    await user.click(await screen.findByRole("option", { name: "Expense" }));
    await user.click(screen.getByRole("combobox", { name: "Category" }));
    await user.click(await screen.findByRole("option", { name: "Synthetic groceries" }));
    await user.click(screen.getByRole("button", { name: "Save correction" }));
    expect(await screen.findByText("Transaction correction saved.")).toBeInTheDocument();

    const write = requests.find(
      ({ url, init }) =>
        url.pathname === `/household/transactions/${transaction.transaction_id}/classification` &&
        init?.method === "PATCH",
    );
    expect(write).toBeDefined();
    expect(JSON.parse(String(write?.init?.body))).toMatchObject({
      expected_revision: 0,
      treatment: "expense",
      merchant_id: merchant.id,
      identity_confirmed: true,
      allocations: [{ category_id: category.id, amount: transaction.amount }],
    });
  });

  it("submits all selected revisions together without confirming a first merchant identity", async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: URL; readonly init: RequestInit | undefined }> = [];
    const second = {
      ...transaction,
      transaction_id: "transaction-2",
      description: "Second payment",
    };
    const third = { ...transaction, transaction_id: "transaction-3", description: "Third payment" };
    installReviewApi(requests, 200, transaction, [second, third]);

    renderPage("/household");
    await user.click(
      await screen.findByRole("checkbox", { name: "Select Synthetic card payment" }),
    );
    await user.click(screen.getByRole("checkbox", { name: "Select Second payment" }));
    await user.click(screen.getByRole("checkbox", { name: "Select Third payment" }));
    await user.click(screen.getByRole("combobox", { name: "Assign category" }));
    await user.click(await screen.findByRole("option", { name: "Synthetic groceries" }));
    await user.click(screen.getByRole("button", { name: "Apply to selected" }));
    expect(await screen.findByText("3 transaction corrections saved.")).toBeInTheDocument();

    const patches = requests.filter(({ init }) => init?.method === "PATCH");
    expect(patches.map(({ url }) => url.pathname)).toEqual(["/household/classifications"]);
    expect(JSON.parse(String(patches[0]?.init?.body))).toMatchObject(
      [transaction, second, third].map(({ transaction_id }) => ({
        transaction_id,
        classification: { expected_revision: 0, merchant_id: null, identity_confirmed: false },
      })),
    );
  });

  it("clears an existing merchant identity when the reviewer explicitly selects none", async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: URL; readonly init: RequestInit | undefined }> = [];
    const classifiedTransaction = {
      ...transaction,
      classification: {
        ...classificationFromRequest({
          expected_revision: 0,
          allocations: [{ category_id: category.id, amount: transaction.amount }],
          detail_links: [],
          explanation: "Previously confirmed synthetic merchant.",
          identity_confirmed: true,
          links: [],
          merchant_id: merchant.id,
          treatment: "expense",
        }),
        revision: 3,
      },
    };
    installReviewApi(requests, 200, classifiedTransaction);

    renderPage("/household");
    await user.click(
      await screen.findByRole("button", {
        name: "Synthetic Grocer Synthetic card payment",
      }),
    );
    await user.click(await screen.findByRole("combobox", { name: "Household merchant" }));
    await user.click(await screen.findByRole("option", { name: "No merchant identity" }));
    await user.click(screen.getByRole("button", { name: "Save correction" }));
    expect(await screen.findByText("Transaction correction saved.")).toBeInTheDocument();

    const write = requests.find(
      ({ url, init }) =>
        url.pathname === `/household/transactions/${transaction.transaction_id}/classification` &&
        init?.method === "PATCH",
    );
    expect(JSON.parse(String(write?.init?.body))).toMatchObject({
      expected_revision: 3,
      merchant_id: null,
      identity_confirmed: false,
    });
  });

  it("surfaces a stale merchant-classification write without reporting success", async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: URL; readonly init: RequestInit | undefined }> = [];
    installReviewApi(requests, 409);

    renderPage("/household");
    await user.click(
      await screen.findByRole("button", {
        name: "SYNTHETIC GROCER 004 Synthetic card payment",
      }),
    );
    await user.click(await screen.findByRole("combobox", { name: "Household merchant" }));
    await user.click(await screen.findByRole("option", { name: "Synthetic Grocer" }));
    await user.click(
      screen.getByRole("checkbox", {
        name: "I confirm this transaction is from the selected merchant",
      }),
    );
    await user.click(screen.getByRole("combobox", { name: "Treatment" }));
    await user.click(await screen.findByRole("option", { name: "Expense" }));
    await user.click(screen.getByRole("combobox", { name: "Category" }));
    await user.click(await screen.findByRole("option", { name: "Synthetic groceries" }));
    await user.click(screen.getByRole("button", { name: "Save correction" }));

    expect(await screen.findByText("stale revision; reload and retry")).toBeInTheDocument();
    expect(screen.queryByText("Transaction correction saved.")).not.toBeInTheDocument();
  });

  it("saves an inline dropdown category without confirming an unconfirmed merchant identity", async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: URL; readonly init: RequestInit | undefined }> = [];
    const withUnconfirmedMerchant: HouseholdTransactionResponse = {
      ...transaction,
      classification: {
        ...classificationFromRequest({
          expected_revision: 0,
          allocations: [],
          detail_links: [],
          explanation: "Unconfirmed merchant link.",
          identity_confirmed: false,
          links: [],
          merchant_id: merchant.id,
          treatment: "unclassified",
        }),
        revision: 2,
        review_state: "unclassified",
      },
    };
    installReviewApi(requests, 200, withUnconfirmedMerchant);

    renderPage("/household");
    const rowDropdown = await screen.findByRole("combobox", {
      name: "Category for Synthetic card payment",
    });
    await user.click(rowDropdown);
    await user.click(await screen.findByRole("option", { name: "Synthetic groceries" }));
    expect(await screen.findByText("Transaction correction saved.")).toBeInTheDocument();

    const write = requests.find(
      ({ url, init }) =>
        url.pathname === `/household/transactions/${transaction.transaction_id}/classification` &&
        init?.method === "PATCH",
    );
    expect(write).toBeDefined();
    expect(JSON.parse(String(write?.init?.body))).toMatchObject({
      expected_revision: 2,
      treatment: "expense",
      merchant_id: merchant.id,
      identity_confirmed: false,
      allocations: [{ category_id: category.id, amount: transaction.amount }],
    });
  });

  it("saves inline non-category treatments and refund categories via the row dropdown", async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: URL; readonly init: RequestInit | undefined }> = [];
    const creditTransaction: HouseholdTransactionResponse = {
      ...transaction,
      transaction_id: "transaction-credit",
      amount: "42.30",
      description: "Synthetic merchant refund",
    };
    installReviewApi(requests, 200, creditTransaction);

    renderPage("/household");
    const rowDropdown = await screen.findByRole("combobox", {
      name: "Category for Synthetic merchant refund",
    });
    await user.click(rowDropdown);
    await user.click(await screen.findByRole("option", { name: "Synthetic groceries" }));
    expect(await screen.findByText("Transaction correction saved.")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Category for Synthetic merchant refund" }),
      ).toHaveTextContent("Synthetic groceries"),
    );

    await user.click(
      screen.getByRole("combobox", { name: "Category for Synthetic merchant refund" }),
    );
    await user.click(await screen.findByRole("option", { name: "Own-account transfer" }));
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Category for Synthetic merchant refund" }),
      ).toHaveTextContent("Own-account transfer"),
    );

    const patches = requests.filter(
      ({ url, init }) =>
        url.pathname ===
          `/household/transactions/${creditTransaction.transaction_id}/classification` &&
        init?.method === "PATCH",
    );
    expect(patches).toHaveLength(2);
    expect(JSON.parse(String(patches[0]?.init?.body))).toMatchObject({
      expected_revision: 0,
      treatment: "refund",
      allocations: [{ category_id: category.id, amount: "42.30" }],
    });
    expect(JSON.parse(String(patches[1]?.init?.body))).toMatchObject({
      expected_revision: 1,
      treatment: "transfer",
      allocations: [],
    });
  });

  it("overrides automatic transfer_pair defaults inline and strips incompatible links in the detail panel", async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: URL; readonly init: RequestInit | undefined }> = [];
    const defaultTransferTransaction: HouseholdTransactionResponse = {
      ...transaction,
      transaction_id: "transaction-default-transfer",
      description: "Auto-paired own transfer",
      classification: {
        transaction_id: "transaction-default-transfer",
        treatment: "transfer",
        review_state: "classified",
        merchant_id: null,
        identity_confirmed: false,
        provenance: "default",
        default_source: "transfer_pair",
        rule_id: null,
        revision: 1,
        source_amount: transaction.amount,
        source_currency: transaction.currency,
        source_ts: transaction.ts,
        source_counterparty: transaction.counterparty,
        source_kind: transaction.kind,
        explanation: "default transfer_pair (mapping v4): paired own-account transfer -> transfer",
        allocations: [],
        links: [{ related_transaction_id: "partner-tx-1", kind: "transfer" }],
        detail_links: [],
        detail_changed: false,
        source_changed: false,
      },
    };
    installReviewApi(requests, 200, defaultTransferTransaction);

    renderPage("/household");
    const rowDropdown = await screen.findByRole("combobox", {
      name: "Category for Auto-paired own transfer",
    });
    expect(screen.queryByText("Locked by transfer link")).not.toBeInTheDocument();
    await user.click(rowDropdown);
    await user.click(await screen.findByRole("option", { name: "Synthetic groceries" }));
    expect(await screen.findByText("Transaction correction saved.")).toBeInTheDocument();

    const patches = requests.filter(
      ({ url, init }) =>
        url.pathname ===
          `/household/transactions/${defaultTransferTransaction.transaction_id}/classification` &&
        init?.method === "PATCH",
    );
    expect(patches).toHaveLength(1);
    expect(JSON.parse(String(patches[0]?.init?.body))).toMatchObject({
      expected_revision: 1,
      treatment: "expense",
      allocations: [{ category_id: category.id, amount: transaction.amount }],
      links: [],
    });
  });

  it("strips incompatible transfer links when overriding a manually linked transfer in the detail panel", async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: URL; readonly init: RequestInit | undefined }> = [];
    const manualTransferTransaction: HouseholdTransactionResponse = {
      ...transaction,
      transaction_id: "transaction-manual-transfer",
      description: "Manually linked own transfer",
      classification: {
        transaction_id: "transaction-manual-transfer",
        treatment: "transfer",
        review_state: "classified",
        merchant_id: null,
        identity_confirmed: false,
        provenance: "manual",
        default_source: null,
        rule_id: null,
        revision: 2,
        source_amount: transaction.amount,
        source_currency: transaction.currency,
        source_ts: transaction.ts,
        source_counterparty: transaction.counterparty,
        source_kind: transaction.kind,
        explanation: "Manual transfer",
        allocations: [],
        links: [{ related_transaction_id: "partner-tx-2", kind: "transfer" }],
        detail_links: [],
        detail_changed: false,
        source_changed: false,
      },
    };
    installReviewApi(requests, 200, manualTransferTransaction);

    renderPage("/household");
    await user.click(
      await screen.findByRole("button", {
        name: "SYNTHETIC GROCER 004 Manually linked own transfer",
      }),
    );
    await user.click(await screen.findByRole("combobox", { name: "Treatment" }));
    await user.click(await screen.findByRole("option", { name: "Expense" }));
    await user.click(screen.getByRole("combobox", { name: "Category" }));
    await user.click(await screen.findByRole("option", { name: "Synthetic groceries" }));
    await user.click(screen.getByRole("button", { name: "Save correction" }));
    expect(await screen.findByText("Transaction correction saved.")).toBeInTheDocument();

    const patches = requests.filter(
      ({ url, init }) =>
        url.pathname ===
          `/household/transactions/${manualTransferTransaction.transaction_id}/classification` &&
        init?.method === "PATCH",
    );
    expect(patches).toHaveLength(1);
    expect(JSON.parse(String(patches[0]?.init?.body))).toMatchObject({
      expected_revision: 2,
      treatment: "expense",
      allocations: [{ category_id: category.id, amount: transaction.amount }],
      links: [],
    });
  });

  it("surfaces a stale revision error when an inline dropdown write returns 409", async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: URL; readonly init: RequestInit | undefined }> = [];
    installReviewApi(requests, 409);

    renderPage("/household");
    await user.click(
      await screen.findByRole("combobox", { name: "Category for Synthetic card payment" }),
    );
    await user.click(await screen.findByRole("option", { name: "Synthetic groceries" }));

    expect(await screen.findByText("stale revision; reload and retry")).toBeInTheDocument();
    expect(screen.queryByText("Transaction correction saved.")).not.toBeInTheDocument();
  });

  it("tracks pending locks per transaction ID and keeps detail error callbacks across concurrent inline saves", async () => {
    const user = userEvent.setup();
    const secondTransaction: HouseholdTransactionResponse = {
      ...transaction,
      transaction_id: "transaction-2",
      description: "Second card payment",
      counterparty: "SECOND SHOP",
    };
    let resolveDetailPatch: ((response: Response) => void) | undefined;
    const detailPatchPromise = new Promise<Response>((resolve) => {
      resolveDetailPatch = resolve;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL, init?: RequestInit) => {
        const url = new URL(input);
        if (url.pathname === "/accounts") {
          return new Response("[]", { status: 200 });
        }
        if (url.pathname === "/household/categories") {
          return new Response(JSON.stringify([category]), { status: 200 });
        }
        if (url.pathname === "/household/merchants") {
          return new Response(JSON.stringify([merchant]), { status: 200 });
        }
        if (
          url.pathname === "/household/aliases" ||
          url.pathname === "/household/rules" ||
          url.pathname === "/household/payment-details" ||
          url.pathname === "/household/audit"
        ) {
          return new Response("[]", { status: 200 });
        }
        if (url.pathname === `/household/transactions/${transaction.transaction_id}`) {
          return new Response(JSON.stringify(transaction), { status: 200 });
        }
        if (url.pathname === `/household/transactions/${secondTransaction.transaction_id}`) {
          return new Response(JSON.stringify(secondTransaction), { status: 200 });
        }
        if (
          url.pathname === `/household/transactions/${transaction.transaction_id}/classification` &&
          init?.method === "PATCH"
        ) {
          return await detailPatchPromise;
        }
        if (
          url.pathname ===
            `/household/transactions/${secondTransaction.transaction_id}/classification` &&
          init?.method === "PATCH"
        ) {
          const body = JSON.parse(String(init.body)) as ClassificationWrite;
          return new Response(JSON.stringify(classificationFromRequest(body, secondTransaction)), {
            status: 200,
          });
        }
        if (url.pathname === "/household/transactions") {
          return new Response(JSON.stringify([transaction, secondTransaction]), { status: 200 });
        }
        throw new Error(`Unexpected API route ${url.pathname}`);
      }),
    );

    renderPage("/household");
    await user.click(
      await screen.findByRole("button", {
        name: "SYNTHETIC GROCER 004 Synthetic card payment",
      }),
    );
    await user.click(await screen.findByRole("combobox", { name: "Treatment" }));
    await user.click(await screen.findByRole("option", { name: "Expense" }));
    await user.click(screen.getByRole("combobox", { name: "Category" }));
    await user.click(await screen.findByRole("option", { name: "Synthetic groceries" }));
    await user.click(screen.getByRole("button", { name: "Save correction" }));

    // Row 1 is locked while its detail save is pending; switch detail panel to Row 2.
    expect(
      screen.getByRole("combobox", { name: "Category for Synthetic card payment" }),
    ).toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("button", { name: "SECOND SHOP Second card payment" }));
    expect(
      screen.getByRole("combobox", { name: "Category for Synthetic card payment" }),
    ).toHaveAttribute("aria-disabled", "true");
    const secondDropdown = screen.getByRole("combobox", {
      name: "Category for Second card payment",
    });
    expect(secondDropdown).not.toHaveAttribute("aria-disabled", "true");

    // Edit Row 2 inline while Row 1's detail save is still pending.
    await user.click(secondDropdown);
    await user.click(await screen.findByRole("option", { name: "Synthetic groceries" }));
    expect(await screen.findByText("Transaction correction saved.")).toBeInTheDocument();

    // Now fail Row 1's detail save and confirm its error callback was preserved.
    resolveDetailPatch?.(
      new Response(JSON.stringify({ detail: "detail save conflict" }), { status: 409 }),
    );
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(await screen.findByText("detail save conflict")).toBeInTheDocument();
  });

  it("renders unified report, defaults PKV exclusion across all endpoints, and keeps exact category drilldown filters", async () => {
    const user = userEvent.setup();
    const requests: URL[] = [];
    const pkvCategory = {
      id: PKV_CATEGORY_ID,
      parent_id: null,
      name: "Private medical (PKV & Beihilfe)",
      kind: "expense",
      sort_order: 1,
      archived: false,
      revision: 1,
    };
    const incomeCategory = {
      id: "category-salary",
      parent_id: null,
      name: "Salary",
      kind: "income",
      sort_order: 0,
      archived: false,
      revision: 1,
    };
    const zeroAmount = {
      amount: "0.00",
      known_subtotal: "0.00",
      complete: true,
      missing_count: 0,
    };
    const zeroPair = { eur: zeroAmount, dkk: zeroAmount };
    const incomeOnlyTotals = {
      income: pair,
      gross_expenses: zeroPair,
      refunds: zeroPair,
      net_expenses: zeroPair,
      surplus: pair,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL) => {
        const url = new URL(input);
        requests.push(url);
        const filters = filtersFromUrl(url);
        let body: unknown;
        if (url.pathname === "/accounts") {
          body = [];
        } else if (url.pathname === "/household/categories") {
          body = [category, pkvCategory, incomeCategory];
        } else if (url.pathname === "/household/reports/summary") {
          body = {
            filters,
            current: { since: filters.since, until: filters.until, totals },
            previous: { since: "2026-06-01", until: "2026-08-31", totals },
            change: totals,
            points: [],
            coverage,
            freshness,
          };
        } else if (url.pathname === "/household/reports/categories") {
          body = {
            filters,
            categories: [
              {
                ...category,
                category_id: category.id,
                totals,
                children: [],
                transaction_count: 1,
              },
              {
                ...incomeCategory,
                category_id: incomeCategory.id,
                totals: incomeOnlyTotals,
                children: [],
                transaction_count: 1,
              },
            ],
            coverage,
            freshness,
          };
        } else if (url.pathname === "/household/reports/drivers") {
          body = {
            filters: { ...filters, granularity: "month", category_id: null },
            months_in_window: "3",
            baseline_since: "2025-09-01",
            baseline_until: "2026-08-31",
            baseline_month_count: 12,
            requested_baseline_months: 12,
            excluded_category_ids: url.searchParams.getAll("exclude_category_id"),
            summary: {
              current_monthly: {
                eur: { amount: "100.00", complete: true },
                dkk: { amount: "750.00", complete: true },
              },
              current_ex_one_offs_monthly: {
                eur: { amount: "100.00", complete: true },
                dkk: { amount: "750.00", complete: true },
              },
              one_off_impact_monthly: {
                eur: { amount: "0.00", complete: true },
                dkk: { amount: "0.00", complete: true },
              },
              baseline_median: {
                eur: { amount: "90.00", complete: true },
                dkk: { amount: "675.00", complete: true },
              },
              baseline_p25: {
                eur: { amount: "80.00", complete: true },
                dkk: { amount: "600.00", complete: true },
              },
              baseline_p75: {
                eur: { amount: "100.00", complete: true },
                dkk: { amount: "750.00", complete: true },
              },
              delta_monthly: {
                eur: { amount: "10.00", complete: true },
                dkk: { amount: "75.00", complete: true },
              },
              delta_pct: { eur: "11.1", dkk: "11.1" },
            },
            categories: [
              {
                category_id: category.id,
                parent_id: null,
                name: category.name,
                sort_order: 0,
                archived: false,
                transaction_count: 1,
                current_monthly: {
                  eur: { amount: "100.00", complete: true },
                  dkk: { amount: "750.00", complete: true },
                },
                baseline_median: {
                  eur: { amount: "90.00", complete: true },
                  dkk: { amount: "675.00", complete: true },
                },
                baseline_p25: {
                  eur: { amount: "80.00", complete: true },
                  dkk: { amount: "600.00", complete: true },
                },
                baseline_p75: {
                  eur: { amount: "100.00", complete: true },
                  dkk: { amount: "750.00", complete: true },
                },
                delta_monthly: {
                  eur: { amount: "10.00", complete: true },
                  dkk: { amount: "75.00", complete: true },
                },
                delta_pct: { eur: "11.1", dkk: "11.1" },
                status: "normal",
                is_one_off: false,
                top_transaction: null,
                sparkline: [],
                children: [],
              },
            ],
            coverage,
            freshness,
          };
        } else if (url.pathname === "/household/reports/transactions") {
          body = { filters, search: null, items: [], limit: 100, offset: 0, total: 0 };
        } else {
          throw new Error(`Unexpected API route ${url.pathname}`);
        }
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    renderPage("/household/report");
    const categoryButton = await screen.findByRole("button", {
      name: "Synthetic groceries",
    });
    expect(
      screen.getByRole("img", {
        name: "Household income, net expenses and surplus comparison in euros",
      }),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/Previous equal-length period:/)).toHaveLength(3);
    expect(screen.getByRole("switch", { name: "Hide PKV & Beihilfe" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Salary" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Unclassified expenses" })).toBeInTheDocument();
    expect(screen.queryByText("Coverage is partial")).not.toBeInTheDocument();

    // PKV exclusion is passed consistently to summary, categories, and drivers.
    const summary = requests.find((url) => url.pathname === "/household/reports/summary");
    const categoriesReq = requests.find((url) => url.pathname === "/household/reports/categories");
    const driversReq = requests.find((url) => url.pathname === "/household/reports/drivers");
    expect(summary?.searchParams.getAll("exclude_category_id")).toEqual([PKV_CATEGORY_ID]);
    expect(categoriesReq?.searchParams.getAll("exclude_category_id")).toEqual([PKV_CATEGORY_ID]);
    expect(driversReq?.searchParams.getAll("exclude_category_id")).toEqual([PKV_CATEGORY_ID]);

    await user.click(categoryButton);
    await screen.findByText(/matching household bank transactions/i);
    const drilldown = requests.find((url) => url.pathname === "/household/reports/transactions");
    expect(drilldown).toBeDefined();
    expect(drilldown?.searchParams.get("category_id")).toBe(category.id);
    expect(drilldown?.searchParams.getAll("exclude_category_id")).toEqual([PKV_CATEGORY_ID]);
    for (const key of ["since", "until", "granularity"]) {
      expect(drilldown?.searchParams.get(key)).toBe(summary?.searchParams.get(key));
    }
  });

  it("defaults to Last 3 months by month, hides incomplete previous comparison, and switches to Custom via Review period dropdown", async () => {
    const user = userEvent.setup();
    const requests: URL[] = [];
    const zeroAmount = {
      amount: "0.00",
      known_subtotal: "0.00",
      complete: true,
      missing_count: 0,
    };
    const zeroPair = { eur: zeroAmount, dkk: zeroAmount };
    const emptyTotals = {
      income: zeroPair,
      gross_expenses: zeroPair,
      refunds: zeroPair,
      net_expenses: zeroPair,
      surplus: zeroPair,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL) => {
        const url = new URL(input);
        requests.push(url);
        const filters = filtersFromUrl(url);
        let body: unknown;
        if (url.pathname === "/accounts") {
          body = [];
        } else if (url.pathname === "/household/categories") {
          body = [category];
        } else if (url.pathname === "/household/reports/summary") {
          body = {
            filters,
            current: { since: filters.since, until: filters.until, totals },
            // Previous period starts before history_start ("2025-07-01") -> hide comparison.
            previous: { since: "2025-01-01", until: "2025-03-31", totals },
            change: totals,
            points: [
              { period_start: "2026-10-01", period_end: "2026-10-01", totals: emptyTotals },
              { period_start: "2026-10-02", period_end: "2026-10-02", totals },
            ],
            coverage,
            freshness,
          };
        } else if (url.pathname === "/household/reports/categories") {
          body = { filters, categories: [], coverage, freshness };
        } else if (url.pathname === "/household/reports/drivers") {
          body = {
            filters: { ...filters, granularity: "month", category_id: null },
            months_in_window: "3",
            baseline_since: "2025-09-01",
            baseline_until: "2026-08-31",
            baseline_month_count: 12,
            requested_baseline_months: 12,
            excluded_category_ids: [],
            summary: {
              current_monthly: {
                eur: { amount: "0.00", complete: true },
                dkk: { amount: "0.00", complete: true },
              },
              current_ex_one_offs_monthly: {
                eur: { amount: "0.00", complete: true },
                dkk: { amount: "0.00", complete: true },
              },
              one_off_impact_monthly: {
                eur: { amount: "0.00", complete: true },
                dkk: { amount: "0.00", complete: true },
              },
              baseline_median: {
                eur: { amount: "0.00", complete: true },
                dkk: { amount: "0.00", complete: true },
              },
              baseline_p25: {
                eur: { amount: "0.00", complete: true },
                dkk: { amount: "0.00", complete: true },
              },
              baseline_p75: {
                eur: { amount: "0.00", complete: true },
                dkk: { amount: "0.00", complete: true },
              },
              delta_monthly: {
                eur: { amount: "0.00", complete: true },
                dkk: { amount: "0.00", complete: true },
              },
              delta_pct: { eur: null, dkk: null },
            },
            categories: [],
            coverage,
            freshness,
          };
        } else if (url.pathname === "/household/reports/transactions") {
          body = { filters, search: null, items: [], limit: 100, offset: 0, total: 0 };
        } else {
          throw new Error(`Unexpected API route ${url.pathname}`);
        }
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    renderPage("/household/report");

    expect(
      await screen.findByRole("button", { name: "Last 3 months", pressed: true }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Prior equal-length comparison hidden because available history starts 2025-07-01.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Previous equal-length period:/)).not.toBeInTheDocument();

    const summary = requests.find((url) => url.pathname === "/household/reports/summary");
    expect(summary?.searchParams.get("granularity")).toBe("month");

    // Compact Review period dropdown shrinks its label so it never overlaps the placeholder
    // and lists only periods with activity (skips empty 2026-10-01).
    const reviewLabel = document.getElementById("household-review-period-label");
    expect(reviewLabel).toHaveAttribute("data-shrink", "true");
    await user.click(screen.getByRole("combobox", { name: "Review period" }));
    expect(screen.queryByRole("option", { name: "2026-10-01" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "2026-10-02" }));

    expect(
      await screen.findByRole("button", { name: "Custom", pressed: true }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("From")).toHaveValue("2026-10-02");
    expect(screen.getByLabelText("To")).toHaveValue("2026-10-02");
  });

  it("serializes repeated account/member filters without comma joins", async () => {
    const fetch = vi.fn(async (_url: URL) => new Response(JSON.stringify({}), { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    await expect(
      fetchHouseholdReportSummary({
        since: "2026-04-01",
        until: "2026-04-30",
        granularity: "month",
        accountIds: ["checking-a", "checking-b"],
        entityIds: ["member-a", "member-b"],
        categoryId: null,
      }),
    ).rejects.toThrow("503");
    const call: unknown = fetch.mock.calls[0]?.[0];
    expect(call).toBeInstanceOf(URL);
    if (!(call instanceof URL)) {
      throw new Error("Expected a URL for the real API request.");
    }
    expect(call.searchParams.getAll("account_id")).toEqual(["checking-a", "checking-b"]);
    expect(call.searchParams.getAll("entity_id")).toEqual(["member-a", "member-b"]);
    expect(call.searchParams.has("category_id")).toBe(false);
  });

  it("shows missing report APIs as errors rather than synthesized dashboard totals", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL) =>
        input.pathname === "/accounts" || input.pathname === "/household/categories"
          ? new Response("[]", { status: 200 })
          : new Response(JSON.stringify({ detail: "Household reports unavailable" }), {
              status: 503,
            }),
      ),
    );
    renderPage("/household/report");
    expect(await screen.findByText(/Household reports unavailable/)).toBeInTheDocument();
    expect(screen.queryByText("Income, expenses and surplus")).not.toBeInTheDocument();
  });

  it("loads local merchant-reference data and links explicit provenance to a selected merchant", async () => {
    const user = userEvent.setup();
    const requests: Array<{ readonly url: URL; readonly init: RequestInit | undefined }> = [];
    const referenceMerchant = {
      archived: false,
      confirmed: true,
      id: "merchant-1",
      identity_kind: "stable",
      name: "Synthetic Grocer",
      reference_key: null,
      reference_source: null,
      reference_version: null,
      revision: 2,
      rule_version: 1,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL, init?: RequestInit) => {
        const url = new URL(input);
        requests.push({ url, init });
        if (url.pathname === "/household/merchants") {
          return new Response(JSON.stringify([referenceMerchant]), { status: 200 });
        }
        if (url.pathname === "/household/aliases") {
          return new Response("[]", { status: 200 });
        }
        if (url.pathname === "/vendors/reference-index/status") {
          return new Response(
            JSON.stringify({
              active_generation_id: "d84e0be0-cf77-4c80-9154-f7a8b53c2e75",
              attribution: "Name Suggestion Index",
              attribution_url: "https://example.invalid/attribution",
              candidate_integrity: null,
              candidate_version: null,
              checksum_sha256: "synthetic-sha256",
              error_code: null,
              error_message: null,
              last_attempt_at: null,
              last_checked_at: "2026-10-03T09:00:00Z",
              last_success_at: "2026-10-02T09:00:00Z",
              license: "BSD-3-Clause",
              package_integrity: null,
              record_count: 42,
              snapshot_completed_at: "2026-10-02T09:05:00Z",
              snapshot_started_at: "2026-10-02T09:00:00Z",
              source_generated_at: "2026-10-01T09:00:00Z",
              source_id: "name-suggestion-index",
              source_url: "https://example.invalid/source",
              source_version: "synthetic-v1",
              status: "current",
            }),
            { status: 200 },
          );
        }
        if (url.pathname === "/vendors/reference-index/search") {
          return new Response(
            JSON.stringify({
              limit: 20,
              match_status: "unique",
              matches: [
                {
                  aliases: ["Synthetic Grocers"],
                  category_path: "shop/supermarket",
                  label: "Synthetic Grocer",
                  license: "BSD-3-Clause",
                  match_kind: "exact_alias",
                  source_entity_id: "nsi-entity-42",
                  source_url: "https://example.invalid/entity/42",
                  source_version: "synthetic-v1",
                  wikidata_id: null,
                },
              ],
              source_status: "current",
              source_version: "synthetic-v1",
              truncated: false,
            }),
            { status: 200 },
          );
        }
        if (url.pathname === "/household/merchants/merchant-1" && init?.method === "PATCH") {
          return new Response(
            JSON.stringify({
              ...referenceMerchant,
              reference_key: "nsi-entity-42",
              reference_source: "name-suggestion-index",
              reference_version: "synthetic-v1",
              revision: 3,
            }),
            { status: 200 },
          );
        }
        throw new Error(`Unexpected API route ${url.pathname}`);
      }),
    );

    renderPage("/household/merchants");
    expect(await screen.findByText(/version synthetic-v1/)).toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "Merchant" }));
    await user.click(await screen.findByRole("option", { name: "Synthetic Grocer" }));
    await user.type(screen.getByRole("textbox", { name: "Merchant name or alias" }), "Synthetic");
    await user.click(screen.getByRole("button", { name: "Search index" }));
    await user.click(
      await screen.findByRole("button", { name: "Link reference Synthetic Grocer" }),
    );

    const search = requests.find(({ url }) => url.pathname === "/vendors/reference-index/search");
    expect(search?.url.searchParams.get("q")).toBe("Synthetic");
    expect(search?.url.searchParams.get("limit")).toBe("20");
    const update = requests.find(
      ({ url, init }) =>
        url.pathname === "/household/merchants/merchant-1" && init?.method === "PATCH",
    );
    expect(update).toBeDefined();
    expect(JSON.parse(String(update?.init?.body))).toMatchObject({
      expected_revision: 2,
      reference_key: "nsi-entity-42",
      reference_source: "name-suggestion-index",
      reference_version: "synthetic-v1",
    });
  });

  it("shows reference-index API failures without inventing source status or matches", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL) => {
        const url = new URL(input);
        if (url.pathname === "/household/merchants" || url.pathname === "/household/aliases") {
          return new Response("[]", { status: 200 });
        }
        if (url.pathname === "/vendors/reference-index/status") {
          return new Response(JSON.stringify({ detail: "Reference status unavailable" }), {
            status: 503,
          });
        }
        if (url.pathname === "/vendors/reference-index/search") {
          return new Response(JSON.stringify({ detail: "Reference search unavailable" }), {
            status: 503,
          });
        }
        throw new Error(`Unexpected API route ${url.pathname}`);
      }),
    );

    renderPage("/household/merchants");
    expect(await screen.findByText(/Reference status unavailable/)).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Merchant name or alias" }), "Synthetic");
    await user.click(screen.getByRole("button", { name: "Search index" }));
    expect(await screen.findByText(/Reference search unavailable/)).toBeInTheDocument();
    expect(screen.queryByText("no match")).not.toBeInTheDocument();
  });

  it("preserves incomplete currency subtotal and rejects contradictory completeness", () => {
    expect(
      reportCurrencyView({
        amount: null,
        known_subtotal: "42.30",
        complete: false,
        missing_count: 1,
      }),
    ).toEqual({ amount: null, knownSubtotal: "42.30", complete: false });
    expect(() =>
      reportCurrencyView({
        amount: null,
        known_subtotal: "42.30",
        complete: true,
        missing_count: 1,
      }),
    ).toThrow("completeness");
  });
});
