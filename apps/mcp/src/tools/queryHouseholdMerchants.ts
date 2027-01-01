/**
 * MCP tool: `query_household_merchants`.
 *
 * Aggregates household spending, refunds, net expenses, and income by merchant
 * over a date window, optionally scoped to a category (recursively including
 * subcategories) or excluding specified categories. Returns exact Decimal
 * strings in both EUR and DKK with FX-completeness metadata, and never returns
 * raw bank payloads or unredacted sensitive identifiers.
 */

import { z } from "zod/v3";

import { ToolDataError } from "../errors.js";
import { redactTextBounded } from "../redact.js";
import type { ToolDefinition } from "../registry.js";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DECIMAL = /^-?\d+(?:\.\d+)?$/;
const SCALE = 8;
const SCALE_FACTOR = 10n ** BigInt(SCALE);

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

const IsoDate = z.string().refine(isValidIsoDate, {
  message: "must be a valid ISO calendar date (YYYY-MM-DD)",
});
const Uuid = z.string().regex(UUID, "must be a UUID");
const UniqueUuids = z
  .array(Uuid)
  .max(50)
  .refine((ids) => new Set(ids).size === ids.length, {
    message: "values must be unique",
  });

const SortBySchema = z.enum([
  "net_expenses_desc",
  "gross_expenses_desc",
  "transaction_count_desc",
  "income_desc",
]);

const InputSchema = z
  .object({
    date_range: z
      .object({ from: IsoDate, to: IsoDate })
      .strict()
      .refine((range) => range.from <= range.to, {
        message: "date_range.from must be on or before date_range.to",
        path: ["from"],
      }),
    category_id: Uuid.optional(),
    category_name: z.string().trim().min(1).max(120).optional(),
    exclude_category_ids: UniqueUuids.optional(),
    account_ids: UniqueUuids.optional(),
    entity_ids: UniqueUuids.optional(),
    sort_by: SortBySchema.default("net_expenses_desc"),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .strict()
  .refine((input) => !(input.category_id !== undefined && input.category_name !== undefined), {
    message: "provide either category_id or category_name, not both",
    path: ["category_name"],
  })
  .refine(
    (input) =>
      (Date.parse(`${input.date_range.to}T00:00:00Z`) -
        Date.parse(`${input.date_range.from}T00:00:00Z`)) /
        86_400_000 <
      4000,
    {
      message: "date_range must contain at most 4000 days",
      path: ["date_range"],
    },
  );

export type QueryHouseholdMerchantsInput = z.infer<typeof InputSchema>;

const CurrencyAmountSchema = z
  .object({
    amount: z.string().regex(DECIMAL).nullable(),
    known_subtotal: z.string().regex(DECIMAL),
    complete: z.boolean(),
    missing_count: z.number().int().nonnegative(),
  })
  .strict();

const CurrencyPairSchema = z
  .object({
    eur: CurrencyAmountSchema,
    dkk: CurrencyAmountSchema,
  })
  .strict();

const TotalsSchema = z
  .object({
    income: CurrencyPairSchema,
    gross_expenses: CurrencyPairSchema,
    refunds: CurrencyPairSchema,
    net_expenses: CurrencyPairSchema,
  })
  .strict();

const MerchantAggregateSchema = z
  .object({
    merchant_label: z.string().min(1).max(120),
    merchant_id: Uuid.nullable(),
    transaction_count: z.number().int().nonnegative(),
    active_months: z.number().int().nonnegative(),
    first_date: IsoDate,
    last_date: IsoDate,
    gross_expenses: CurrencyPairSchema,
    refunds: CurrencyPairSchema,
    net_expenses: CurrencyPairSchema,
    income: CurrencyPairSchema,
    share_of_net_expenses_pct: z.string().regex(DECIMAL).nullable(),
  })
  .strict();

const ResolvedCategorySchema = z
  .object({
    category_id: Uuid,
    name: z.string().min(1).max(200),
    kind: z.string().min(1).max(30),
  })
  .strict();

const OutputSchema = z
  .object({
    generated_at: z.string().datetime(),
    date_range: z.object({ from: IsoDate, to: IsoDate }).strict(),
    resolved_category: ResolvedCategorySchema.nullable(),
    sort_by: SortBySchema,
    total_merchants: z.number().int().nonnegative(),
    truncated: z.boolean(),
    totals: TotalsSchema,
    merchants: z.array(MerchantAggregateSchema).max(100),
  })
  .strict();

export type QueryHouseholdMerchantsOutput = z.infer<typeof OutputSchema>;

export interface HouseholdMerchantsQueryRunner {
  query<R extends Record<string, unknown>>(
    sql: string,
    params: ReadonlyArray<unknown>,
  ): Promise<{ rows: R[] }>;
}

export interface QueryHouseholdMerchantsOptions {
  runner: HouseholdMerchantsQueryRunner;
  now?: () => Date;
}

interface CategoryRow extends Record<string, unknown> {
  category_id: string;
  name: string;
  kind: string;
}

interface MerchantRow extends Record<string, unknown> {
  merchant_id: string | null;
  merchant_label: string;
  transaction_count: string | number;
  active_month_keys: string[] | null;
  first_date: string;
  last_date: string;
  gross_expenses_eur: string;
  gross_expenses_dkk: string;
  missing_gross_eur: string | number;
  missing_gross_dkk: string | number;
  refunds_eur: string;
  refunds_dkk: string;
  missing_refund_eur: string | number;
  missing_refund_dkk: string | number;
  income_eur: string;
  income_dkk: string;
  missing_income_eur: string | number;
  missing_income_dkk: string | number;
}

const CHECK_ACCOUNTS_SQL = `
  SELECT count(*)::int AS count
  FROM public.account
  WHERE id = ANY($1::uuid[])
    AND kind = 'checking'
    AND ($2::uuid[] IS NULL OR entity_id = ANY($2::uuid[]))
`;

const CHECK_CATEGORY_BY_ID_SQL = `
  SELECT category_id::text AS category_id, name, kind
  FROM analytics_staging.stg_raw__household_category
  WHERE category_id = $1::uuid
`;

const CHECK_CATEGORY_BY_NAME_SQL = `
  SELECT category_id::text AS category_id, name, kind
  FROM analytics_staging.stg_raw__household_category
  WHERE lower(trim(name)) = lower(trim($1::text))
  ORDER BY archived ASC, sort_order ASC, category_id ASC
`;

const MERCHANTS_SQL = `
  WITH RECURSIVE category_scope(category_id) AS (
    SELECT c.category_id
    FROM analytics_staging.stg_raw__household_category AS c
    WHERE c.category_id = $3::uuid
    UNION
    SELECT child.category_id
    FROM analytics_staging.stg_raw__household_category AS child
    INNER JOIN category_scope AS parent ON child.parent_id = parent.category_id
  ),
  excluded_scope(category_id) AS (
    SELECT c.category_id
    FROM analytics_staging.stg_raw__household_category AS c
    WHERE $4::uuid[] IS NOT NULL AND c.category_id = ANY($4::uuid[])
    UNION
    SELECT child.category_id
    FROM analytics_staging.stg_raw__household_category AS child
    INNER JOIN excluded_scope AS parent ON child.parent_id = parent.category_id
  ),
  reconciled_detail_merchant AS (
    SELECT
      pdl.transaction_id,
      min(trim(pd.merchant_name)) AS detail_merchant_name
    FROM public.household_payment_detail_link AS pdl
    INNER JOIN public.household_payment_detail AS pd
      ON pdl.detail_id = pd.id
    INNER JOIN (
      SELECT DISTINCT transaction_id, source_amount_native
      FROM analytics_marts.fct_household_report_allocation
      WHERE is_default_scope
        AND as_of BETWEEN $1::date AND $2::date
    ) AS tx ON tx.transaction_id = pdl.transaction_id
    GROUP BY pdl.transaction_id, tx.source_amount_native
    HAVING bool_and(pdl.detail_revision = pd.revision)
      AND sum(pdl.bank_amount) = tx.source_amount_native
      AND bool_and(NULLIF(trim(pd.merchant_name), '') IS NOT NULL)
      AND count(DISTINCT trim(pd.merchant_name)) = 1
  ),
  scoped_rows AS (
    SELECT
      f.transaction_id,
      f.as_of,
      f.merchant_id,
      COALESCE(
        NULLIF(trim(m.name), ''),
        rdm.detail_merchant_name,
        NULLIF(trim(f.counterparty), ''),
        NULLIF(trim(f.description), ''),
        'Unknown'
      ) AS merchant_label,
      CASE
        WHEN f.treatment IN ('expense', 'refund', 'income') THEN f.treatment
        WHEN f.treatment = 'unclassified' AND f.allocation_amount_native > 0 THEN 'income'
        WHEN f.treatment = 'unclassified' AND f.allocation_amount_native < 0 THEN 'expense'
        ELSE NULL
      END AS reporting_treatment,
      f.allocation_amount_eur,
      f.allocation_amount_dkk
    FROM analytics_marts.fct_household_report_allocation AS f
    LEFT JOIN public.household_merchant AS m
      ON m.id = f.merchant_id
    LEFT JOIN reconciled_detail_merchant AS rdm
      ON rdm.transaction_id = f.transaction_id
    WHERE f.is_default_scope
      AND f.as_of BETWEEN $1::date AND $2::date
      AND f.treatment IN ('expense', 'refund', 'income', 'unclassified')
      AND ($5::uuid[] IS NULL OR f.account_id = ANY($5::uuid[]))
      AND ($6::uuid[] IS NULL OR f.entity_id = ANY($6::uuid[]))
      AND (
        $3::uuid IS NULL
        OR f.category_id IN (SELECT category_id FROM category_scope)
      )
      AND (
        $4::uuid[] IS NULL
        OR f.category_id IS NULL
        OR f.category_id NOT IN (SELECT category_id FROM excluded_scope)
      )
  )
  SELECT
    sr.merchant_id::text AS merchant_id,
    sr.merchant_label,
    count(DISTINCT sr.transaction_id)::int AS transaction_count,
    array_agg(DISTINCT to_char(sr.as_of, 'YYYY-MM') ORDER BY to_char(sr.as_of, 'YYYY-MM'))
      AS active_month_keys,
    to_char(min(sr.as_of), 'YYYY-MM-DD') AS first_date,
    to_char(max(sr.as_of), 'YYYY-MM-DD') AS last_date,
    coalesce(
      sum(abs(sr.allocation_amount_eur)) FILTER (WHERE sr.reporting_treatment = 'expense'),
      0::numeric
    )::numeric(24, 8)::text AS gross_expenses_eur,
    coalesce(
      sum(abs(sr.allocation_amount_dkk)) FILTER (WHERE sr.reporting_treatment = 'expense'),
      0::numeric
    )::numeric(24, 8)::text AS gross_expenses_dkk,
    count(*) FILTER (
      WHERE sr.reporting_treatment = 'expense' AND sr.allocation_amount_eur IS NULL
    )::int AS missing_gross_eur,
    count(*) FILTER (
      WHERE sr.reporting_treatment = 'expense' AND sr.allocation_amount_dkk IS NULL
    )::int AS missing_gross_dkk,
    coalesce(
      sum(abs(sr.allocation_amount_eur)) FILTER (WHERE sr.reporting_treatment = 'refund'),
      0::numeric
    )::numeric(24, 8)::text AS refunds_eur,
    coalesce(
      sum(abs(sr.allocation_amount_dkk)) FILTER (WHERE sr.reporting_treatment = 'refund'),
      0::numeric
    )::numeric(24, 8)::text AS refunds_dkk,
    count(*) FILTER (
      WHERE sr.reporting_treatment = 'refund' AND sr.allocation_amount_eur IS NULL
    )::int AS missing_refund_eur,
    count(*) FILTER (
      WHERE sr.reporting_treatment = 'refund' AND sr.allocation_amount_dkk IS NULL
    )::int AS missing_refund_dkk,
    coalesce(
      sum(sr.allocation_amount_eur) FILTER (WHERE sr.reporting_treatment = 'income'),
      0::numeric
    )::numeric(24, 8)::text AS income_eur,
    coalesce(
      sum(sr.allocation_amount_dkk) FILTER (WHERE sr.reporting_treatment = 'income'),
      0::numeric
    )::numeric(24, 8)::text AS income_dkk,
    count(*) FILTER (
      WHERE sr.reporting_treatment = 'income' AND sr.allocation_amount_eur IS NULL
    )::int AS missing_income_eur,
    count(*) FILTER (
      WHERE sr.reporting_treatment = 'income' AND sr.allocation_amount_dkk IS NULL
    )::int AS missing_income_dkk
  FROM scoped_rows AS sr
  WHERE sr.reporting_treatment IS NOT NULL
  GROUP BY sr.merchant_id, sr.merchant_label
  ORDER BY sr.merchant_label ASC, sr.merchant_id ASC NULLS LAST
`;

interface AmountAccumulator {
  known: bigint;
  missing: number;
}

interface MetricAccumulator {
  eur: AmountAccumulator;
  dkk: AmountAccumulator;
}

interface MerchantAccumulator {
  merchant_label: string;
  merchant_id: string | null;
  transaction_count: number;
  active_month_keys: Set<string>;
  first_date: string;
  last_date: string;
  gross_expenses: MetricAccumulator;
  refunds: MetricAccumulator;
  income: MetricAccumulator;
}

function parseDecimal(value: unknown): bigint {
  if (typeof value !== "string" || !DECIMAL.test(value)) {
    throw new ToolDataError("household merchant query returned a non-decimal amount");
  }
  const negative = value.startsWith("-");
  const unsigned = negative ? value.slice(1) : value;
  const [whole, fraction = ""] = unsigned.split(".");
  if (whole === undefined) {
    throw new ToolDataError("household merchant query returned a malformed decimal amount");
  }
  if (fraction.length > SCALE) {
    throw new ToolDataError(`household merchant amount exceeds ${SCALE} decimal places`);
  }
  const scaled = BigInt(whole) * SCALE_FACTOR + BigInt(fraction.padEnd(SCALE, "0") || "0");
  return negative ? -scaled : scaled;
}

function formatDecimal(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const whole = absolute / SCALE_FACTOR;
  const fraction = (absolute % SCALE_FACTOR).toString().padStart(SCALE, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

function parseNonNegativeInt(value: unknown, field: string): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n) || n < 0) {
    throw new ToolDataError(`household merchant query returned invalid ${field}`);
  }
  return n;
}

function emptyMetric(): MetricAccumulator {
  return { eur: { known: 0n, missing: 0 }, dkk: { known: 0n, missing: 0 } };
}

function addMetric(target: MetricAccumulator, source: MetricAccumulator): void {
  target.eur.known += source.eur.known;
  target.eur.missing += source.eur.missing;
  target.dkk.known += source.dkk.known;
  target.dkk.missing += source.dkk.missing;
}

function subtractMetric(left: MetricAccumulator, right: MetricAccumulator): MetricAccumulator {
  return {
    eur: {
      known: left.eur.known - right.eur.known,
      missing: left.eur.missing + right.eur.missing,
    },
    dkk: {
      known: left.dkk.known - right.dkk.known,
      missing: left.dkk.missing + right.dkk.missing,
    },
  };
}

function serializeAmount(acc: AmountAccumulator): z.infer<typeof CurrencyAmountSchema> {
  const known = formatDecimal(acc.known);
  const complete = acc.missing === 0;
  return {
    amount: complete ? known : null,
    known_subtotal: known,
    complete,
    missing_count: acc.missing,
  };
}

function serializeMetric(acc: MetricAccumulator): z.infer<typeof CurrencyPairSchema> {
  return {
    eur: serializeAmount(acc.eur),
    dkk: serializeAmount(acc.dkk),
  };
}

function formatSharePct(part: AmountAccumulator, total: AmountAccumulator): string | null {
  if (part.missing > 0 || total.missing > 0 || total.known <= 0n) {
    return null;
  }
  // Round the absolute magnitude half-up to one decimal place, then restore sign.
  const negative = part.known < 0n;
  const absPart = negative ? -part.known : part.known;
  const absScaled = (absPart * 1000n + total.known / 2n) / total.known;
  const whole = absScaled / 10n;
  const tenth = absScaled % 10n;
  return `${negative && absScaled > 0n ? "-" : ""}${whole}.${tenth}`;
}

export function queryHouseholdMerchantsTool(
  options: QueryHouseholdMerchantsOptions,
): ToolDefinition<QueryHouseholdMerchantsInput, QueryHouseholdMerchantsOutput> {
  return {
    name: "query_household_merchants",
    description:
      "Aggregate household spending, refunds, net expenses, and income by merchant/counterparty over a date range, optionally filtered to one category (including subcategories) by category_id or category_name. Resolves canonical household merchants and reconciled PayPal payment details, returning exact EUR and DKK totals, transaction counts, active month counts, and share of category spending.",
    inputSchema: InputSchema,
    outputSchema: OutputSchema,
    async handler(args) {
      if (args.account_ids && args.account_ids.length > 0) {
        const check = await options.runner.query<{ count: number }>(CHECK_ACCOUNTS_SQL, [
          args.account_ids,
          args.entity_ids ?? null,
        ]);
        const validCount = Number(check.rows[0]?.count ?? 0);
        if (validCount !== args.account_ids.length) {
          throw new ToolDataError(
            "one or more account_ids are not eligible checking accounts in the selected entity scope",
          );
        }
      }

      let resolvedCategory: z.infer<typeof ResolvedCategorySchema> | null = null;
      if (args.category_id !== undefined) {
        const res = await options.runner.query<CategoryRow>(CHECK_CATEGORY_BY_ID_SQL, [
          args.category_id,
        ]);
        const row = res.rows[0];
        if (!row) {
          throw new ToolDataError(`unknown category_id: ${args.category_id}`);
        }
        resolvedCategory = {
          category_id: row.category_id,
          name: redactTextBounded(row.name, 200),
          kind: row.kind,
        };
      } else if (args.category_name !== undefined) {
        const res = await options.runner.query<CategoryRow>(CHECK_CATEGORY_BY_NAME_SQL, [
          args.category_name,
        ]);
        if (res.rows.length === 0) {
          throw new ToolDataError(
            `unknown category_name "${args.category_name}"; call get_household_taxonomy_summary to inspect valid category names and IDs`,
          );
        }
        if (res.rows.length > 1) {
          throw new ToolDataError(
            `ambiguous category_name "${args.category_name}" matched ${res.rows.length} categories; pass category_id instead`,
          );
        }
        const row = res.rows[0]!;
        resolvedCategory = {
          category_id: row.category_id,
          name: redactTextBounded(row.name, 200),
          kind: row.kind,
        };
      }

      const raw = await options.runner.query<MerchantRow>(MERCHANTS_SQL, [
        args.date_range.from,
        args.date_range.to,
        resolvedCategory?.category_id ?? null,
        args.exclude_category_ids && args.exclude_category_ids.length > 0
          ? args.exclude_category_ids
          : null,
        args.account_ids && args.account_ids.length > 0 ? args.account_ids : null,
        args.entity_ids && args.entity_ids.length > 0 ? args.entity_ids : null,
      ]);

      const merged = new Map<string, MerchantAccumulator>();
      for (const row of raw.rows) {
        const label = redactTextBounded(row.merchant_label, 120) || "Unknown";
        const key = `${row.merchant_id ?? ""}\0${label.toLowerCase()}`;
        const rowGross: MetricAccumulator = {
          eur: {
            known: parseDecimal(row.gross_expenses_eur),
            missing: parseNonNegativeInt(row.missing_gross_eur, "missing_gross_eur"),
          },
          dkk: {
            known: parseDecimal(row.gross_expenses_dkk),
            missing: parseNonNegativeInt(row.missing_gross_dkk, "missing_gross_dkk"),
          },
        };
        const rowRefunds: MetricAccumulator = {
          eur: {
            known: parseDecimal(row.refunds_eur),
            missing: parseNonNegativeInt(row.missing_refund_eur, "missing_refund_eur"),
          },
          dkk: {
            known: parseDecimal(row.refunds_dkk),
            missing: parseNonNegativeInt(row.missing_refund_dkk, "missing_refund_dkk"),
          },
        };
        const rowIncome: MetricAccumulator = {
          eur: {
            known: parseDecimal(row.income_eur),
            missing: parseNonNegativeInt(row.missing_income_eur, "missing_income_eur"),
          },
          dkk: {
            known: parseDecimal(row.income_dkk),
            missing: parseNonNegativeInt(row.missing_income_dkk, "missing_income_dkk"),
          },
        };
        const txCount = parseNonNegativeInt(row.transaction_count, "transaction_count");
        const monthKeys = Array.isArray(row.active_month_keys)
          ? row.active_month_keys.filter((m): m is string => typeof m === "string" && m.length > 0)
          : [];

        const existing = merged.get(key);
        if (!existing) {
          merged.set(key, {
            merchant_label: label,
            merchant_id: row.merchant_id,
            transaction_count: txCount,
            active_month_keys: new Set(monthKeys),
            first_date: row.first_date,
            last_date: row.last_date,
            gross_expenses: rowGross,
            refunds: rowRefunds,
            income: rowIncome,
          });
        } else {
          existing.transaction_count += txCount;
          for (const monthKey of monthKeys) {
            existing.active_month_keys.add(monthKey);
          }
          if (row.first_date < existing.first_date) existing.first_date = row.first_date;
          if (row.last_date > existing.last_date) existing.last_date = row.last_date;
          addMetric(existing.gross_expenses, rowGross);
          addMetric(existing.refunds, rowRefunds);
          addMetric(existing.income, rowIncome);
        }
      }

      const totalGross = emptyMetric();
      const totalRefunds = emptyMetric();
      const totalIncome = emptyMetric();

      const entries = [...merged.values()].map((item) => {
        addMetric(totalGross, item.gross_expenses);
        addMetric(totalRefunds, item.refunds);
        addMetric(totalIncome, item.income);
        return {
          ...item,
          net_expenses: subtractMetric(item.gross_expenses, item.refunds),
        };
      });

      const totalNet = subtractMetric(totalGross, totalRefunds);

      entries.sort((a, b) => {
        let diff = 0n;
        if (args.sort_by === "net_expenses_desc") {
          diff = b.net_expenses.eur.known - a.net_expenses.eur.known;
        } else if (args.sort_by === "gross_expenses_desc") {
          diff = b.gross_expenses.eur.known - a.gross_expenses.eur.known;
        } else if (args.sort_by === "income_desc") {
          diff = b.income.eur.known - a.income.eur.known;
        } else {
          const cntDiff = b.transaction_count - a.transaction_count;
          if (cntDiff !== 0) return cntDiff;
          diff = b.net_expenses.eur.known - a.net_expenses.eur.known;
        }
        if (diff !== 0n) return diff > 0n ? 1 : -1;
        return a.merchant_label.localeCompare(b.merchant_label);
      });

      const sliced = entries.slice(0, args.limit);

      return {
        generated_at: (options.now?.() ?? new Date()).toISOString(),
        date_range: args.date_range,
        resolved_category: resolvedCategory,
        sort_by: args.sort_by,
        total_merchants: entries.length,
        truncated: entries.length > sliced.length,
        totals: {
          income: serializeMetric(totalIncome),
          gross_expenses: serializeMetric(totalGross),
          refunds: serializeMetric(totalRefunds),
          net_expenses: serializeMetric(totalNet),
        },
        merchants: sliced.map((item) => ({
          merchant_label: item.merchant_label,
          merchant_id: item.merchant_id,
          transaction_count: item.transaction_count,
          active_months: item.active_month_keys.size,
          first_date: item.first_date,
          last_date: item.last_date,
          gross_expenses: serializeMetric(item.gross_expenses),
          refunds: serializeMetric(item.refunds),
          net_expenses: serializeMetric(item.net_expenses),
          income: serializeMetric(item.income),
          share_of_net_expenses_pct: formatSharePct(item.net_expenses.eur, totalNet.eur),
        })),
      };
    },
  };
}
