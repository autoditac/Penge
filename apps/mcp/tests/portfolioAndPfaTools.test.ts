import { describe, expect, it, vi } from "vitest";

import { setTextRedactionEnabled } from "../src/redact.js";
import { queryInvestmentTransactionsTool } from "../src/tools/queryInvestmentTransactions.js";
import { queryPfaPolicyTool } from "../src/tools/queryPfaPolicy.js";
import { queryPositionsTool } from "../src/tools/queryPositions.js";
import { queryReturnsTool } from "../src/tools/queryReturns.js";

const CTX = { serverName: "penge-mcp", serverVersion: "0.0.0-test" };

describe("query_positions", () => {
  it("returns positions with EUR/DKK totals, portfolio shares, and redacted names", async () => {
    setTextRedactionEnabled(true);
    const runner = {
      query: vi.fn().mockResolvedValue({
        rows: [
          {
            as_of: "2026-12-30",
            account_id: "11111111-1111-4111-8111-111111111111",
            account_name: "Brokerage ASK 123456789",
            source: "nordnet",
            account_kind: "brokerage",
            account_currency: "DKK",
            dk_account_tax_treatment: "aktiesparekonto",
            instrument_id: "22222222-2222-4222-8222-222222222222",
            instrument_name: "Synthetic Global Equity ETF",
            instrument_kind: "etf",
            isin: "IE0000000001",
            ticker: "SYNT.DE",
            dk_tax_treatment: "lagerbeskatning",
            quantity: "100.5",
            cost_basis: "75000",
            latest_price: "110.25",
            latest_price_currency: "EUR",
            latest_price_as_of: "2026-12-30",
            mv_acct_ccy: "82500",
            mv_eur: "11073.83",
            mv_dkk: "82500",
            total_eur_all: "11073.83",
            total_dkk_all: "82500",
            missing_fx_count: 0,
            total_rows: 1,
          },
        ],
      }),
    };

    const tool = queryPositionsTool({ runner });
    const parsedInput = tool.inputSchema.parse({ source: "nordnet" });
    const result = await tool.handler(parsedInput, CTX);
    const validated = tool.outputSchema.parse(result);

    expect(validated.as_of).toBe("2026-12-30");
    expect(validated.total_eur).toBe(11073.83);
    expect(validated.total_dkk).toBe(82500);
    expect(validated.position_count).toBe(1);
    expect(validated.truncated).toBe(false);
    expect(validated.positions[0]?.account_name).toBe("Brokerage ASK [REDACTED]");
    expect(validated.positions[0]?.portfolio_share_pct).toBe(100);
  });

  it("returns empty summary when no positions match", async () => {
    const runner = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    const tool = queryPositionsTool({ runner });
    const result = await tool.handler(tool.inputSchema.parse({ as_of: "2026-01-01" }), CTX);
    expect(tool.outputSchema.parse(result)).toEqual({
      as_of: "2026-01-01",
      total_eur: null,
      total_dkk: null,
      missing_fx_count: 0,
      position_count: 0,
      truncated: false,
      positions: [],
    });
  });
});

describe("query_returns", () => {
  it("chain-links daily TWR factors and sums net flows per scope", async () => {
    const runner = {
      query: vi.fn().mockResolvedValue({
        rows: [
          {
            scope_key: "household",
            label: null,
            source: null,
            date: "2026-01-02",
            begin_mv: "100000",
            end_mv: "102000",
            net_flow: "0",
            return_factor: "1.02",
            is_pfa_handover: false,
          },
          {
            scope_key: "household",
            label: null,
            source: null,
            date: "2026-01-03",
            begin_mv: "102000",
            end_mv: "108150",
            net_flow: "1000",
            return_factor: "1.05",
            is_pfa_handover: false,
          },
        ],
      }),
    };

    const tool = queryReturnsTool({ runner });
    const input = tool.inputSchema.parse({
      date_range: { from: "2026-01-02", to: "2026-01-03" },
      scope: "household",
      currency: "EUR",
      include_daily: true,
    });
    const result = tool.outputSchema.parse(await tool.handler(input, CTX));

    expect(result.scopes).toHaveLength(1);
    expect(result.scopes[0]?.twr_pct).toBe(7.1);
    expect(result.scopes[0]?.net_flow).toBe(1000);
    expect(result.scopes[0]?.gain_loss).toBe(7150);
    expect(result.scopes[0]?.daily).toHaveLength(2);
    expect(result.scopes[0]?.daily?.[1]?.cumulative_twr_pct).toBe(7.1);
  });
});

describe("query_investment_transactions", () => {
  it("returns grouped summaries and redacted investment transactions", async () => {
    setTextRedactionEnabled(true);
    const runner = {
      query: vi
        .fn()
        .mockResolvedValueOnce({
          rows: [
            {
              kind: "buy",
              currency: "DKK",
              count: 1,
              total_amount: "-15000",
              total_fees: "29",
              total_taxes: "0",
            },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            {
              id: "33333333-3333-4333-8333-333333333333",
              source: "nordnet",
              account_id: "11111111-1111-4111-8111-111111111111",
              account_name: "Nordnet Depot",
              transaction_date: "2026-06-15",
              value_date: "2026-06-17",
              kind: "buy",
              isin: "IE0000000001",
              instrument_name: "Synthetic Global Equity ETF",
              quantity: "20",
              price: "748.55",
              amount: "-15000",
              fee: "29",
              tax: "0",
              currency: "DKK",
              fx_rate: "7.45",
              counterparty: "Nordnet",
              description: "Buy ETF ref 1234567890",
            },
          ],
        }),
    };

    const tool = queryInvestmentTransactionsTool({ runner });
    const input = tool.inputSchema.parse({
      date_range: { from: "2026-01-01", to: "2026-12-31" },
      source: "nordnet",
    });
    const result = tool.outputSchema.parse(await tool.handler(input, CTX));

    expect(result.total).toBe(1);
    expect(result.summary_by_kind[0]).toEqual({
      kind: "buy",
      currency: "DKK",
      count: 1,
      total_amount: -15000,
      total_fees: 29,
      total_taxes: 0,
    });
    expect(result.items[0]?.description).toBe("Buy ETF ref [REDACTED]");
  });
});

describe("query_pfa_policy", () => {
  it("pseudonymizes policy numbers and computes EUR equivalents from latest FX rate", async () => {
    const runner = {
      query: vi
        .fn()
        .mockResolvedValueOnce({ rows: [{ rate: "7.45", as_of: "2026-12-29" }] })
        .mockResolvedValueOnce({
          rows: [
            {
              policy_number: "99999999-01",
              period_from: "2026-01-01",
              as_of: "2026-12-30",
              opening_balance_dkk: "745000",
              closing_balance_dkk: "894000",
              contributions_dkk: "100000",
              labour_market_contribution_dkk: "-8000",
              insurance_dkk: "-5000",
              administration_dkk: "-1200",
              other_dkk: "0",
              return_dkk: "74500",
              unsettled_pal_skat_dkk: "-11300",
              settled_pal_skat_dkk: "-9500",
              pending_rebate_dkk: "0",
              aaok_dkk: "4200",
              aaop_pct: "0.49",
            },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            {
              policy_number: "99999999-01",
              as_of: "2026-12-30",
              total_dkk: "894000",
              fleksibel_dkk: "850000",
              kundekapital_dkk: "44000",
              return_ytd_dkk: "74500",
            },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            {
              policy_number: "99999999-01",
              payment_date: "2026-12-01",
              period_from: "2026-11-01",
              period_to: "2026-11-30",
              amount_dkk: "7450",
              source: "employer",
            },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            {
              policy_number: "99999999-01",
              as_of: "2026-12-30",
              year: 2045,
              age: 67,
              ratepension_pre_tax_dkk: "149000",
              livrente_pre_tax_dkk: "74500",
              aldersopsparing_pre_tax_dkk: "0",
              public_pension_pre_tax_dkk: "74500",
              after_tax_total_dkk: "223500",
            },
          ],
        }),
    };

    const tool = queryPfaPolicyTool({ runner });
    const result = tool.outputSchema.parse(await tool.handler(tool.inputSchema.parse({}), CTX));

    expect(result.fx_eur_to_dkk).toBe(7.45);
    expect(result.summaries[0]?.policy_ref).toMatch(/^pfa_[0-9a-f]{8}$/);
    expect(JSON.stringify(result)).not.toContain("99999999-01");
    expect(result.summaries[0]?.closing_balance_eur).toBe(120000);
    expect(result.summaries[0]?.aaop_pct).toBe(0.49);
    expect(result.contributions[0]?.amount_eur).toBe(1000);
    expect(result.payout_projections[0]?.total_pre_tax_eur).toBe(40000);
    expect(result.payout_projections[0]?.after_tax_total_eur).toBe(30000);
  });
});
