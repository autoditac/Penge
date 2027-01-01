import { describe, expect, it } from "vitest";

import { ToolDataError } from "../src/errors.js";
import {
  queryHouseholdMerchantsTool,
  type HouseholdMerchantsQueryRunner,
} from "../src/tools/queryHouseholdMerchants.js";

const CTX = { serverName: "test", serverVersion: "test" };
const NOW = new Date("2026-10-04T08:00:00.000Z");
const CAT_SUBS = "33333333-3333-4333-8333-333333333333";
const CAT_PKV = "44444444-4444-4444-8444-444444444444";
const MERCHANT_A = "55555555-5555-4555-8555-555555555555";
const MERCHANT_B = "66666666-6666-4666-8666-666666666666";
const ACCOUNT_ID = "77777777-7777-4777-8777-777777777777";

interface FakeOptions {
  categoryRows?: Array<Record<string, unknown>>;
  merchantRows?: Array<Record<string, unknown>>;
  validAccountCount?: number;
}

class FakeRunner implements HouseholdMerchantsQueryRunner {
  readonly calls: Array<{ sql: string; params: ReadonlyArray<unknown> }> = [];

  constructor(private readonly opts: FakeOptions) {}

  async query<R extends Record<string, unknown>>(
    sql: string,
    params: ReadonlyArray<unknown>,
  ): Promise<{ rows: R[] }> {
    this.calls.push({ sql, params });
    if (sql.includes("FROM public.account")) {
      return { rows: [{ count: this.opts.validAccountCount ?? 0 } as R] };
    }
    if (sql.includes("FROM analytics_staging.stg_raw__household_category")) {
      if (sql.includes("WITH RECURSIVE")) {
        return { rows: (this.opts.merchantRows ?? []) as R[] };
      }
      return { rows: (this.opts.categoryRows ?? []) as R[] };
    }
    return { rows: (this.opts.merchantRows ?? []) as R[] };
  }
}

function merchantRow(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    merchant_id: MERCHANT_A,
    merchant_label: "Synthetic Cloud",
    transaction_count: 12,
    active_month_keys: [
      "2026-01",
      "2026-02",
      "2026-03",
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
      "2026-11",
      "2026-12",
    ],
    first_date: "2026-01-15",
    last_date: "2026-12-15",
    gross_expenses_eur: "120.00000000",
    gross_expenses_dkk: "895.20000000",
    missing_gross_eur: 0,
    missing_gross_dkk: 0,
    refunds_eur: "10.00000000",
    refunds_dkk: "74.60000000",
    missing_refund_eur: 0,
    missing_refund_dkk: 0,
    income_eur: "0",
    income_dkk: "0",
    missing_income_eur: 0,
    missing_income_dkk: 0,
    ...overrides,
  };
}

describe("query_household_merchants", () => {
  it("resolves category_name case-insensitively and computes exact EUR/DKK totals and shares", async () => {
    const runner = new FakeRunner({
      categoryRows: [{ category_id: CAT_SUBS, name: "Subscriptions", kind: "expense" }],
      merchantRows: [
        merchantRow({
          merchant_id: MERCHANT_A,
          merchant_label: "Alpha Stream",
          transaction_count: 12,
          gross_expenses_eur: "300.00000000",
          gross_expenses_dkk: "2238.00000000",
          refunds_eur: "0",
          refunds_dkk: "0",
        }),
        merchantRow({
          merchant_id: MERCHANT_B,
          merchant_label: "Beta News",
          transaction_count: 4,
          active_month_keys: ["2026-01", "2026-02", "2026-03", "2026-04"],
          gross_expenses_eur: "120.00000000",
          gross_expenses_dkk: "895.20000000",
          refunds_eur: "20.00000000",
          refunds_dkk: "149.20000000",
        }),
      ],
    });
    const tool = queryHouseholdMerchantsTool({ runner, now: () => NOW });
    const parsedInput = tool.inputSchema.parse({
      date_range: { from: "2026-01-01", to: "2026-12-31" },
      category_name: "subscriptions",
    });
    const out = await tool.handler(parsedInput, CTX);
    tool.outputSchema.parse(out);

    expect(out.generated_at).toBe("2026-10-04T08:00:00.000Z");
    expect(out.resolved_category).toEqual({
      category_id: CAT_SUBS,
      name: "Subscriptions",
      kind: "expense",
    });
    expect(out.total_merchants).toBe(2);
    expect(out.truncated).toBe(false);
    expect(out.totals.gross_expenses.eur.amount).toBe("420");
    expect(out.totals.refunds.eur.amount).toBe("20");
    expect(out.totals.net_expenses.eur.amount).toBe("400");
    expect(out.totals.net_expenses.dkk.amount).toBe("2984");
    expect(out.merchants[0]).toMatchObject({
      merchant_label: "Alpha Stream",
      share_of_net_expenses_pct: "75.0",
    });
    expect(out.merchants[1]).toMatchObject({
      merchant_label: "Beta News",
      share_of_net_expenses_pct: "25.0",
    });
    expect(runner.calls.at(-1)?.params[2]).toBe(CAT_SUBS);
  });

  it("rejects providing both category_id and category_name", () => {
    const tool = queryHouseholdMerchantsTool({ runner: new FakeRunner({}) });
    expect(() =>
      tool.inputSchema.parse({
        date_range: { from: "2026-01-01", to: "2026-12-31" },
        category_id: CAT_SUBS,
        category_name: "Subscriptions",
      }),
    ).toThrow(/not both/);
  });

  it("throws ToolDataError for unknown or ambiguous category_name and non-checking accounts", async () => {
    const unknownTool = queryHouseholdMerchantsTool({
      runner: new FakeRunner({ categoryRows: [] }),
    });
    await expect(
      unknownTool.handler(
        unknownTool.inputSchema.parse({
          date_range: { from: "2026-01-01", to: "2026-12-31" },
          category_name: "DoesNotExist",
        }),
        CTX,
      ),
    ).rejects.toThrow(ToolDataError);

    const ambiguousTool = queryHouseholdMerchantsTool({
      runner: new FakeRunner({
        categoryRows: [
          { category_id: CAT_SUBS, name: "Other", kind: "expense" },
          { category_id: CAT_PKV, name: "Other", kind: "income" },
        ],
      }),
    });
    await expect(
      ambiguousTool.handler(
        ambiguousTool.inputSchema.parse({
          date_range: { from: "2026-01-01", to: "2026-12-31" },
          category_name: "Other",
        }),
        CTX,
      ),
    ).rejects.toThrow(/ambiguous/);

    const badAccountTool = queryHouseholdMerchantsTool({
      runner: new FakeRunner({ validAccountCount: 0 }),
    });
    await expect(
      badAccountTool.handler(
        badAccountTool.inputSchema.parse({
          date_range: { from: "2026-01-01", to: "2026-12-31" },
          account_ids: [ACCOUNT_ID],
        }),
        CTX,
      ),
    ).rejects.toThrow(/eligible checking accounts/);
  });

  it("redacts sensitive identifiers, merges identical post-redaction rows, and preserves missing FX", async () => {
    const runner = new FakeRunner({
      merchantRows: [
        merchantRow({
          merchant_id: null,
          merchant_label: "Vendor DE89370400440532013000",
          transaction_count: 1,
          active_month_keys: ["2026-02"],
          first_date: "2026-02-01",
          last_date: "2026-02-01",
          gross_expenses_eur: "10",
          gross_expenses_dkk: "74.6",
          refunds_eur: "0",
          refunds_dkk: "0",
        }),
        merchantRow({
          merchant_id: null,
          merchant_label: "Vendor DE44500105175407324931",
          transaction_count: 2,
          active_month_keys: ["2026-03", "2026-04"],
          first_date: "2026-03-01",
          last_date: "2026-04-01",
          gross_expenses_eur: "20",
          gross_expenses_dkk: "149.2",
          missing_gross_eur: 1,
          refunds_eur: "0",
          refunds_dkk: "0",
        }),
      ],
    });
    const tool = queryHouseholdMerchantsTool({ runner, now: () => NOW });
    const out = await tool.handler(
      tool.inputSchema.parse({
        date_range: { from: "2026-01-01", to: "2026-12-31" },
        exclude_category_ids: [CAT_PKV],
      }),
      CTX,
    );
    tool.outputSchema.parse(out);

    expect(out.total_merchants).toBe(1);
    expect(out.merchants[0]?.merchant_label).toBe("Vendor [REDACTED]");
    expect(out.merchants[0]?.transaction_count).toBe(3);
    expect(out.merchants[0]?.active_months).toBe(3);
    expect(out.merchants[0]?.first_date).toBe("2026-02-01");
    expect(out.merchants[0]?.last_date).toBe("2026-04-01");
    expect(out.merchants[0]?.gross_expenses.eur).toEqual({
      amount: null,
      known_subtotal: "30",
      complete: false,
      missing_count: 1,
    });
    expect(out.merchants[0]?.share_of_net_expenses_pct).toBeNull();
    expect(runner.calls.at(-1)?.params[3]).toEqual([CAT_PKV]);
    expect(runner.calls.at(-1)?.sql).toContain("::numeric(24, 8)::text");
    expect(runner.calls.at(-1)?.sql).not.toContain("left(NULLIF(trim(f.description)");
    expect(runner.calls.at(-1)?.sql).toContain(
      "bool_and(NULLIF(trim(pd.merchant_name), '') IS NOT NULL)",
    );
  });

  it("rounds negative refund-heavy shares symmetrically by magnitude and redacts long descriptions", async () => {
    const longPrefix = "x".repeat(78);
    const runner = new FakeRunner({
      merchantRows: [
        merchantRow({
          merchant_id: MERCHANT_A,
          merchant_label: "Main Expense",
          transaction_count: 1,
          active_month_keys: ["2026-01"],
          gross_expenses_eur: "1100.00000000",
          gross_expenses_dkk: "8206.00000000",
          refunds_eur: "0",
          refunds_dkk: "0",
        }),
        merchantRow({
          merchant_id: null,
          merchant_label: `${longPrefix} DE89370400440532013000`,
          transaction_count: 1,
          active_month_keys: ["2026-02"],
          gross_expenses_eur: "0",
          gross_expenses_dkk: "0",
          refunds_eur: "100.00000000",
          refunds_dkk: "746.00000000",
        }),
      ],
    });
    const tool = queryHouseholdMerchantsTool({ runner, now: () => NOW });
    const out = await tool.handler(
      tool.inputSchema.parse({
        date_range: { from: "2026-01-01", to: "2026-12-31" },
      }),
      CTX,
    );
    tool.outputSchema.parse(out);

    expect(out.totals.net_expenses.eur.amount).toBe("1000");
    const refundMerchant = out.merchants[1];
    expect(refundMerchant?.share_of_net_expenses_pct).toBe("-10.0");
    expect(refundMerchant?.merchant_label).toContain("[REDACTED]");
    expect(refundMerchant?.merchant_label).not.toContain("DE8937");
  });

  it("supports sort_by modes and sets truncated when limit cuts off merchants", async () => {
    const runner = new FakeRunner({
      merchantRows: [
        merchantRow({
          merchant_id: MERCHANT_A,
          merchant_label: "Small Frequent",
          transaction_count: 20,
          gross_expenses_eur: "50",
          gross_expenses_dkk: "373",
          refunds_eur: "0",
          refunds_dkk: "0",
        }),
        merchantRow({
          merchant_id: MERCHANT_B,
          merchant_label: "Large Rare",
          transaction_count: 1,
          gross_expenses_eur: "500",
          gross_expenses_dkk: "3730",
          refunds_eur: "0",
          refunds_dkk: "0",
        }),
      ],
    });
    const tool = queryHouseholdMerchantsTool({ runner, now: () => NOW });
    const out = await tool.handler(
      tool.inputSchema.parse({
        date_range: { from: "2026-01-01", to: "2026-12-31" },
        sort_by: "transaction_count_desc",
        limit: 1,
      }),
      CTX,
    );
    tool.outputSchema.parse(out);

    expect(out.total_merchants).toBe(2);
    expect(out.truncated).toBe(true);
    expect(out.merchants).toHaveLength(1);
    expect(out.merchants[0]?.merchant_label).toBe("Small Frequent");
  });
});
