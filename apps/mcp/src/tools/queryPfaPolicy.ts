/**
 * MCP tool: `query_pfa_policy`.
 *
 * Returns PFA pension policy summaries (opening/closing balances,
 * contributions, returns, settled/unsettled PAL-Skat, ÅOK/ÅOP),
 * monthly balance observations, contribution history, and retirement
 * payout projections (e.g. 2045–2072), with DKK and EUR values using
 * the latest ECB EUR/DKK rate. Raw policy numbers are pseudonymized.
 */

import { createHash } from "node:crypto";
import { z } from "zod/v3";

import type { ToolDefinition } from "../registry.js";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const QUALIFIED_IDENT = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;

const InputSchema = z
  .object({
    include_observations: z.boolean().default(true),
    include_contributions: z.boolean().default(true),
    include_projections: z.boolean().default(true),
    projection_year_from: z.number().int().min(2020).max(2150).optional(),
    projection_year_to: z.number().int().min(2020).max(2150).optional(),
  })
  .strict()
  .refine(
    (input) =>
      input.projection_year_from === undefined ||
      input.projection_year_to === undefined ||
      input.projection_year_from <= input.projection_year_to,
    {
      message: "projection_year_from must be on or before projection_year_to",
      path: ["projection_year_from"],
    },
  );

export type QueryPfaPolicyInput = z.infer<typeof InputSchema>;

const SummarySchema = z
  .object({
    policy_ref: z.string().min(1).max(32),
    period_from: z.string().regex(ISO_DATE),
    as_of: z.string().regex(ISO_DATE),
    opening_balance_dkk: z.number().finite(),
    opening_balance_eur: z.number().finite().nullable(),
    closing_balance_dkk: z.number().finite(),
    closing_balance_eur: z.number().finite().nullable(),
    contributions_dkk: z.number().finite(),
    labour_market_contribution_dkk: z.number().finite(),
    insurance_dkk: z.number().finite(),
    administration_dkk: z.number().finite(),
    other_dkk: z.number().finite(),
    return_dkk: z.number().finite(),
    unsettled_pal_skat_dkk: z.number().finite().nullable(),
    settled_pal_skat_dkk: z.number().finite().nullable(),
    pending_rebate_dkk: z.number().finite().nullable(),
    aaok_dkk: z.number().finite().nullable(),
    aaop_pct: z.number().finite().nullable(),
  })
  .strict();

const BalanceObservationSchema = z
  .object({
    policy_ref: z.string().min(1).max(32),
    as_of: z.string().regex(ISO_DATE),
    total_dkk: z.number().finite(),
    total_eur: z.number().finite().nullable(),
    fleksibel_dkk: z.number().finite().nullable(),
    kundekapital_dkk: z.number().finite().nullable(),
    return_ytd_dkk: z.number().finite().nullable(),
  })
  .strict();

const ContributionSchema = z
  .object({
    policy_ref: z.string().min(1).max(32),
    payment_date: z.string().regex(ISO_DATE),
    period_from: z.string().regex(ISO_DATE).nullable(),
    period_to: z.string().regex(ISO_DATE).nullable(),
    amount_dkk: z.number().finite(),
    amount_eur: z.number().finite().nullable(),
    source: z.string().min(1).max(32),
  })
  .strict();

const PayoutProjectionSchema = z
  .object({
    policy_ref: z.string().min(1).max(32),
    as_of: z.string().regex(ISO_DATE),
    year: z.number().int(),
    age: z.number().int().nullable(),
    ratepension_pre_tax_dkk: z.number().finite(),
    livrente_pre_tax_dkk: z.number().finite(),
    aldersopsparing_pre_tax_dkk: z.number().finite(),
    public_pension_pre_tax_dkk: z.number().finite(),
    total_pre_tax_dkk: z.number().finite(),
    total_pre_tax_eur: z.number().finite().nullable(),
    after_tax_total_dkk: z.number().finite().nullable(),
    after_tax_total_eur: z.number().finite().nullable(),
  })
  .strict();

const OutputSchema = z
  .object({
    source: z.literal("pfa"),
    fx_eur_to_dkk: z.number().finite().nullable(),
    fx_as_of: z.string().regex(ISO_DATE).nullable(),
    summaries: z.array(SummarySchema).max(50),
    balance_observations: z.array(BalanceObservationSchema).max(120),
    contributions: z.array(ContributionSchema).max(120),
    payout_projections: z.array(PayoutProjectionSchema).max(100),
  })
  .strict();

export type QueryPfaPolicyOutput = z.infer<typeof OutputSchema>;

export interface PfaPolicyQueryRunner {
  query<R extends Record<string, unknown>>(
    sql: string,
    params: ReadonlyArray<unknown>,
  ): Promise<{ rows: R[] }>;
}

export interface QueryPfaPolicyOptions {
  runner: PfaPolicyQueryRunner;
  summaryTable?: string;
  observationTable?: string;
  contributionTable?: string;
  projectionTable?: string;
  fxRateTable?: string;
}

function assertQualifiedIdent(value: string, label: string): void {
  if (!QUALIFIED_IDENT.test(value)) {
    throw new Error(
      `${label} must match ${QUALIFIED_IDENT.source} (lowercase schema.table identifier)`,
    );
  }
}

function pseudonymizePolicy(policyNumber: string): string {
  const hash = createHash("sha256").update(`penge-pfa-policy-v1\0${policyNumber}`).digest("hex");
  return `pfa_${hash.slice(0, 8)}`;
}

function toNum(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function dkkToEur(dkk: number | null, eurToDkk: number | null): number | null {
  if (dkk === null || eurToDkk === null || eurToDkk <= 0) return null;
  return round(dkk / eurToDkk, 2);
}

interface FxRow extends Record<string, unknown> {
  rate: string | number;
  as_of: string;
}

interface RawSummaryRow extends Record<string, unknown> {
  policy_number: string;
  period_from: string;
  as_of: string;
  opening_balance_dkk: string | number;
  closing_balance_dkk: string | number;
  contributions_dkk: string | number;
  labour_market_contribution_dkk: string | number;
  insurance_dkk: string | number;
  administration_dkk: string | number;
  other_dkk: string | number;
  return_dkk: string | number;
  unsettled_pal_skat_dkk: string | number | null;
  settled_pal_skat_dkk: string | number | null;
  pending_rebate_dkk: string | number | null;
  aaok_dkk: string | number | null;
  aaop_pct: string | number | null;
}

interface RawObservationRow extends Record<string, unknown> {
  policy_number: string;
  as_of: string;
  total_dkk: string | number;
  fleksibel_dkk: string | number | null;
  kundekapital_dkk: string | number | null;
  return_ytd_dkk: string | number | null;
}

interface RawContributionRow extends Record<string, unknown> {
  policy_number: string;
  payment_date: string;
  period_from: string | null;
  period_to: string | null;
  amount_dkk: string | number;
  source: string;
}

interface RawProjectionRow extends Record<string, unknown> {
  policy_number: string;
  as_of: string;
  year: number | string;
  age: number | string | null;
  ratepension_pre_tax_dkk: string | number;
  livrente_pre_tax_dkk: string | number;
  aldersopsparing_pre_tax_dkk: string | number;
  public_pension_pre_tax_dkk: string | number;
  after_tax_total_dkk: string | number | null;
}

export function queryPfaPolicyTool(
  options: QueryPfaPolicyOptions,
): ToolDefinition<QueryPfaPolicyInput, QueryPfaPolicyOutput> {
  const summaryTable = options.summaryTable ?? "public.pfa_policy_summary";
  const observationTable = options.observationTable ?? "public.pfa_policy_balance_observation";
  const contributionTable = options.contributionTable ?? "public.pfa_policy_contribution";
  const projectionTable = options.projectionTable ?? "public.pfa_payout_projection";
  const fxRateTable = options.fxRateTable ?? "public.fx_rate";

  assertQualifiedIdent(summaryTable, "summaryTable");
  assertQualifiedIdent(observationTable, "observationTable");
  assertQualifiedIdent(contributionTable, "contributionTable");
  assertQualifiedIdent(projectionTable, "projectionTable");
  assertQualifiedIdent(fxRateTable, "fxRateTable");

  return {
    name: "query_pfa_policy",
    description:
      "Read-only PFA pension details in DKK and EUR: policy summaries (balances, returns, " +
      "settled/unsettled PAL-Skat, ÅOK/ÅOP fees), monthly balance history, contributions, " +
      "and projected retirement payouts (ratepension, livrente, aldersopsparing, public pension).",
    inputSchema: InputSchema,
    outputSchema: OutputSchema,
    handler: async (input) => {
      const fxPromise = options.runner.query<FxRow>(
        `
          SELECT rate::float8 AS rate, to_char(as_of, 'YYYY-MM-DD') AS as_of
          FROM ${fxRateTable}
          WHERE base_ccy = 'EUR' AND quote_ccy = 'DKK'
          ORDER BY as_of DESC
          LIMIT 1
        `,
        [],
      );

      const summaryPromise = options.runner.query<RawSummaryRow>(
        `
          SELECT
            policy_number,
            to_char(period_from, 'YYYY-MM-DD') AS period_from,
            to_char(as_of, 'YYYY-MM-DD') AS as_of,
            opening_balance_dkk::float8 AS opening_balance_dkk,
            closing_balance_dkk::float8 AS closing_balance_dkk,
            contributions_dkk::float8 AS contributions_dkk,
            labour_market_contribution_dkk::float8 AS labour_market_contribution_dkk,
            insurance_dkk::float8 AS insurance_dkk,
            administration_dkk::float8 AS administration_dkk,
            other_dkk::float8 AS other_dkk,
            return_dkk::float8 AS return_dkk,
            unsettled_pal_skat_dkk::float8 AS unsettled_pal_skat_dkk,
            settled_pal_skat_dkk::float8 AS settled_pal_skat_dkk,
            pending_rebate_dkk::float8 AS pending_rebate_dkk,
            aaok_dkk::float8 AS aaok_dkk,
            aaop_pct::float8 AS aaop_pct
          FROM ${summaryTable}
          ORDER BY as_of DESC, policy_number ASC
          LIMIT 50
        `,
        [],
      );

      const obsPromise = input.include_observations
        ? options.runner.query<RawObservationRow>(
            `
              SELECT
                policy_number,
                to_char(as_of, 'YYYY-MM-DD') AS as_of,
                total_dkk::float8 AS total_dkk,
                fleksibel_dkk::float8 AS fleksibel_dkk,
                kundekapital_dkk::float8 AS kundekapital_dkk,
                return_ytd_dkk::float8 AS return_ytd_dkk
              FROM ${observationTable}
              ORDER BY as_of DESC, policy_number ASC
              LIMIT 120
            `,
            [],
          )
        : Promise.resolve({ rows: [] as RawObservationRow[] });

      const contribPromise = input.include_contributions
        ? options.runner.query<RawContributionRow>(
            `
              SELECT
                policy_number,
                to_char(payment_date, 'YYYY-MM-DD') AS payment_date,
                to_char(period_from, 'YYYY-MM-DD') AS period_from,
                to_char(period_to, 'YYYY-MM-DD') AS period_to,
                amount_dkk::float8 AS amount_dkk,
                source
              FROM ${contributionTable}
              ORDER BY payment_date DESC, policy_number ASC
              LIMIT 120
            `,
            [],
          )
        : Promise.resolve({ rows: [] as RawContributionRow[] });

      const projPromise = input.include_projections
        ? options.runner.query<RawProjectionRow>(
            `
              WITH latest_proj AS (
                SELECT policy_number, MAX(as_of) AS max_as_of
                FROM ${projectionTable}
                GROUP BY policy_number
              )
              SELECT
                p.policy_number,
                to_char(p.as_of, 'YYYY-MM-DD') AS as_of,
                p.year,
                p.age,
                p.ratepension_pre_tax_dkk::float8 AS ratepension_pre_tax_dkk,
                p.livrente_pre_tax_dkk::float8 AS livrente_pre_tax_dkk,
                p.aldersopsparing_pre_tax_dkk::float8 AS aldersopsparing_pre_tax_dkk,
                p.public_pension_pre_tax_dkk::float8 AS public_pension_pre_tax_dkk,
                p.after_tax_total_dkk::float8 AS after_tax_total_dkk
              FROM ${projectionTable} AS p
              INNER JOIN latest_proj AS lp
                ON lp.policy_number = p.policy_number AND lp.max_as_of = p.as_of
              WHERE ($1::int IS NULL OR p.year >= $1)
                AND ($2::int IS NULL OR p.year <= $2)
              ORDER BY p.year ASC, p.policy_number ASC
              LIMIT 100
            `,
            [input.projection_year_from ?? null, input.projection_year_to ?? null],
          )
        : Promise.resolve({ rows: [] as RawProjectionRow[] });

      const [fxRes, summaryRes, obsRes, contribRes, projRes] = await Promise.all([
        fxPromise,
        summaryPromise,
        obsPromise,
        contribPromise,
        projPromise,
      ]);

      const fxRate = fxRes.rows[0] ? toNum(fxRes.rows[0].rate) : null;
      const fxAsOf = fxRes.rows[0]?.as_of ?? null;

      const summaries = summaryRes.rows.map((row) => {
        const opening = toNum(row.opening_balance_dkk) ?? 0;
        const closing = toNum(row.closing_balance_dkk) ?? 0;
        return {
          policy_ref: pseudonymizePolicy(row.policy_number),
          period_from: row.period_from,
          as_of: row.as_of,
          opening_balance_dkk: round(opening),
          opening_balance_eur: dkkToEur(opening, fxRate),
          closing_balance_dkk: round(closing),
          closing_balance_eur: dkkToEur(closing, fxRate),
          contributions_dkk: round(toNum(row.contributions_dkk) ?? 0),
          labour_market_contribution_dkk: round(toNum(row.labour_market_contribution_dkk) ?? 0),
          insurance_dkk: round(toNum(row.insurance_dkk) ?? 0),
          administration_dkk: round(toNum(row.administration_dkk) ?? 0),
          other_dkk: round(toNum(row.other_dkk) ?? 0),
          return_dkk: round(toNum(row.return_dkk) ?? 0),
          unsettled_pal_skat_dkk:
            row.unsettled_pal_skat_dkk === null
              ? null
              : round(toNum(row.unsettled_pal_skat_dkk) ?? 0),
          settled_pal_skat_dkk:
            row.settled_pal_skat_dkk === null ? null : round(toNum(row.settled_pal_skat_dkk) ?? 0),
          pending_rebate_dkk:
            row.pending_rebate_dkk === null ? null : round(toNum(row.pending_rebate_dkk) ?? 0),
          aaok_dkk: row.aaok_dkk === null ? null : round(toNum(row.aaok_dkk) ?? 0),
          aaop_pct: row.aaop_pct === null ? null : round(toNum(row.aaop_pct) ?? 0, 4),
        };
      });

      const balanceObservations = obsRes.rows.map((row) => {
        const total = toNum(row.total_dkk) ?? 0;
        return {
          policy_ref: pseudonymizePolicy(row.policy_number),
          as_of: row.as_of,
          total_dkk: round(total),
          total_eur: dkkToEur(total, fxRate),
          fleksibel_dkk: row.fleksibel_dkk === null ? null : round(toNum(row.fleksibel_dkk) ?? 0),
          kundekapital_dkk:
            row.kundekapital_dkk === null ? null : round(toNum(row.kundekapital_dkk) ?? 0),
          return_ytd_dkk:
            row.return_ytd_dkk === null ? null : round(toNum(row.return_ytd_dkk) ?? 0),
        };
      });

      const contributions = contribRes.rows.map((row) => {
        const amount = toNum(row.amount_dkk) ?? 0;
        return {
          policy_ref: pseudonymizePolicy(row.policy_number),
          payment_date: row.payment_date,
          period_from: row.period_from,
          period_to: row.period_to,
          amount_dkk: round(amount),
          amount_eur: dkkToEur(amount, fxRate),
          source: row.source,
        };
      });

      const payoutProjections = projRes.rows.map((row) => {
        const ratepension = toNum(row.ratepension_pre_tax_dkk) ?? 0;
        const livrente = toNum(row.livrente_pre_tax_dkk) ?? 0;
        const aldersopsparing = toNum(row.aldersopsparing_pre_tax_dkk) ?? 0;
        const publicPension = toNum(row.public_pension_pre_tax_dkk) ?? 0;
        const totalPreTax = ratepension + livrente + aldersopsparing + publicPension;
        const afterTax = toNum(row.after_tax_total_dkk);
        return {
          policy_ref: pseudonymizePolicy(row.policy_number),
          as_of: row.as_of,
          year: Number(row.year),
          age: row.age === null ? null : Number(row.age),
          ratepension_pre_tax_dkk: round(ratepension),
          livrente_pre_tax_dkk: round(livrente),
          aldersopsparing_pre_tax_dkk: round(aldersopsparing),
          public_pension_pre_tax_dkk: round(publicPension),
          total_pre_tax_dkk: round(totalPreTax),
          total_pre_tax_eur: dkkToEur(totalPreTax, fxRate),
          after_tax_total_dkk: afterTax === null ? null : round(afterTax),
          after_tax_total_eur: dkkToEur(afterTax, fxRate),
        };
      });

      return {
        source: "pfa" as const,
        fx_eur_to_dkk: fxRate === null ? null : round(fxRate, 6),
        fx_as_of: fxAsOf,
        summaries,
        balance_observations: balanceObservations,
        contributions,
        payout_projections: payoutProjections,
      };
    },
  };
}
