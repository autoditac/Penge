import { describe, expect, it } from "vitest";

import { ToolDataError } from "../src/errors.js";
import { getHouseholdMerchantSummaryTool } from "../src/tools/getHouseholdMerchantSummary.js";
import { getHouseholdRuleSummaryTool } from "../src/tools/getHouseholdRuleSummary.js";
import { getHouseholdTaxonomySummaryTool } from "../src/tools/getHouseholdTaxonomySummary.js";
import { getHouseholdTransactionDetailTool } from "../src/tools/getHouseholdTransactionDetail.js";
import { getMerchantReferenceStatusTool } from "../src/tools/getMerchantReferenceStatus.js";
import { getSourceCoverageTool } from "../src/tools/getSourceCoverage.js";
import { searchHouseholdTransactionsTool } from "../src/tools/searchHouseholdTransactions.js";
import { searchMerchantReferenceTool } from "../src/tools/searchMerchantReference.js";

const NOW = new Date("2026-10-04T08:00:00.000Z");
const CTX = { serverName: "test", serverVersion: "test" };
const TX = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "22222222-2222-4222-8222-222222222222";
const CATEGORY = "33333333-3333-4333-8333-333333333333";
const MERCHANT = "44444444-4444-4444-8444-444444444444";
const AUDIT = "66666666-6666-4666-8666-666666666666";
const DETAIL = "77777777-7777-4777-8777-777777777777";
const RULE = "88888888-8888-4888-8888-888888888888";
const GENERATION = "99999999-9999-4999-8999-999999999999";
const REFERENCE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function fixedRows(rows: Array<Record<string, unknown>>) {
  return {
    async query() {
      return { rows };
    },
  };
}

describe("source coverage tools", () => {
  it("rejects duplicate source IDs", () => {
    const tool = getSourceCoverageTool({ runner: fixedRows([]), now: () => NOW });
    expect(() => tool.inputSchema.parse({ source_ids: ["ecb_fx", "ecb_fx"] })).toThrow(/unique/);
  });

  it("does not claim complete coverage for an empty source selection", async () => {
    const tool = getSourceCoverageTool({ runner: fixedRows([]), now: () => NOW });
    const out = await tool.handler({ source_ids: [] }, CTX);
    tool.outputSchema.parse(out);
    expect(out.sources).toEqual([]);
    expect(out.complete).toBe(false);
  });

  it("scopes NSI coverage observations to the NSI generation source", async () => {
    let coverageSql = "";
    const tool = getSourceCoverageTool({
      runner: {
        async query(sql) {
          coverageSql = sql;
          return { rows: [] };
        },
      },
      now: () => NOW,
    });
    await tool.handler({ source_ids: ["nsi_merchant_reference"] }, CTX);
    expect(coverageSql).toContain("source_id = 'name-suggestion-index'");
  });

  it("reports stale and missing evidence without claiming completeness", async () => {
    const tool = getSourceCoverageTool({
      runner: fixedRows([
        {
          source_id: "ecb_fx",
          account_count: 0,
          transaction_count: 0,
          holding_count: 0,
          evidence_count: 12,
          inaccessible_evidence_count: 0,
          latest_observed_at: "2026-09-20T00:00:00.000Z",
        },
        {
          source_id: "paypal",
          account_count: 0,
          transaction_count: 0,
          holding_count: 0,
          evidence_count: 0,
          inaccessible_evidence_count: 0,
          latest_observed_at: null,
        },
      ]),
      now: () => NOW,
    });
    const out = await tool.handler({ source_ids: ["ecb_fx", "paypal"] }, CTX);
    tool.outputSchema.parse(out);
    expect(out.sources[0]?.coverage.freshness).toBe("stale");
    expect(out.sources[0]?.coverage.completeness).toBe("complete");
    expect(out.sources[1]?.coverage.freshness).toBe("unknown");
    expect(out.sources[1]?.coverage.completeness).toBe("missing");
    expect(out.tool_allowlist).toContain("query_net_worth");
    expect(out.complete).toBe(false);
  });

  it("maps observed manual provider data to manual_facts", async () => {
    const tool = getSourceCoverageTool({
      runner: fixedRows([
        {
          source_id: "manual_facts",
          account_count: 2,
          transaction_count: 0,
          holding_count: 2,
          evidence_count: 2,
          inaccessible_evidence_count: 0,
          latest_observed_at: "2026-10-01T00:00:00.000Z",
        },
      ]),
      now: () => NOW,
    });
    const out = await tool.handler({ source_ids: ["manual_facts"] }, CTX);
    expect(out.sources[0]?.coverage.completeness).toBe("complete");
    expect(out.sources[0]?.coverage.freshness).toBe("fresh");
  });

  it("does not report bank coverage complete without balance observations", async () => {
    const tool = getSourceCoverageTool({
      runner: fixedRows([
        {
          source_id: "gls",
          account_count: 1,
          transaction_count: 1,
          holding_count: 0,
          evidence_count: 1,
          inaccessible_evidence_count: 0,
          latest_observed_at: null,
        },
      ]),
      now: () => NOW,
    });
    const out = await tool.handler({ source_ids: ["gls"] }, CTX);
    expect(out.sources[0]?.coverage).toMatchObject({
      completeness: "partial",
      freshness: "unknown",
    });
    expect(out.complete).toBe(false);
  });

  it("reports unavailable materialized balance evidence as partial", async () => {
    const tool = getSourceCoverageTool({
      runner: fixedRows([
        {
          source_id: "gls",
          account_count: 1,
          transaction_count: 1,
          holding_count: 1,
          evidence_count: 2,
          inaccessible_evidence_count: 1,
          latest_observed_at: null,
        },
      ]),
      now: () => NOW,
    });
    const out = await tool.handler({ source_ids: ["gls"] }, CTX);
    expect(out.sources[0]?.coverage).toMatchObject({
      completeness: "partial",
      freshness: "unknown",
    });
    expect(out.complete).toBe(false);
  });

  it("rejects an unsafe configured mart identifier", () => {
    expect(() =>
      getSourceCoverageTool({
        runner: fixedRows([]),
        martTable: "analytics_marts.mart_net_worth_daily; DROP TABLE account",
      }),
    ).toThrow(ToolDataError);
  });

  it.each([
    {
      source_id: "gls" as const,
      account_count: 1,
      transaction_count: 0,
      holding_count: 0,
      evidence_count: 0,
      expected: "partial",
    },
    {
      source_id: "nordnet" as const,
      account_count: 1,
      transaction_count: 0,
      holding_count: 1,
      evidence_count: 1,
      expected: "partial",
    },
    {
      source_id: "manual_facts" as const,
      account_count: 1,
      transaction_count: 0,
      holding_count: 0,
      evidence_count: 0,
      expected: "partial",
    },
    {
      source_id: "household_classification" as const,
      account_count: 0,
      transaction_count: 2,
      holding_count: 0,
      evidence_count: 0,
      expected: "partial",
    },
    {
      source_id: "household_classification" as const,
      account_count: 0,
      transaction_count: 2,
      holding_count: 0,
      evidence_count: 2,
      expected: "complete",
    },
  ])("marks $source_id evidence as $expected", async (row) => {
    const { expected, ...observation } = row;
    const tool = getSourceCoverageTool({
      runner: fixedRows([
        {
          ...observation,
          inaccessible_evidence_count: 0,
          latest_observed_at: "2026-10-01T00:00:00.000Z",
        },
      ]),
      now: () => NOW,
    });
    const out = await tool.handler({ source_ids: [row.source_id] }, CTX);
    expect(out.sources[0]?.coverage.completeness).toBe(expected);
  });

  it("derives Enable Banking coverage from its weakest constituent bank", async () => {
    const observed = (
      source_id: string,
      transactions: number,
      holdings: number,
      latest: string | null,
    ) => ({
      source_id,
      account_count: 1,
      transaction_count: transactions,
      holding_count: holdings,
      evidence_count: transactions + holdings,
      inaccessible_evidence_count: 0,
      latest_observed_at: latest,
    });
    const params: ReadonlyArray<unknown>[] = [];
    const rows = [
      observed("gls", 4, 1, "2026-10-01T00:00:00.000Z"),
      observed("ebank", 2, 1, "2026-09-30T00:00:00.000Z"),
      observed("lunar", 0, 0, null),
    ];
    const tool = getSourceCoverageTool({
      runner: {
        async query(_sql, values) {
          params.push(values);
          return { rows };
        },
      },
      now: () => NOW,
    });
    const out = await tool.handler({ source_ids: ["enable_banking"] }, CTX);
    expect(params[0]?.[1]).toEqual(["gls", "ebank", "lunar"]);
    expect(out.sources.map((source) => source.id)).toEqual(["enable_banking"]);
    expect(out.sources[0]?.coverage).toMatchObject({
      completeness: "partial",
      freshness: "unknown",
      latest_observed_at: null,
      account_count: 3,
      transaction_count: 6,
      holding_count: 2,
      evidence_count: 8,
    });
    expect(out.complete).toBe(false);

    rows[2] = observed("lunar", 1, 1, "2026-09-29T00:00:00.000Z");
    const complete = await tool.handler({ source_ids: ["enable_banking"] }, CTX);
    expect(complete.sources[0]?.coverage).toMatchObject({
      completeness: "complete",
      latest_observed_at: "2026-09-29T00:00:00.000Z",
      transaction_count: 7,
      holding_count: 3,
      evidence_count: 10,
    });
  });

  it.each([
    { count: 2, inaccessible: 2, latest: null, completeness: "partial", freshness: "unknown" },
    {
      count: 2,
      inaccessible: 1,
      latest: "2026-09-01T00:00:00.000Z",
      completeness: "partial",
      freshness: "stale",
    },
    {
      count: 2,
      inaccessible: 0,
      latest: "2026-10-01T00:00:00.000Z",
      completeness: "complete",
      freshness: "fresh",
    },
  ])("uses PayPal accessibility for completeness and freshness", async (observation) => {
    const tool = getSourceCoverageTool({
      runner: fixedRows([
        {
          source_id: "paypal",
          account_count: 0,
          transaction_count: 0,
          holding_count: 0,
          evidence_count: observation.count,
          inaccessible_evidence_count: observation.inaccessible,
          latest_observed_at: observation.latest,
        },
      ]),
      now: () => NOW,
    });
    const out = await tool.handler({ source_ids: ["paypal"] }, CTX);
    tool.outputSchema.parse(out);
    expect(out.sources[0]?.coverage).toMatchObject({
      evidence_count: observation.count,
      completeness: observation.completeness,
      freshness: observation.freshness,
      latest_observed_at: observation.latest,
    });
    expect(out.complete).toBe(observation.completeness === "complete");
    expect(out.sources[0]?.coverage).not.toHaveProperty("inaccessible_evidence_count");
  });

  it("rejects future observations instead of treating them as fresh", async () => {
    const tool = getSourceCoverageTool({
      runner: fixedRows([
        {
          source_id: "ecb_fx",
          account_count: 0,
          transaction_count: 0,
          holding_count: 0,
          evidence_count: 1,
          inaccessible_evidence_count: 0,
          latest_observed_at: "2026-10-05T00:00:00.000Z",
        },
      ]),
      now: () => NOW,
    });
    await expect(tool.handler({ source_ids: ["ecb_fx"] }, CTX)).rejects.toBeInstanceOf(
      ToolDataError,
    );
  });

  it("returns bounded transaction rows from the query runner", async () => {
    const tool = searchHouseholdTransactionsTool({
      runner: fixedRows([
        {
          stable_id: TX,
          source: "gls",
          account_id: ACCOUNT,
          transaction_date: "2026-06-02",
          description: "Synthetic grocery",
          counterparty: "Synthetic Market",
          amount: "-125.4000",
          currency: "EUR",
          treatment: "expense",
          review_state: "classified",
          provenance: "manual",
          default_source: null,
          revision: 1,
          merchant_id: MERCHANT,
          allocation_count: 1,
          audit_id: AUDIT,
          audit_action: "create",
          audit_created_at: "2026-06-03T00:00:00.000Z",
          total_count: 1,
        },
      ]),
      now: () => NOW,
    });

    const out = await tool.handler(
      {
        date_range: { from: "2026-06-01", to: "2026-06-30" },
        limit: 10,
        offset: 0,
      },
      CTX,
    );
    tool.outputSchema.parse(out);
    expect(out.total).toBe(1);
    expect(out.items[0]?.classification?.allocation_count).toBe(1);
    expect(out.items[0]?.classification?.default_source).toBeNull();
  });

  it("keeps transaction totals when the requested page is empty", async () => {
    const tool = searchHouseholdTransactionsTool({
      runner: {
        async query(sql: string) {
          return sql.includes("SELECT count(*)::int AS total_count")
            ? { rows: [{ total_count: 7 }] }
            : { rows: [] };
        },
      },
      now: () => NOW,
    });
    const out = await tool.handler(
      {
        date_range: { from: "2026-06-01", to: "2026-06-30" },
        limit: 10,
        offset: 100,
      },
      CTX,
    );
    expect(out.total).toBe(7);
    expect(out.items).toEqual([]);
  });

  it("redacts identifiers embedded in transaction free text", async () => {
    const tool = searchHouseholdTransactionsTool({
      runner: fixedRows([
        {
          stable_id: TX,
          source: "gls",
          account_id: ACCOUNT,
          transaction_date: "2026-06-02",
          description: "Transfer to DE89370400440532013000",
          counterparty: "Customer 123456789",
          amount: "-1.0000",
          currency: "EUR",
          treatment: null,
          review_state: null,
          provenance: null,
          default_source: null,
          revision: null,
          merchant_id: null,
          allocation_count: 0,
          audit_id: null,
          audit_action: null,
          audit_created_at: null,
          total_count: 1,
        },
      ]),
      now: () => NOW,
    });
    const out = await tool.handler(
      {
        date_range: { from: "2026-06-01", to: "2026-06-30" },
        limit: 10,
        offset: 0,
      },
      CTX,
    );
    expect(out.items[0]?.description).toBe("Transfer to [REDACTED]");
    expect(out.items[0]?.counterparty).toBe("Customer [REDACTED]");
  });

  it("redacts identifiers that occur after the SQL text prefix", async () => {
    const prefix = "x".repeat(220);
    const tool = searchHouseholdTransactionsTool({
      runner: fixedRows([
        {
          stable_id: TX,
          source: "gls",
          account_id: ACCOUNT,
          transaction_date: "2026-06-02",
          description: `${prefix} DE89370400440532013000`,
          counterparty: null,
          amount: "-1.0000",
          currency: "EUR",
          treatment: null,
          review_state: null,
          provenance: null,
          default_source: null,
          revision: null,
          merchant_id: null,
          allocation_count: 0,
          audit_id: null,
          audit_action: null,
          audit_created_at: null,
          total_count: 1,
        },
      ]),
      now: () => NOW,
    });
    const out = await tool.handler(
      {
        date_range: { from: "2026-06-01", to: "2026-06-30" },
        limit: 10,
        offset: 0,
      },
      CTX,
    );
    expect(out.items[0]?.description).toContain("[REDACTED]");
    expect(out.items[0]?.description).not.toContain("DE89370400440532013000");
  });

  it("returns exact allocations and PayPal as enrichment-only detail", async () => {
    let usedSnapshot = false;
    let allocationSql = "";
    let transactionSql = "";
    const runner = {
      async query(sql: string) {
        if (sql.includes("FROM transaction AS t")) {
          transactionSql = sql;
          return {
            rows: [
              {
                stable_id: TX,
                source: "gls",
                account_id: ACCOUNT,
                booked_at: "2026-06-02T10:00:00.000Z",
                value_date: "2026-06-02",
                kind: "card",
                amount: "-125.4000",
                fee: "0.0000",
                tax: "0.0000",
                currency: "EUR",
                description: `${"x".repeat(220)} DE89370400440532013000`,
                counterparty: `${"x".repeat(220)} 123456789`,
                treatment: "expense",
                review_state: "classified",
                merchant_id: MERCHANT,
                merchant_name: `${"x".repeat(180)} 123456789`,
                identity_confirmed: true,
                provenance: "manual",
                default_source: null,
                rule_id: null,
                revision: 2,
                explanation: "Synthetic manual classification for 123456789",
              },
            ],
          };
        }
        if (sql.includes("FROM household_allocation AS x")) {
          allocationSql = sql;
          return {
            rows: [
              {
                category_id: CATEGORY,
                category_name: "Groceries 123456789",
                category_kind: "expense",
                amount: "-125.4000",
                currency: "EUR",
                allocation_total: "-125.4000",
              },
            ],
          };
        }
        if (sql.includes("FROM household_audit")) {
          return {
            rows: [
              {
                audit_id: AUDIT,
                subject_type: "classification",
                action: "update",
                created_at: "2026-06-03T00:00:00.000Z",
              },
            ],
          };
        }
        return {
          rows: [
            {
              detail_id: DETAIL,
              occurred_at: "2026-06-02T09:59:00.000Z",
              amount: "-125.4000",
              currency: "EUR",
              merchant_name: `${"x".repeat(220)} DE89370400440532013000`,
              reference: `${"x".repeat(220)} 123456789`,
              event_kind: "purchase",
              detail_revision: 2,
              approved_detail_revision: 2,
              bank_amount: "-125.4000",
            },
          ],
        };
      },
      async readSnapshot<T>(operation: (snapshotRunner: typeof runner) => Promise<T>): Promise<T> {
        usedSnapshot = true;
        return await operation(runner);
      },
    };
    const tool = getHouseholdTransactionDetailTool({ runner, now: () => NOW });
    const out = await tool.handler({ transaction_id: TX }, CTX);
    tool.outputSchema.parse(out);
    expect(out.allocation_total).toBe("-125.4000");
    expect(out.allocations).toHaveLength(1);
    expect(out.linked_paypal).toHaveLength(1);
    expect(out.linked_paypal[0]?.ledger_semantics).toBe("enrichment_only");
    expect(out.ledger_semantics).toBe("single_source_ledger");
    expect(usedSnapshot).toBe(true);
    expect(allocationSql).toMatch(/LIMIT 101/);
    expect(transactionSql).not.toMatch(/left\(t\.(description|counterparty)/);
    expect(out.transaction.description).toContain("[REDACTED]");
    expect(out.transaction.counterparty).toContain("[REDACTED]");
    expect(out.classification?.merchant_name).toContain("[REDACTED]");
    expect(out.transaction.description).not.toContain("DE89370400440532013000");
    expect(out.transaction.counterparty).not.toContain("123456789");
    expect(out.classification?.merchant_name).not.toContain("123456789");
    expect(out.allocations[0]?.category_name).toBe("Groceries [REDACTED]");
    expect(out.classification?.explanation).toBe("Synthetic manual classification for [REDACTED]");
    expect(out.linked_paypal[0]?.merchant_name).toContain("[REDACTED]");
    expect(out.linked_paypal[0]?.reference).toContain("[REDACTED]");
    expect(out.linked_paypal[0]?.merchant_name).not.toContain("DE89370400440532013000");
    expect(out.linked_paypal[0]?.reference).not.toContain("123456789");
  });

  it("fails closed when linked PayPal detail exceeds the response bound", async () => {
    const runner = {
      async query(sql: string) {
        if (sql.includes("FROM transaction AS t")) {
          return {
            rows: [
              {
                stable_id: TX,
                source: "gls",
                account_id: ACCOUNT,
                booked_at: "2026-06-02T10:00:00.000Z",
                value_date: "2026-06-02",
                kind: "card",
                amount: "-125.4000",
                fee: "0.0000",
                tax: "0.0000",
                currency: "EUR",
                description: null,
                counterparty: null,
                treatment: null,
                review_state: null,
                merchant_id: null,
                merchant_name: null,
                identity_confirmed: null,
                provenance: null,
                default_source: null,
                rule_id: null,
                revision: null,
                explanation: null,
              },
            ],
          };
        }
        if (sql.includes("FROM household_payment_detail_link")) {
          return { rows: Array.from({ length: 11 }, () => ({})) };
        }
        return { rows: [] };
      },
      async readSnapshot<T>(operation: (snapshotRunner: typeof runner) => Promise<T>): Promise<T> {
        return await operation(runner);
      },
    };
    const tool = getHouseholdTransactionDetailTool({ runner, now: () => NOW });

    await expect(tool.handler({ transaction_id: TX }, CTX)).rejects.toThrow(
      "more linked PayPal detail",
    );
  });

  it("fails closed rather than returning an incomplete allocation list", async () => {
    const runner = {
      async query(sql: string) {
        return {
          rows: sql.includes("FROM household_allocation AS x")
            ? Array.from({ length: 101 }, () => ({}))
            : [{}],
        };
      },
      async readSnapshot<T>(operation: (snapshotRunner: typeof runner) => Promise<T>): Promise<T> {
        return await operation(runner);
      },
    };
    const tool = getHouseholdTransactionDetailTool({ runner, now: () => NOW });
    await expect(tool.handler({ transaction_id: TX }, CTX)).rejects.toThrow("more allocations");
  });

  it("maps bounded taxonomy, rule, and merchant summary rows", async () => {
    const taxonomy = getHouseholdTaxonomySummaryTool({
      runner: fixedRows([
        {
          category_id: CATEGORY,
          name: "Groceries 123456789",
          kind: "expense",
          parent_id: null,
          sort_order: 1,
          archived: false,
          revision: 1,
          allocation_count: 2,
          classified_transaction_count: 2,
          total_count: 1,
        },
      ]),
      now: () => NOW,
    });
    const taxonomyOut = await taxonomy.handler(
      { include_archived: false, limit: 25, offset: 0 },
      CTX,
    );
    taxonomy.outputSchema.parse(taxonomyOut);

    const rules = getHouseholdRuleSummaryTool({
      runner: fixedRows([
        {
          rule_id: RULE,
          merchant_id: MERCHANT,
          merchant_name: "Synthetic Market 123456789",
          version: 1,
          state: "active",
          category_id: CATEGORY,
          category_name: "Groceries 123456789",
          treatment: "expense",
          explanation: "Synthetic exact alias 123456789",
          created_at: "2026-06-01T00:00:00.000Z",
          total_count: 2,
        },
        {
          rule_id: RULE,
          merchant_id: null,
          merchant_name: null,
          version: 2,
          state: "active",
          category_id: CATEGORY,
          category_name: "Synthetic groceries",
          treatment: "expense",
          explanation: "Two counterparty corrections agree",
          created_at: "2026-06-02T00:00:00.000Z",
          total_count: 2,
        },
      ]),
      now: () => NOW,
    });
    const ruleOut = await rules.handler({ limit: 25, offset: 0 }, CTX);
    rules.outputSchema.parse(ruleOut);

    const merchants = getHouseholdMerchantSummaryTool({
      runner: fixedRows([
        {
          merchant_id: MERCHANT,
          name: "Synthetic Market 123456789",
          identity_kind: "stable",
          confirmed: true,
          archived: false,
          revision: 1,
          rule_version: 1,
          alias_count: 1,
          active_rule_count: 1,
          classified_transaction_count: 2,
          reference_source: "nsi 123456789",
          reference_key: "synthetic-market 123456789",
          reference_version: "fixture-v1 123456789",
          total_count: 1,
        },
      ]),
      now: () => NOW,
    });
    const merchantOut = await merchants.handler(
      { include_archived: false, limit: 25, offset: 0 },
      CTX,
    );
    merchants.outputSchema.parse(merchantOut);
    expect(taxonomyOut.entries).toHaveLength(1);
    expect(ruleOut.rules).toHaveLength(2);
    expect(ruleOut.rules[1]).toMatchObject({ merchant_id: null, merchant_name: null });
    expect(taxonomyOut.entries[0]?.name).toBe("Groceries [REDACTED]");
    expect(ruleOut.rules[0]?.merchant_name).toBe("Synthetic Market [REDACTED]");
    expect(ruleOut.rules[0]?.category_name).toBe("Groceries [REDACTED]");
    expect(ruleOut.rules[0]?.explanation).toBe("Synthetic exact alias [REDACTED]");
    expect(merchantOut.merchants[0]?.name).toBe("Synthetic Market [REDACTED]");
    expect(merchantOut.merchants[0]?.reference).toEqual({
      source: "nsi [REDACTED]",
      key: "synthetic-market [REDACTED]",
      version: "fixture-v1 [REDACTED]",
    });
  });

  it.each([
    {
      name: `${"\u{1F9FE}".repeat(94)} DE89370400440532013000`,
      expected: `${"\u{1F9FE}".repeat(94)} [REDACTED]`,
    },
    {
      name: `${"A".repeat(199)}\u{1F9FE}`,
      expected: "A".repeat(199),
    },
  ])("redacts and bounds Unicode category names after reading the complete value", async (row) => {
    const tool = getHouseholdTaxonomySummaryTool({
      runner: fixedRows([
        {
          category_id: CATEGORY,
          name: row.name,
          kind: "expense",
          parent_id: null,
          sort_order: 1,
          archived: false,
          revision: 1,
          allocation_count: 1,
          classified_transaction_count: 1,
          total_count: 1,
        },
      ]),
      now: () => NOW,
    });
    const out = await tool.handler({ include_archived: false, limit: 25, offset: 0 }, CTX);
    tool.outputSchema.parse(out);
    expect(out.entries[0]?.name).toBe(row.expected);
    expect(out.entries[0]?.name).not.toContain("DE89370400440532013000");
  });

  it("uses the oldest required evidence stream for source freshness", async () => {
    let capturedSql = "";
    const tool = getSourceCoverageTool({
      runner: {
        async query(sql) {
          capturedSql = sql;
          return {
            rows: [
              {
                source_id: "nordnet",
                account_count: 1,
                transaction_count: 1,
                holding_count: 1,
                evidence_count: 2,
                inaccessible_evidence_count: 0,
                latest_observed_at: "2026-08-01T00:00:00.000Z",
              },
            ],
          };
        },
      },
      now: () => NOW,
    });
    const out = await tool.handler({ source_ids: ["nordnet"] }, CTX);
    expect(out.sources[0]?.coverage.freshness).toBe("stale");
    expect(capturedSql).toMatch(
      /least\(transactions\.latest_transaction_at, holdings\.latest_holding_at\)/,
    );
    expect(capturedSql).not.toMatch(/accounts\.latest_account_at|account.*updated_at/i);
  });

  it("keeps summary totals when requested pages are empty", async () => {
    const runner = {
      async query(sql: string) {
        return sql.includes("SELECT count(*)::int AS total_count")
          ? { rows: [{ total_count: 3 }] }
          : { rows: [] };
      },
    };
    const taxonomy = await getHouseholdTaxonomySummaryTool({
      runner,
      now: () => NOW,
    }).handler({ include_archived: false, limit: 25, offset: 100 }, CTX);
    const rules = await getHouseholdRuleSummaryTool({
      runner,
      now: () => NOW,
    }).handler({ limit: 25, offset: 100 }, CTX);
    const merchants = await getHouseholdMerchantSummaryTool({
      runner,
      now: () => NOW,
    }).handler({ include_archived: false, limit: 25, offset: 100 }, CTX);
    const references = await searchMerchantReferenceTool({
      runner,
      now: () => NOW,
    }).handler({ query: "synthetic", limit: 10, offset: 100 }, CTX);
    expect(taxonomy).toMatchObject({ total: 3, entries: [] });
    expect(rules).toMatchObject({ total: 3, rules: [] });
    expect(merchants).toMatchObject({ total: 3, merchants: [] });
    expect(references).toMatchObject({ total: 3, results: [] });
  });

  it("normalizes NSI queries using NFKC, case folding, and whitespace collapse", async () => {
    const params: ReadonlyArray<unknown>[] = [];
    const search = searchMerchantReferenceTool({
      runner: {
        async query(_sql, values) {
          params.push(values);
          return params.length === 1 ? { rows: [{ total_count: 0 }] } : { rows: [] };
        },
      },
      now: () => NOW,
    });
    await search.handler(
      {
        query: "  STRA\u00dfE\u3000MARKT  ",
        category_prefix: " Shop\u3000/ STRA\u00dfE ",
        limit: 10,
        offset: 0,
      },
      CTX,
    );
    // Alias matching uses the Python-folded needle; labels/categories use an
    // unfolded NFKC needle so PostgreSQL lower() applies symmetrically.
    expect(params[0]?.slice(0, 3)).toEqual([
      "strasse markt",
      "Shop / STRA\u00dfE",
      "STRA\u00dfE MARKT",
    ]);
    expect(params[1]?.slice(0, 3)).toEqual(params[0]?.slice(0, 3));
    expect(params[1]?.slice(3)).toEqual([10, 0]);
  });

  it("collapses NSI query whitespace exactly like Python str.split()", async () => {
    const params: ReadonlyArray<unknown>[] = [];
    const search = searchMerchantReferenceTool({
      runner: {
        async query(_sql, values) {
          params.push(values);
          return params.length % 2 === 1 ? { rows: [{ total_count: 0 }] } : { rows: [] };
        },
      },
      now: () => NOW,
    });
    // Goldens from Python: " ".join(unicodedata.normalize("NFKC", v).casefold().split())
    for (const [query, expected] of [
      ["\u001cGRO\u00dfmarkt\u001fNORD\u0085", "grossmarkt nord"],
      ["\u2028Gro\u00dfmarkt\u0085 Nord\u001d", "grossmarkt nord"],
      ["Gro\ufeffmarkt", "gro\ufeffmarkt"],
    ] as const) {
      params.length = 0;
      await search.handler(search.inputSchema.parse({ query }), CTX);
      expect(params[0]?.[0]).toBe(expected);
    }
  });

  it("uses identical alias and label predicates for NSI totals and rows", async () => {
    const statements: string[] = [];
    const search = searchMerchantReferenceTool({
      runner: {
        async query(sql) {
          statements.push(sql);
          return statements.length === 1 ? { rows: [{ total_count: 0 }] } : { rows: [] };
        },
      },
      now: () => NOW,
    });
    await search.handler({ query: "Stra\u00dfe", limit: 10, offset: 0 }, CTX);
    const predicate = (sql: string) => {
      const start = sql.indexOf("AND ($2::text");
      return sql.slice(start, sql.indexOf("\n    )\n", start));
    };
    expect(statements).toHaveLength(2);
    const [count, rows] = statements as [string, string];
    expect(predicate(count)).toContain("position($1 in match_alias.normalized_alias)");
    expect(predicate(count)).toBe(predicate(rows));
    expect(rows).not.toMatch(/lower\(\$1\)/);
  });

  it("uses full Unicode case folding for NSI queries", async () => {
    const params: ReadonlyArray<unknown>[] = [];
    const search = searchMerchantReferenceTool({
      runner: {
        async query(_sql, values) {
          params.push(values);
          return params.length === 1 ? { rows: [{ total_count: 0 }] } : { rows: [] };
        },
      },
      now: () => NOW,
    });
    await search.handler({ query: "ΟΣ", limit: 10, offset: 0 }, CTX);
    expect(params[0]?.[0]).toBe("οσ");
  });

  it("redacts sensitive identifiers in the echoed NSI query", async () => {
    const search = searchMerchantReferenceTool({
      runner: fixedRows([]),
      now: () => NOW,
    });
    const out = await search.handler(
      { query: "DE89370400440532013000", limit: 10, offset: 0 },
      CTX,
    );
    expect(out.query).toBe("[REDACTED]");
  });

  it("rejects NSI search terms without a Unicode letter or number", () => {
    const search = searchMerchantReferenceTool({ runner: fixedRows([]), now: () => NOW });
    expect(() => search.inputSchema.parse({ query: "  ", limit: 10, offset: 0 })).toThrow(
      /Unicode letter or number/,
    );
    expect(() => search.inputSchema.parse({ query: "---", limit: 10, offset: 0 })).toThrow(
      /Unicode letter or number/,
    );
  });

  it("marks abandoned NSI refreshes stale or failed", async () => {
    const base = {
      source_id: "nsi",
      status: "refreshing",
      source_version: "fixture-v1",
      record_count: 1,
      source_generated_at: "2026-10-01T00:00:00.000Z",
      last_checked_at: "2026-10-04T00:00:00.000Z",
      last_attempt_at: "2026-10-04T05:00:00.000Z",
      last_success_at: "2026-10-01T00:00:00.000Z",
      error_code: null,
    };
    const stale = await getMerchantReferenceStatusTool({
      runner: fixedRows([{ ...base, active_generation_id: GENERATION }]),
      now: () => NOW,
    }).handler({ source_id: "nsi" }, CTX);
    const failed = await getMerchantReferenceStatusTool({
      runner: fixedRows([{ ...base, active_generation_id: null }]),
      now: () => NOW,
    }).handler({ source_id: "nsi" }, CTX);
    expect(stale.status).toBe("stale");
    expect(failed.status).toBe("failed");
  });

  it("counts only the merchant's current active rule version", async () => {
    let merchantSql = "";
    const tool = getHouseholdMerchantSummaryTool({
      runner: {
        async query(sql) {
          merchantSql = sql;
          return { rows: [] };
        },
      },
      now: () => NOW,
    });
    await tool.handler({ include_archived: false, limit: 25, offset: 0 }, CTX);
    expect(merchantSql).toMatch(/r\.version = m\.rule_version/);
  });

  it("redacts identifiers spanning the 200-character bound without SQL truncation", async () => {
    const sqls: string[] = [];
    const capture = {
      async query(sql: string) {
        sqls.push(sql);
        return { rows: [] };
      },
    };
    await getHouseholdMerchantSummaryTool({ runner: capture, now: () => NOW }).handler(
      { include_archived: false, limit: 25, offset: 0 },
      CTX,
    );
    await getHouseholdRuleSummaryTool({ runner: capture, now: () => NOW }).handler(
      { limit: 25, offset: 0 },
      CTX,
    );
    for (const sql of sqls) {
      expect(sql).not.toMatch(/left\s*\(/i);
    }

    // IBAN straddles the former 200-character SQL cutoff: redaction must run
    // on the full value, so no readable identifier prefix can survive.
    const prefix = `${"A".repeat(189)} `;
    const straddling = `${prefix}DE89370400440532013000 tail`;
    const merchants = await getHouseholdMerchantSummaryTool({
      runner: fixedRows([
        {
          merchant_id: MERCHANT,
          name: straddling,
          identity_kind: "stable",
          confirmed: true,
          archived: false,
          revision: 1,
          rule_version: 1,
          alias_count: 0,
          active_rule_count: 0,
          classified_transaction_count: 0,
          reference_source: null,
          reference_key: null,
          reference_version: null,
          total_count: 1,
        },
      ]),
      now: () => NOW,
    }).handler({ include_archived: false, limit: 25, offset: 0 }, CTX);
    const merchantName = merchants.merchants[0]?.name ?? "";
    expect(merchantName).toBe(`${prefix}[REDACTED]`);
    expect(merchantName.length).toBeLessThanOrEqual(200);
    expect(merchantName).not.toMatch(/DE8937040044/);

    const rules = await getHouseholdRuleSummaryTool({
      runner: fixedRows([
        {
          rule_id: RULE,
          merchant_id: MERCHANT,
          merchant_name: straddling,
          version: 1,
          state: "active",
          category_id: CATEGORY,
          category_name: straddling,
          treatment: "expense",
          explanation: "synthetic",
          created_at: "2026-06-01T00:00:00.000Z",
          total_count: 1,
        },
      ]),
      now: () => NOW,
    }).handler({ limit: 25, offset: 0 }, CTX);
    expect(rules.rules[0]?.merchant_name).toBe(`${prefix}[REDACTED]`);
    expect(rules.rules[0]?.category_name).toBe(`${prefix}[REDACTED]`);
    expect(rules.rules[0]?.merchant_name).not.toMatch(/DE8937040044/);
    expect(rules.rules[0]?.category_name).not.toMatch(/DE8937040044/);
  });

  it("returns local NSI status and bounded search results", async () => {
    const status = getMerchantReferenceStatusTool({
      runner: fixedRows([
        {
          source_id: "nsi",
          status: "current",
          active_generation_id: GENERATION,
          source_version: "fixture-v1",
          record_count: 1,
          source_generated_at: "2026-10-01T00:00:00.000Z",
          last_checked_at: "2026-10-04T00:00:00.000Z",
          last_attempt_at: "2026-10-04T00:00:00.000Z",
          last_success_at: "2026-10-04T00:00:00.000Z",
          error_code: null,
        },
      ]),
      now: () => NOW,
    });
    const statusOut = await status.handler({ source_id: "nsi" }, CTX);
    status.outputSchema.parse(statusOut);

    const search = searchMerchantReferenceTool({
      runner: fixedRows([
        {
          reference_id: REFERENCE,
          source_entity_id: "synthetic-market",
          label: "Synthetic Market",
          aliases: ["Synthetic Shop"],
          category_path: "retail/grocery",
          wikidata_id: null,
          source_version: "fixture-v1",
          source_revision_at: "2026-10-01T00:00:00.000Z",
          total_count: 1,
        },
      ]),
      now: () => NOW,
    });
    const searchOut = await search.handler({ query: "synthetic", limit: 10, offset: 0 }, CTX);
    search.outputSchema.parse(searchOut);
    expect(statusOut.status).toBe("current");
    expect(searchOut.results[0]?.label).toBe("Synthetic Market");
  });

  it("redacts complete NSI labels and aliases before applying wire bounds", async () => {
    const prefix = "A".repeat(245);
    const search = searchMerchantReferenceTool({
      runner: fixedRows([
        {
          reference_id: REFERENCE,
          source_entity_id: "synthetic-market",
          label: `${prefix} DE89370400440532013000`,
          aliases: [`${prefix} 010101-1234`, `${prefix} 123456789012`, "Safe alias"],
          category_path: "retail/grocery",
          wikidata_id: null,
          source_version: "fixture-v1",
          source_revision_at: "2026-10-01T00:00:00.000Z",
          total_count: 1,
        },
      ]),
      now: () => NOW,
    });

    const out = await search.handler({ query: "synthetic", limit: 10, offset: 0 }, CTX);
    search.outputSchema.parse(out);
    const result = out.results[0];
    expect(result?.label).toBe(`${prefix} [REDACTED]`);
    expect(result?.aliases).toEqual([`${prefix} [REDACTED]`, `${prefix} [REDACTED]`, "Safe alias"]);
    expect(result?.label.length).toBeLessThanOrEqual(256);
    expect(result?.aliases.every((alias) => alias.length <= 256)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/DE8937040044|010101-1234|123456789012/);
  });

  it("marks PFA complete from holdings without requiring bank transactions", async () => {
    const tool = getSourceCoverageTool({
      runner: fixedRows([
        {
          source_id: "pfa",
          account_count: 2,
          transaction_count: 0,
          holding_count: 4,
          evidence_count: 4,
          inaccessible_evidence_count: 0,
          latest_observed_at: "2026-10-01T00:00:00.000Z",
        },
      ]),
      now: () => NOW,
    });
    const out = await tool.handler({ source_ids: ["pfa"] }, CTX);
    tool.outputSchema.parse(out);
    expect(out.sources[0]?.coverage).toMatchObject({
      completeness: "complete",
      freshness: "fresh",
    });
    expect(out.complete).toBe(true);
  });

  it("accepts up to 200 categories in get_household_taxonomy_summary and defaults to 100", () => {
    const tool = getHouseholdTaxonomySummaryTool({ runner: fixedRows([]), now: () => NOW });
    expect(tool.inputSchema.parse({})).toMatchObject({ limit: 100, offset: 0 });
    expect(tool.inputSchema.parse({ limit: 200 })).toMatchObject({ limit: 200 });
    expect(() => tool.inputSchema.parse({ limit: 201 })).toThrow();
  });

  it("passes category_id to search_household_transactions for recursive category filtering", async () => {
    const calls: Array<{ sql: string; params: ReadonlyArray<unknown> }> = [];
    const tool = searchHouseholdTransactionsTool({
      runner: {
        async query(sql, params) {
          calls.push({ sql, params });
          return sql.includes("SELECT count(*)::int AS total_count")
            ? { rows: [{ total_count: 0 }] }
            : { rows: [] };
        },
      },
      now: () => NOW,
    });
    const parsed = tool.inputSchema.parse({
      date_range: { from: "2026-01-01", to: "2026-12-31" },
      category_id: CATEGORY,
    });
    await tool.handler(parsed, CTX);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.sql).toContain("WITH RECURSIVE category_scope");
    expect(calls[0]?.params[6]).toBe(CATEGORY);
    expect(calls[1]?.params[6]).toBe(CATEGORY);
  });
});
