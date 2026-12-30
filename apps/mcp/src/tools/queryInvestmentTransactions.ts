/**
 * MCP tool: `query_investment_transactions`.
 *
 * Returns bounded brokerage and pension transactions (buys, sells, dividends,
 * interest, fees, taxes, deposits, withdrawals) from `public.transaction`
 * joined with `public.account` and `public.instrument`, plus summary totals
 * grouped by transaction kind and currency.
 */

import { z } from "zod/v3";

import { ToolDataError } from "../errors.js";
import { redactTextBounded } from "../redact.js";
import type { ToolDefinition } from "../registry.js";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISIN = /^[A-Z]{2}[A-Z0-9]{10}$/;
const QUALIFIED_IDENT = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const round = new Date(Date.UTC(y, m - 1, d));
  return round.getUTCFullYear() === y && round.getUTCMonth() === m - 1 && round.getUTCDate() === d;
}

const IsoDate = z.string().refine(isValidIsoDate, {
  message: "must be a valid ISO calendar date (YYYY-MM-DD)",
});

const InputSchema = z
  .object({
    date_range: z
      .object({
        from: IsoDate,
        to: IsoDate,
      })
      .strict()
      .refine((r) => r.from <= r.to, {
        message: "date_range.from must be on or before date_range.to",
        path: ["from"],
      })
      .refine(
        (range) =>
          (Date.parse(`${range.to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) /
            86_400_000 <=
          1830,
        { message: "date_range must contain at most 1831 days" },
      ),
    source: z.enum(["nordnet", "growney", "pfa"]).optional(),
    account_id: z.string().regex(UUID).optional(),
    isin: z.string().regex(ISIN).optional(),
    kinds: z.array(z.string().min(1).max(40)).max(20).optional(),
    limit: z.number().int().min(1).max(200).default(50),
    offset: z.number().int().min(0).max(5000).default(0),
  })
  .strict();

export type QueryInvestmentTransactionsInput = z.infer<typeof InputSchema>;

const KindSummarySchema = z
  .object({
    kind: z.string().min(1).max(40),
    currency: z.string().length(3),
    count: z.number().int().nonnegative(),
    total_amount: z.number().finite(),
    total_fees: z.number().finite(),
    total_taxes: z.number().finite(),
  })
  .strict();

const TransactionItemSchema = z
  .object({
    id: z.string().regex(UUID),
    source: z.string().min(1).max(40),
    account_id: z.string().regex(UUID),
    account_name: z.string().max(120),
    transaction_date: z.string().regex(ISO_DATE),
    value_date: z.string().regex(ISO_DATE).nullable(),
    kind: z.string().min(1).max(40),
    isin: z.string().length(12).nullable(),
    instrument_name: z.string().max(160).nullable(),
    quantity: z.number().finite().nullable(),
    price: z.number().finite().nullable(),
    amount: z.number().finite(),
    fee: z.number().finite(),
    tax: z.number().finite(),
    currency: z.string().length(3),
    fx_rate: z.number().finite().nullable(),
    counterparty: z.string().max(240).nullable(),
    description: z.string().max(240).nullable(),
  })
  .strict();

const OutputSchema = z
  .object({
    total: z.number().int().nonnegative(),
    limit: z.number().int().min(1).max(200),
    offset: z.number().int().min(0).max(5000),
    summary_by_kind: z.array(KindSummarySchema).max(100),
    items: z.array(TransactionItemSchema).max(200),
  })
  .strict();

export type QueryInvestmentTransactionsOutput = z.infer<typeof OutputSchema>;

export interface InvestmentTransactionsQueryRunner {
  query<R extends Record<string, unknown>>(
    sql: string,
    params: ReadonlyArray<unknown>,
  ): Promise<{ rows: R[] }>;
}

export interface QueryInvestmentTransactionsOptions {
  runner: InvestmentTransactionsQueryRunner;
  transactionTable?: string;
  accountTable?: string;
  instrumentTable?: string;
}

function assertQualifiedIdent(value: string, label: string): void {
  if (!QUALIFIED_IDENT.test(value)) {
    throw new Error(
      `${label} must match ${QUALIFIED_IDENT.source} (lowercase schema.table identifier)`,
    );
  }
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function round(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

interface RawSummaryRow extends Record<string, unknown> {
  kind: string;
  currency: string;
  count: string | number;
  total_amount: string | number;
  total_fees: string | number;
  total_taxes: string | number;
}

interface RawTxRow extends Record<string, unknown> {
  id: string;
  source: string;
  account_id: string;
  account_name: string;
  transaction_date: string;
  value_date: string | null;
  kind: string;
  isin: string | null;
  instrument_name: string | null;
  quantity: string | number | null;
  price: string | number | null;
  amount: string | number;
  fee: string | number | null;
  tax: string | number | null;
  currency: string;
  fx_rate: string | number | null;
  counterparty: string | null;
  description: string | null;
}

export function queryInvestmentTransactionsTool(
  options: QueryInvestmentTransactionsOptions,
): ToolDefinition<QueryInvestmentTransactionsInput, QueryInvestmentTransactionsOutput> {
  const transactionTable = options.transactionTable ?? "public.transaction";
  const accountTable = options.accountTable ?? "public.account";
  const instrumentTable = options.instrumentTable ?? "public.instrument";

  assertQualifiedIdent(transactionTable, "transactionTable");
  assertQualifiedIdent(accountTable, "accountTable");
  assertQualifiedIdent(instrumentTable, "instrumentTable");

  return {
    name: "query_investment_transactions",
    description:
      "Read-only brokerage and pension transactions (Nordnet, Growney, PFA, and security trades) " +
      "including buys, sells, dividends, interest, fees, taxes, and summary aggregates by kind.",
    inputSchema: InputSchema,
    outputSchema: OutputSchema,
    handler: async (input) => {
      const filterClause = `
        FROM ${transactionTable} AS t
        INNER JOIN ${accountTable} AS a ON a.id = t.account_id
        LEFT JOIN ${instrumentTable} AS i ON i.id = t.instrument_id
        WHERE (a.provider IN ('nordnet', 'growney', 'pfa') OR t.instrument_id IS NOT NULL)
          AND (t.ts AT TIME ZONE 'UTC')::date >= $1::date
          AND (t.ts AT TIME ZONE 'UTC')::date <= $2::date
          AND ($3::text IS NULL OR a.provider = $3)
          AND ($4::uuid IS NULL OR t.account_id = $4::uuid)
          AND ($5::text IS NULL OR TRIM(i.isin) = $5)
          AND ($6::text[] IS NULL OR t.kind = ANY($6::text[]))
      `;
      const baseParams = [
        input.date_range.from,
        input.date_range.to,
        input.source ?? null,
        input.account_id ?? null,
        input.isin ?? null,
        input.kinds && input.kinds.length > 0 ? input.kinds : null,
      ];

      const summarySql = `
        SELECT
          t.kind AS kind,
          TRIM(a.currency) AS currency,
          COUNT(*)::int AS count,
          COALESCE(SUM(t.amount), 0)::float8 AS total_amount,
          COALESCE(SUM(COALESCE(t.fee, 0)), 0)::float8 AS total_fees,
          COALESCE(SUM(COALESCE(t.tax, 0)), 0)::float8 AS total_taxes
        ${filterClause}
        GROUP BY t.kind, TRIM(a.currency)
        ORDER BY COUNT(*) DESC, t.kind ASC
        LIMIT 100
      `;

      const itemsSql = `
        SELECT
          t.id::text AS id,
          a.provider AS source,
          t.account_id::text AS account_id,
          a.name AS account_name,
          to_char((t.ts AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS transaction_date,
          to_char(t.value_date, 'YYYY-MM-DD') AS value_date,
          t.kind AS kind,
          NULLIF(TRIM(i.isin), '') AS isin,
          i.name AS instrument_name,
          t.quantity::float8 AS quantity,
          t.price::float8 AS price,
          t.amount::float8 AS amount,
          COALESCE(t.fee, 0)::float8 AS fee,
          COALESCE(t.tax, 0)::float8 AS tax,
          TRIM(a.currency) AS currency,
          t.fx_rate::float8 AS fx_rate,
          t.counterparty AS counterparty,
          t.description AS description
        ${filterClause}
        ORDER BY t.ts DESC, t.id DESC
        LIMIT $7 OFFSET $8
      `;

      const [summaryRes, itemsRes] = await Promise.all([
        options.runner.query<RawSummaryRow>(summarySql, baseParams),
        options.runner.query<RawTxRow>(itemsSql, [...baseParams, input.limit, input.offset]),
      ]);

      const summaryByKind = summaryRes.rows.map((row) => {
        const totalAmount = toFiniteNumber(row.total_amount);
        const totalFees = toFiniteNumber(row.total_fees);
        const totalTaxes = toFiniteNumber(row.total_taxes);
        if (totalAmount === null || totalFees === null || totalTaxes === null) {
          throw new ToolDataError(
            `query_investment_transactions: non-finite summary value for ${row.kind}`,
          );
        }
        return {
          kind: row.kind,
          currency: row.currency.trim().toUpperCase(),
          count: Number(row.count),
          total_amount: round(totalAmount, 2),
          total_fees: round(totalFees, 2),
          total_taxes: round(totalTaxes, 2),
        };
      });

      const total = summaryByKind.reduce((sum, entry) => sum + entry.count, 0);

      const items = itemsRes.rows.map((row) => {
        const amount = toFiniteNumber(row.amount);
        const fee = toFiniteNumber(row.fee) ?? 0;
        const tax = toFiniteNumber(row.tax) ?? 0;
        if (amount === null) {
          throw new ToolDataError(
            `query_investment_transactions: non-finite amount for transaction ${row.id}`,
          );
        }
        return {
          id: row.id,
          source: row.source,
          account_id: row.account_id,
          account_name: redactTextBounded(row.account_name, 120),
          transaction_date: row.transaction_date,
          value_date: row.value_date,
          kind: row.kind,
          isin: row.isin,
          instrument_name:
            row.instrument_name === null ? null : redactTextBounded(row.instrument_name, 160),
          quantity: toFiniteNumber(row.quantity),
          price: toFiniteNumber(row.price),
          amount: round(amount, 2),
          fee: round(fee, 2),
          tax: round(tax, 2),
          currency: row.currency.trim().toUpperCase(),
          fx_rate: toFiniteNumber(row.fx_rate),
          counterparty: row.counterparty === null ? null : redactTextBounded(row.counterparty, 240),
          description: row.description === null ? null : redactTextBounded(row.description, 240),
        };
      });

      return {
        total,
        limit: input.limit,
        offset: input.offset,
        summary_by_kind: summaryByKind,
        items,
      };
    },
  };
}
