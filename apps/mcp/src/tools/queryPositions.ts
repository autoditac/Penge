/**
 * MCP tool: `query_positions`.
 *
 * Returns current or as-of-date instrument-level positions across household
 * accounts from `analytics_marts.mart_position_value_daily`, enriched with
 * `public.account`, `public.instrument`, latest `public.holding_snapshot`,
 * and latest `public.price_history`. Never exposes IBANs or raw external
 * account numbers.
 */

import { z } from "zod/v3";

import { ToolDataError } from "../errors.js";
import { redactTextBounded } from "../redact.js";
import type { ToolDefinition } from "../registry.js";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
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

const SourceSchema = z.enum(["gls", "ebank", "lunar", "nordnet", "pfa", "growney", "manual_facts"]);

const InputSchema = z
  .object({
    as_of: IsoDate.optional(),
    source: SourceSchema.optional(),
    account_id: z.string().regex(UUID).optional(),
    instrument_kind: z.string().min(1).max(40).optional(),
    include_zero: z.boolean().default(false),
    limit: z.number().int().min(1).max(200).default(100),
  })
  .strict();

export type QueryPositionsInput = z.infer<typeof InputSchema>;

const PositionItemSchema = z
  .object({
    account_id: z.string().regex(UUID),
    account_name: z.string().max(120),
    source: z.string().min(1).max(40),
    account_kind: z.string().min(1).max(40),
    account_currency: z.string().length(3),
    dk_account_tax_treatment: z.string().max(40).nullable(),
    instrument_id: z.string().regex(UUID),
    instrument_name: z.string().max(160),
    instrument_kind: z.string().min(1).max(40),
    isin: z.string().length(12).nullable(),
    ticker: z.string().max(40).nullable(),
    dk_tax_treatment: z.string().max(40).nullable(),
    quantity: z.number().finite().nullable(),
    cost_basis: z.number().finite().nullable(),
    latest_price: z.number().finite().nullable(),
    latest_price_currency: z.string().length(3).nullable(),
    latest_price_as_of: z.string().regex(ISO_DATE).nullable(),
    market_value_account_ccy: z.number().finite(),
    market_value_eur: z.number().finite().nullable(),
    market_value_dkk: z.number().finite().nullable(),
    portfolio_share_pct: z.number().finite().nullable(),
  })
  .strict();

const OutputSchema = z
  .object({
    as_of: z.string().regex(ISO_DATE).nullable(),
    total_eur: z.number().finite().nullable(),
    total_dkk: z.number().finite().nullable(),
    missing_fx_count: z.number().int().nonnegative(),
    position_count: z.number().int().nonnegative(),
    truncated: z.boolean(),
    positions: z.array(PositionItemSchema).max(200),
  })
  .strict();

export type QueryPositionsOutput = z.infer<typeof OutputSchema>;

export interface PositionsQueryRunner {
  query<R extends Record<string, unknown>>(
    sql: string,
    params: ReadonlyArray<unknown>,
  ): Promise<{ rows: R[] }>;
}

export interface QueryPositionsOptions {
  runner: PositionsQueryRunner;
  martTable?: string;
  accountTable?: string;
  instrumentTable?: string;
  holdingSnapshotTable?: string;
  priceHistoryTable?: string;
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

interface RawPositionRow extends Record<string, unknown> {
  as_of: string;
  account_id: string;
  account_name: string;
  source: string;
  account_kind: string;
  account_currency: string;
  dk_account_tax_treatment: string | null;
  instrument_id: string;
  instrument_name: string;
  instrument_kind: string;
  isin: string | null;
  ticker: string | null;
  dk_tax_treatment: string | null;
  quantity: string | number | null;
  cost_basis: string | number | null;
  latest_price: string | number | null;
  latest_price_currency: string | null;
  latest_price_as_of: string | null;
  mv_acct_ccy: string | number;
  mv_eur: string | number | null;
  mv_dkk: string | number | null;
  total_eur_all: string | number | null;
  total_dkk_all: string | number | null;
  missing_fx_count: string | number;
  total_rows: string | number;
}

export function queryPositionsTool(
  options: QueryPositionsOptions,
): ToolDefinition<QueryPositionsInput, QueryPositionsOutput> {
  const martTable = options.martTable ?? "analytics_marts.mart_position_value_daily";
  const accountTable = options.accountTable ?? "public.account";
  const instrumentTable = options.instrumentTable ?? "public.instrument";
  const holdingSnapshotTable = options.holdingSnapshotTable ?? "public.holding_snapshot";
  const priceHistoryTable = options.priceHistoryTable ?? "public.price_history";

  assertQualifiedIdent(martTable, "martTable");
  assertQualifiedIdent(accountTable, "accountTable");
  assertQualifiedIdent(instrumentTable, "instrumentTable");
  assertQualifiedIdent(holdingSnapshotTable, "holdingSnapshotTable");
  assertQualifiedIdent(priceHistoryTable, "priceHistoryTable");

  return {
    name: "query_positions",
    description:
      "Read-only instrument-level holdings and cash positions across household accounts " +
      "(Nordnet, PFA, Growney, bank accounts, manual assets) in account currency, EUR, and DKK " +
      "with quantity, cost basis, latest daily close price, DK tax treatment, and portfolio share.",
    inputSchema: InputSchema,
    outputSchema: OutputSchema,
    handler: async (input) => {
      const sql = `
        WITH target_date AS (
          SELECT COALESCE(
            $1::date,
            (SELECT MAX(as_of) FROM ${martTable})
          ) AS as_of
        ),
        filtered AS (
          SELECT
            to_char(m.as_of, 'YYYY-MM-DD') AS as_of,
            m.account_id::text AS account_id,
            a.name AS account_name,
            a.provider AS source,
            COALESCE(a.kind_override, a.kind) AS account_kind,
            TRIM(m.account_currency) AS account_currency,
            a.dk_tax_treatment AS dk_account_tax_treatment,
            m.instrument_id::text AS instrument_id,
            i.name AS instrument_name,
            m.instrument_kind AS instrument_kind,
            NULLIF(TRIM(i.isin), '') AS isin,
            NULLIF(TRIM(i.ticker), '') AS ticker,
            i.dk_tax_treatment AS dk_tax_treatment,
            hs.quantity::float8 AS quantity,
            hs.cost_basis::float8 AS cost_basis,
            ph.close::float8 AS latest_price,
            NULLIF(TRIM(ph.currency), '') AS latest_price_currency,
            to_char(ph.as_of, 'YYYY-MM-DD') AS latest_price_as_of,
            m.mv_acct_ccy::float8 AS mv_acct_ccy,
            m.mv_eur::float8 AS mv_eur,
            m.mv_dkk::float8 AS mv_dkk
          FROM ${martTable} AS m
          INNER JOIN target_date AS td ON m.as_of = td.as_of
          INNER JOIN ${accountTable} AS a ON a.id = m.account_id
          INNER JOIN ${instrumentTable} AS i ON i.id = m.instrument_id
          LEFT JOIN LATERAL (
            SELECT h.quantity, h.cost_basis
            FROM ${holdingSnapshotTable} AS h
            WHERE h.account_id = m.source_account_id
              AND h.instrument_id = m.instrument_id
              AND h.as_of <= m.as_of
            ORDER BY h.as_of DESC
            LIMIT 1
          ) AS hs ON TRUE
          LEFT JOIN LATERAL (
            SELECT p.close, p.currency, p.as_of
            FROM ${priceHistoryTable} AS p
            WHERE p.instrument_id = m.instrument_id
              AND p.as_of <= m.as_of
            ORDER BY p.as_of DESC
            LIMIT 1
          ) AS ph ON TRUE
          WHERE ($2::text IS NULL OR a.provider = $2)
            AND ($3::uuid IS NULL OR m.account_id = $3::uuid)
            AND ($4::text IS NULL OR m.instrument_kind = $4)
            AND ($5::boolean OR ABS(m.mv_acct_ccy) > 0.0001)
        )
        SELECT
          f.*,
          SUM(f.mv_eur) OVER ()::float8 AS total_eur_all,
          SUM(f.mv_dkk) OVER ()::float8 AS total_dkk_all,
          (COUNT(*) FILTER (WHERE f.mv_eur IS NULL OR f.mv_dkk IS NULL) OVER ())::int AS missing_fx_count,
          (COUNT(*) OVER ())::int AS total_rows
        FROM filtered AS f
        ORDER BY COALESCE(f.mv_eur, 0) DESC, f.account_name ASC, f.instrument_name ASC
        LIMIT $6
      `;

      const { rows } = await options.runner.query<RawPositionRow>(sql, [
        input.as_of ?? null,
        input.source ?? null,
        input.account_id ?? null,
        input.instrument_kind ?? null,
        input.include_zero,
        input.limit + 1,
      ]);

      if (rows.length === 0) {
        return {
          as_of: input.as_of ?? null,
          total_eur: null,
          total_dkk: null,
          missing_fx_count: 0,
          position_count: 0,
          truncated: false,
          positions: [],
        };
      }

      const first = rows[0]!;
      const totalRows = Number(first.total_rows);
      const missingFxCount = Number(first.missing_fx_count);
      const totalEur = missingFxCount > 0 ? null : toFiniteNumber(first.total_eur_all);
      const totalDkk = missingFxCount > 0 ? null : toFiniteNumber(first.total_dkk_all);
      const truncated = rows.length > input.limit;
      const sliced = rows.slice(0, input.limit);

      const positions = sliced.map((row) => {
        const mvAcct = toFiniteNumber(row.mv_acct_ccy);
        if (mvAcct === null) {
          throw new ToolDataError(
            `query_positions: non-finite market value for account ${row.account_id}`,
          );
        }
        const mvEur = toFiniteNumber(row.mv_eur);
        const mvDkk = toFiniteNumber(row.mv_dkk);
        const sharePct =
          mvEur !== null && totalEur !== null && totalEur > 0
            ? round((mvEur / totalEur) * 100, 2)
            : null;
        return {
          account_id: row.account_id,
          account_name: redactTextBounded(row.account_name, 120),
          source: row.source,
          account_kind: row.account_kind,
          account_currency: row.account_currency.trim().toUpperCase(),
          dk_account_tax_treatment: row.dk_account_tax_treatment,
          instrument_id: row.instrument_id,
          instrument_name: redactTextBounded(row.instrument_name, 160),
          instrument_kind: row.instrument_kind,
          isin: row.isin,
          ticker: row.ticker,
          dk_tax_treatment: row.dk_tax_treatment,
          quantity: toFiniteNumber(row.quantity),
          cost_basis: toFiniteNumber(row.cost_basis),
          latest_price: toFiniteNumber(row.latest_price),
          latest_price_currency: row.latest_price_currency
            ? row.latest_price_currency.trim().toUpperCase()
            : null,
          latest_price_as_of: row.latest_price_as_of,
          market_value_account_ccy: round(mvAcct, 2),
          market_value_eur: mvEur === null ? null : round(mvEur, 2),
          market_value_dkk: mvDkk === null ? null : round(mvDkk, 2),
          portfolio_share_pct: sharePct,
        };
      });

      return {
        as_of: first.as_of,
        total_eur: totalEur === null ? null : round(totalEur, 2),
        total_dkk: totalDkk === null ? null : round(totalDkk, 2),
        missing_fx_count: missingFxCount,
        position_count: totalRows,
        truncated,
        positions,
      };
    },
  };
}
