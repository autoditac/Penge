/**
 * MCP tool: `query_returns`.
 *
 * Computes period time-weighted return (TWR), begin/end market values, net
 * external flows, and gain/loss in EUR or DKK from
 * `analytics_marts.mart_returns_daily` across `household`, `asset_class`,
 * or `account` scopes.
 */

import { z } from "zod/v3";

import { ToolDataError } from "../errors.js";
import { redactTextBounded } from "../redact.js";
import type { ToolDefinition } from "../registry.js";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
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
    scope: z.enum(["household", "asset_class", "account"]).default("household"),
    scope_key: z.string().min(1).max(80).optional(),
    currency: z.enum(["EUR", "DKK"]),
    include_daily: z.boolean().default(false),
  })
  .strict();

export type QueryReturnsInput = z.infer<typeof InputSchema>;

const DailyPointSchema = z
  .object({
    date: z.string().regex(ISO_DATE),
    begin_mv: z.number().finite().nullable(),
    end_mv: z.number().finite().nullable(),
    net_flow: z.number().finite().nullable(),
    return_factor: z.number().finite().nullable(),
    cumulative_twr_pct: z.number().finite().nullable(),
  })
  .strict();

const ScopeSummarySchema = z
  .object({
    scope: z.enum(["household", "asset_class", "account"]),
    scope_key: z.string().min(1).max(80),
    label: z.string().max(120).nullable(),
    source: z.string().max(40).nullable(),
    currency: z.enum(["EUR", "DKK"]),
    begin_date: z.string().regex(ISO_DATE),
    end_date: z.string().regex(ISO_DATE),
    begin_mv: z.number().finite().nullable(),
    end_mv: z.number().finite().nullable(),
    net_flow: z.number().finite(),
    gain_loss: z.number().finite().nullable(),
    twr_pct: z.number().finite().nullable(),
    observed_days: z.number().int().nonnegative(),
    valid_factor_days: z.number().int().nonnegative(),
    missing_factor_days: z.number().int().nonnegative(),
    has_pfa_handover: z.boolean(),
    daily_truncated: z.boolean().optional(),
    daily: z.array(DailyPointSchema).max(400).optional(),
  })
  .strict();

const OutputSchema = z
  .object({
    currency: z.enum(["EUR", "DKK"]),
    scope: z.enum(["household", "asset_class", "account"]),
    date_range: z
      .object({
        from: z.string().regex(ISO_DATE),
        to: z.string().regex(ISO_DATE),
      })
      .strict(),
    scopes: z.array(ScopeSummarySchema).max(100),
  })
  .strict();

export type QueryReturnsOutput = z.infer<typeof OutputSchema>;

export interface ReturnsQueryRunner {
  query<R extends Record<string, unknown>>(
    sql: string,
    params: ReadonlyArray<unknown>,
  ): Promise<{ rows: R[] }>;
}

export interface QueryReturnsOptions {
  runner: ReturnsQueryRunner;
  martTable?: string;
  accountTable?: string;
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

function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

interface RawReturnRow extends Record<string, unknown> {
  scope_key: string;
  label: string | null;
  source: string | null;
  date: string;
  begin_mv: string | number | null;
  end_mv: string | number | null;
  net_flow: string | number | null;
  return_factor: string | number | null;
  is_pfa_handover: boolean;
}

const MAX_DAILY_POINTS = 400;

export function queryReturnsTool(
  options: QueryReturnsOptions,
): ToolDefinition<QueryReturnsInput, QueryReturnsOutput> {
  const martTable = options.martTable ?? "analytics_marts.mart_returns_daily";
  const accountTable = options.accountTable ?? "public.account";
  assertQualifiedIdent(martTable, "martTable");
  assertQualifiedIdent(accountTable, "accountTable");

  return {
    name: "query_returns",
    description:
      "Read-only time-weighted return (TWR), begin/end market values, net external flows, " +
      "and gain/loss in EUR or DKK from analytics_marts.mart_returns_daily across household, " +
      "asset_class, or account scopes.",
    inputSchema: InputSchema,
    outputSchema: OutputSchema,
    handler: async (input) => {
      const suffix = input.currency === "EUR" ? "eur" : "dkk";
      const accountJoin =
        input.scope === "account"
          ? `LEFT JOIN ${accountTable} AS a ON a.id::text = m.scope_key`
          : "";
      const labelExpr = input.scope === "account" ? "a.name" : "NULL::text";
      const sourceExpr = input.scope === "account" ? "a.provider" : "NULL::text";

      const sql = `
        SELECT
          m.scope_key,
          ${labelExpr} AS label,
          ${sourceExpr} AS source,
          to_char(m.as_of, 'YYYY-MM-DD') AS date,
          m.begin_mv_${suffix}::float8 AS begin_mv,
          m.end_mv_${suffix}::float8 AS end_mv,
          m.net_flow_${suffix}::float8 AS net_flow,
          m.return_factor_${suffix}::float8 AS return_factor,
          m.is_pfa_handover
        FROM ${martTable} AS m
        ${accountJoin}
        WHERE m.scope = $1
          AND m.as_of >= $2::date
          AND m.as_of <= $3::date
          AND ($4::text IS NULL OR m.scope_key = $4)
        ORDER BY m.scope_key ASC, m.as_of ASC
      `;

      const { rows } = await options.runner.query<RawReturnRow>(sql, [
        input.scope,
        input.date_range.from,
        input.date_range.to,
        input.scope_key ?? null,
      ]);

      const grouped = new Map<string, RawReturnRow[]>();
      for (const row of rows) {
        const list = grouped.get(row.scope_key);
        if (list) {
          list.push(row);
        } else {
          grouped.set(row.scope_key, [row]);
        }
      }

      const scopes: QueryReturnsOutput["scopes"] = [];
      for (const [scopeKey, scopeRows] of grouped) {
        if (scopes.length >= 100) break;
        const first = scopeRows[0]!;
        const last = scopeRows[scopeRows.length - 1]!;
        let cumulativeProduct = 1;
        let validFactorDays = 0;
        let missingFactorDays = 0;
        let netFlowSum = 0;
        let hasPfaHandover = false;
        const daily: z.infer<typeof DailyPointSchema>[] = [];

        for (const r of scopeRows) {
          const factor = toFiniteNumber(r.return_factor);
          const flow = toFiniteNumber(r.net_flow);
          if (flow !== null) {
            netFlowSum += flow;
          }
          if (r.is_pfa_handover) {
            hasPfaHandover = true;
          }
          if (factor !== null && factor > 0) {
            cumulativeProduct *= factor;
            validFactorDays += 1;
          } else {
            missingFactorDays += 1;
          }
          if (input.include_daily && daily.length < MAX_DAILY_POINTS) {
            const beginMv = toFiniteNumber(r.begin_mv);
            const endMv = toFiniteNumber(r.end_mv);
            daily.push({
              date: r.date,
              begin_mv: beginMv === null ? null : round(beginMv, 2),
              end_mv: endMv === null ? null : round(endMv, 2),
              net_flow: flow === null ? null : round(flow, 2),
              return_factor: factor === null ? null : round(factor, 6),
              cumulative_twr_pct:
                validFactorDays > 0 ? round((cumulativeProduct - 1) * 100, 3) : null,
            });
          }
        }

        const beginMv = toFiniteNumber(first.begin_mv);
        const endMv = toFiniteNumber(last.end_mv);
        if (!Number.isFinite(cumulativeProduct)) {
          throw new ToolDataError(`query_returns: non-finite TWR product for ${scopeKey}`);
        }
        const gainLoss =
          beginMv !== null && endMv !== null ? round(endMv - beginMv - netFlowSum, 2) : null;
        const twrPct = validFactorDays > 0 ? round((cumulativeProduct - 1) * 100, 3) : null;

        scopes.push({
          scope: input.scope,
          scope_key: scopeKey,
          label: first.label === null ? null : redactTextBounded(first.label, 120),
          source: first.source,
          currency: input.currency,
          begin_date: first.date,
          end_date: last.date,
          begin_mv: beginMv === null ? null : round(beginMv, 2),
          end_mv: endMv === null ? null : round(endMv, 2),
          net_flow: round(netFlowSum, 2),
          gain_loss: gainLoss,
          twr_pct: twrPct,
          observed_days: scopeRows.length,
          valid_factor_days: validFactorDays,
          missing_factor_days: missingFactorDays,
          has_pfa_handover: hasPfaHandover,
          ...(input.include_daily
            ? {
                daily_truncated: scopeRows.length > MAX_DAILY_POINTS,
                daily,
              }
            : {}),
        });
      }

      return {
        currency: input.currency,
        scope: input.scope,
        date_range: input.date_range,
        scopes,
      };
    },
  };
}
