import { z } from "zod/v3";

import { ToolDataError } from "../errors.js";
import { redactTextBounded } from "../redact.js";
import type { ToolDefinition } from "../registry.js";
import { HOUSEHOLD_TRANSACTION_PROVIDERS } from "../sources.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DECIMAL = /^-?\d+(?:\.\d+)?$/;
const ProviderSchema = z.enum(HOUSEHOLD_TRANSACTION_PROVIDERS);
export const DefaultSourceSchema = z
  .enum(["bank_code", "mcc", "reference", "keyword", "transfer_pair"])
  .nullable();
const DEFAULT_MAX_DATE_RANGE_DAYS = 367;
const DEFAULT_MAX_LIMIT = 50;

function createInputSchema(maxDateRangeDays: number, maxLimit: number) {
  return z
    .object({
      source: ProviderSchema.optional(),
      query: z.string().min(2).max(120).optional(),
      category_id: z.string().regex(UUID).optional(),
      account_ids: z.array(z.string().regex(UUID)).max(20).optional(),
      date_range: z
        .object({ from: z.string().date(), to: z.string().date() })
        .strict()
        .refine((range) => range.from <= range.to, {
          message: "date_range.from must be on or before date_range.to",
          path: ["from"],
        })
        .refine(
          (range) =>
            (Date.parse(`${range.to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) /
              86_400_000 <=
            maxDateRangeDays - 1,
          { message: `date_range must contain at most ${maxDateRangeDays} days` },
        ),
      limit: z.number().int().min(1).max(maxLimit).default(25),
      offset: z.number().int().min(0).max(5000).default(0),
    })
    .strict();
}

const TransactionItemSchema = z
  .object({
    stable_id: z.string().regex(UUID),
    source: ProviderSchema,
    account_id: z.string().regex(UUID),
    transaction_date: z.string().date(),
    description: z.string().max(240).nullable(),
    counterparty: z.string().max(240).nullable(),
    amount: z.string().regex(DECIMAL),
    currency: z.enum(["DKK", "EUR"]),
    classification: z
      .object({
        treatment: z.string().max(30),
        review_state: z.enum(["classified", "needs_review", "unclassified"]),
        provenance: z.enum(["manual", "rule", "default"]),
        default_source: DefaultSourceSchema,
        revision: z.number().int().positive(),
        merchant_id: z.string().regex(UUID).nullable(),
        allocation_count: z.number().int().nonnegative(),
      })
      .strict()
      .nullable(),
    latest_audit: z
      .object({
        audit_id: z.string().regex(UUID),
        action: z.string().max(30),
        created_at: z.string().datetime(),
      })
      .strict()
      .nullable(),
  })
  .strict();

function createOutputSchema(maxLimit: number) {
  return z
    .object({
      generated_at: z.string().datetime(),
      limit: z.number().int().min(1).max(maxLimit),
      offset: z.number().int().min(0).max(5000),
      total: z.number().int().nonnegative(),
      items: z.array(TransactionItemSchema).max(maxLimit),
    })
    .strict();
}

const RowSchema = z
  .object({
    stable_id: z.string().regex(UUID),
    source: ProviderSchema,
    account_id: z.string().regex(UUID),
    transaction_date: z.string().date(),
    description: z.string().nullable(),
    counterparty: z.string().nullable(),
    amount: z.string().regex(DECIMAL),
    currency: z.enum(["DKK", "EUR"]),
    treatment: z.string().nullable(),
    review_state: z.enum(["classified", "needs_review", "unclassified"]).nullable(),
    provenance: z.enum(["manual", "rule", "default"]).nullable(),
    default_source: DefaultSourceSchema,
    revision: z.coerce.number().int().positive().nullable(),
    merchant_id: z.string().regex(UUID).nullable(),
    allocation_count: z.coerce.number().int().nonnegative(),
    audit_id: z.string().regex(UUID).nullable(),
    audit_action: z.string().nullable(),
    audit_created_at: z.union([z.date(), z.string()]).nullable(),
    total_count: z.coerce.number().int().nonnegative(),
  })
  .strict();

export type SearchHouseholdTransactionsInput = z.infer<ReturnType<typeof createInputSchema>>;
export type SearchHouseholdTransactionsOutput = z.infer<ReturnType<typeof createOutputSchema>>;

export interface HouseholdTransactionQueryRunner {
  query<R extends Record<string, unknown>>(
    sql: string,
    params: ReadonlyArray<unknown>,
  ): Promise<{ rows: R[] }>;
}

export interface SearchHouseholdTransactionsOptions {
  runner: HouseholdTransactionQueryRunner;
  now?: () => Date;
  maxDateRangeDays?: number;
  maxLimit?: number;
}

/**
 * Effective review state, mirroring `classification_out()` in
 * `src/penge/household/service.py`: an approval is stale (`needs_review`) once
 * the bank source fields captured at classification time drift or any linked
 * payment detail moved past its approved revision.
 */
export const EFFECTIVE_REVIEW_STATE_SQL = `
  CASE
    WHEN c.transaction_id IS NULL THEN NULL
    WHEN c.source_amount IS DISTINCT FROM t.amount
      OR c.source_currency IS DISTINCT FROM a.currency
      OR c.source_ts IS DISTINCT FROM t.ts
      OR c.source_counterparty IS DISTINCT FROM t.counterparty
      OR c.source_kind IS DISTINCT FROM t.kind
      OR EXISTS (
        SELECT 1
        FROM household_payment_detail_link AS drift_link
        INNER JOIN household_payment_detail AS drift_detail
          ON drift_detail.id = drift_link.detail_id
        WHERE drift_link.transaction_id = t.id
          AND drift_detail.revision <> drift_link.detail_revision
      )
      THEN 'needs_review'
    ELSE c.review_state
  END`;

const SEARCH_SQL = `
  WITH RECURSIVE category_scope(id) AS (
    SELECT hc.id
    FROM household_category AS hc
    WHERE hc.id = $7::uuid
    UNION
    SELECT child.id
    FROM household_category AS child
    INNER JOIN category_scope AS parent ON child.parent_id = parent.id
  )
  SELECT
    t.id::text AS stable_id,
    a.provider AS source,
    a.id::text AS account_id,
    to_char((t.ts AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS transaction_date,
    t.description, t.counterparty,
    t.amount::text AS amount,
    a.currency,
    c.treatment,
    ${EFFECTIVE_REVIEW_STATE_SQL} AS review_state,
    c.provenance, c.default_source,
    c.revision,
    c.merchant_id::text AS merchant_id,
    (SELECT count(*)::int FROM household_allocation x WHERE x.transaction_id = t.id)
      AS allocation_count,
    audit.id::text AS audit_id,
    audit.action AS audit_action,
    audit.created_at AS audit_created_at,
    count(*) OVER()::int AS total_count
  FROM transaction AS t
  INNER JOIN account AS a ON a.id = t.account_id
  LEFT JOIN household_classification AS c ON c.transaction_id = t.id
  LEFT JOIN household_merchant AS m ON m.id = c.merchant_id
  LEFT JOIN LATERAL (
    SELECT h.id, h.action, h.created_at
    FROM household_audit AS h
    WHERE h.subject_id = t.id
    ORDER BY h.created_at DESC, h.id DESC
    LIMIT 1
  ) AS audit ON true
  WHERE a.provider = ANY($1::text[])
    AND a.currency IN ('EUR', 'DKK')
    AND ($2::text IS NULL OR a.provider = $2)
    AND (t.ts AT TIME ZONE 'UTC')::date BETWEEN $3::date AND $4::date
    AND ($5::uuid[] IS NULL OR a.id = ANY($5::uuid[]))
    AND (
      $6::text IS NULL
      OR position(lower($6) in lower(concat_ws(' ', t.description, t.counterparty, m.name))) > 0
    )
    AND (
      $7::uuid IS NULL
      OR EXISTS (
        SELECT 1
        FROM household_allocation AS alloc
        WHERE alloc.transaction_id = t.id
          AND alloc.category_id IN (SELECT id FROM category_scope)
      )
    )
  ORDER BY t.ts DESC, t.id DESC
  LIMIT $8 OFFSET $9
`;

const COUNT_SQL = `
  WITH RECURSIVE category_scope(id) AS (
    SELECT hc.id
    FROM household_category AS hc
    WHERE hc.id = $7::uuid
    UNION
    SELECT child.id
    FROM household_category AS child
    INNER JOIN category_scope AS parent ON child.parent_id = parent.id
  )
  SELECT count(*)::int AS total_count
  FROM transaction AS t
  INNER JOIN account AS a ON a.id = t.account_id
  LEFT JOIN household_classification AS c ON c.transaction_id = t.id
  LEFT JOIN household_merchant AS m ON m.id = c.merchant_id
  WHERE a.provider = ANY($1::text[])
    AND a.currency IN ('EUR', 'DKK')
    AND ($2::text IS NULL OR a.provider = $2)
    AND (t.ts AT TIME ZONE 'UTC')::date BETWEEN $3::date AND $4::date
    AND ($5::uuid[] IS NULL OR a.id = ANY($5::uuid[]))
    AND (
      $6::text IS NULL
      OR position(lower($6) in lower(concat_ws(' ', t.description, t.counterparty, m.name))) > 0
    )
    AND (
      $7::uuid IS NULL
      OR EXISTS (
        SELECT 1
        FROM household_allocation AS alloc
        WHERE alloc.transaction_id = t.id
          AND alloc.category_id IN (SELECT id FROM category_scope)
      )
    )
`;

function timestamp(value: Date | string | null): string | null {
  if (value === null) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.valueOf())) {
    throw new ToolDataError("transaction query returned an invalid timestamp");
  }
  return parsed.toISOString();
}

export function searchHouseholdTransactionsTool(
  opts: SearchHouseholdTransactionsOptions,
): ToolDefinition<SearchHouseholdTransactionsInput, SearchHouseholdTransactionsOutput> {
  const maxDateRangeDays = opts.maxDateRangeDays ?? DEFAULT_MAX_DATE_RANGE_DAYS;
  const maxLimit = opts.maxLimit ?? DEFAULT_MAX_LIMIT;
  return {
    name: "search_household_transactions",
    description:
      "Search a bounded date window of EUR/DKK household transactions (optionally filtered by source, account_ids, category_id including subcategories, or free-text query) and return stable IDs, current classification state, and audit references; never raw source payloads.",
    inputSchema: createInputSchema(maxDateRangeDays, maxLimit),
    outputSchema: createOutputSchema(maxLimit),
    async handler(args) {
      const providers = ProviderSchema.options;
      const params = [
        providers,
        args.source ?? null,
        args.date_range.from,
        args.date_range.to,
        args.account_ids ?? null,
        // Case folding happens only in SQL so both sides share PostgreSQL's lower().
        args.query ?? null,
        args.category_id ?? null,
        args.limit,
        args.offset,
      ] as const;
      const countResult = await opts.runner.query(COUNT_SQL, params.slice(0, 7));
      const total = z.coerce
        .number()
        .int()
        .nonnegative()
        .parse(countResult.rows[0]?.total_count ?? 0);
      const result = await opts.runner.query(SEARCH_SQL, params);
      const rows = result.rows.map((raw) => RowSchema.parse(raw));
      return {
        generated_at: (opts.now?.() ?? new Date()).toISOString(),
        limit: args.limit,
        offset: args.offset,
        total,
        items: rows.map((row) => ({
          stable_id: row.stable_id,
          source: row.source,
          account_id: row.account_id,
          transaction_date: row.transaction_date,
          description: row.description === null ? null : redactTextBounded(row.description, 240),
          counterparty: row.counterparty === null ? null : redactTextBounded(row.counterparty, 240),
          amount: row.amount,
          currency: row.currency,
          classification:
            row.treatment === null ||
            row.review_state === null ||
            row.provenance === null ||
            row.revision === null
              ? null
              : {
                  treatment: row.treatment,
                  review_state: row.review_state,
                  provenance: row.provenance,
                  default_source: row.default_source,
                  revision: row.revision,
                  merchant_id: row.merchant_id,
                  allocation_count: row.allocation_count,
                },
          latest_audit:
            row.audit_id === null || row.audit_action === null || row.audit_created_at === null
              ? null
              : {
                  audit_id: row.audit_id,
                  action: row.audit_action,
                  created_at: timestamp(row.audit_created_at)!,
                },
        })),
      };
    },
  };
}
