/** Zod schemas for the annual Penge Wrapped API response (ADR-0080). */

import { z } from "zod";

const numericStringSchema = z.union([z.string(), z.number()]).transform((val) => String(val));
const nullableNumericSchema = numericStringSchema.nullable();

export const wrappedMoneyPairSchema = z.object({
  eur: nullableNumericSchema,
  dkk: nullableNumericSchema,
});

export const wrappedSparklinePointSchema = z.object({
  as_of: z.string(),
  eur: nullableNumericSchema,
  dkk: nullableNumericSchema,
});

export const wrappedHeadlineSchema = z.object({
  start_date: z.string().nullable(),
  end_date: z.string().nullable(),
  start_net_worth: wrappedMoneyPairSchema,
  end_net_worth: wrappedMoneyPairSchema,
  net_worth_delta: wrappedMoneyPairSchema,
  net_worth_delta_eur_pct: nullableNumericSchema,
  net_worth_delta_dkk_pct: nullableNumericSchema,
  peak_date: z.string().nullable(),
  peak_net_worth: wrappedMoneyPairSchema,
  sparkline: z.array(wrappedSparklinePointSchema),
});

export const wrappedAccountHighlightSchema = z.object({
  account_id: z.string(),
  name: z.string(),
  provider: z.string(),
  kind: z.string(),
  end_value: wrappedMoneyPairSchema,
  twr_eur_pct: numericStringSchema.nullable(),
  twr_dkk_pct: numericStringSchema.nullable(),
});

export const wrappedAssetClassSliceSchema = z.object({
  asset_class: z.string(),
  balance: wrappedMoneyPairSchema,
  share_pct: numericStringSchema,
});

export const wrappedWealthEngineSchema = z.object({
  net_contributions: wrappedMoneyPairSchema,
  market_gain: wrappedMoneyPairSchema,
  twr_eur_pct: numericStringSchema.nullable(),
  twr_dkk_pct: numericStringSchema.nullable(),
  invested_twr_eur_pct: numericStringSchema.nullable().optional().default(null),
  invested_twr_dkk_pct: numericStringSchema.nullable().optional().default(null),
  market_months_of_spending: numericStringSchema.nullable(),
  best_account: wrappedAccountHighlightSchema.nullable(),
  asset_classes: z.array(wrappedAssetClassSliceSchema),
});

export const wrappedMonthlySpendSchema = z.object({
  month: z.number().int().min(1).max(12),
  spending: wrappedMoneyPairSchema,
  income: wrappedMoneyPairSchema,
});

export const wrappedCashflowSchema = z.object({
  total_income: wrappedMoneyPairSchema,
  net_spending: wrappedMoneyPairSchema,
  surplus: wrappedMoneyPairSchema,
  savings_rate_pct: numericStringSchema.nullable(),
  avg_monthly_spending: wrappedMoneyPairSchema,
  peak_spending_month: wrappedMonthlySpendSchema.nullable(),
  leanest_spending_month: wrappedMonthlySpendSchema.nullable(),
  monthly: z.array(wrappedMonthlySpendSchema),
});

export const wrappedCategoryRankSchema = z.object({
  category_id: z.string(),
  name: z.string(),
  parent_name: z.string().nullable(),
  amount: wrappedMoneyPairSchema,
  share_pct: nullableNumericSchema,
  tx_count: z.number().int(),
});

export const wrappedMerchantRankSchema = z.object({
  label: z.string(),
  amount: wrappedMoneyPairSchema,
  tx_count: z.number().int(),
});

export const wrappedBiggestDaySchema = z.object({
  day: z.string(),
  amount: wrappedMoneyPairSchema,
  tx_count: z.number().int(),
  top_label: z.string().nullable(),
});

export const wrappedSpendingDnaSchema = z.object({
  top_categories: z.array(wrappedCategoryRankSchema),
  most_frequent_category: wrappedCategoryRankSchema.nullable(),
  top_merchants_by_spend: z.array(wrappedMerchantRankSchema),
  most_visited_merchant: wrappedMerchantRankSchema.nullable(),
  biggest_spending_day: wrappedBiggestDaySchema.nullable(),
  busiest_weekday: z.number().int().min(0).max(6).nullable(),
  busiest_weekday_tx_count: z.number().int(),
  eur_spending_share_pct: numericStringSchema.nullable(),
  dkk_spending_share_pct: numericStringSchema.nullable(),
});

export const wrappedAchievementSchema = z.object({
  code: z.enum([
    "savings_superstar",
    "market_outearned_contributions",
    "net_worth_milestone",
    "double_digit_twr",
    "low_housing_burden",
    "high_classification_hygiene",
  ]),
  value: numericStringSchema,
  unit: z.enum(["pct", "eur", "dkk", "months"]),
  secondary_value: numericStringSchema.nullable(),
});

export const wrappedDkBenchmarkSchema = z.object({
  id: z.enum([
    "dk_net_worth_vs_median",
    "dk_net_worth_vs_mean",
    "dk_savings_rate",
    "dk_annual_spending",
    "dk_groceries_share",
    "dk_housing_share",
  ]),
  household_value: numericStringSchema,
  benchmark_value: numericStringSchema,
  unit: z.enum(["dkk", "pct"]),
  ratio: numericStringSchema.nullable(),
  delta: numericStringSchema,
  direction: z.enum(["higher_is_better", "lower_is_better", "informational"]),
  source_table: z.string(),
  reference_year: z.number().int(),
});

export const wrappedWatchoutSchema = z.object({
  code: z.enum([
    "cash_drag",
    "food_dining_spike",
    "pkv_reimbursement_gap",
    "subscription_creep",
    "shopping_concentration",
    "fee_and_tax_drag",
    "unclassified_residual",
    "single_account_concentration",
  ]),
  severity: z.enum(["high", "medium", "info"]),
  amount: wrappedMoneyPairSchema.nullable(),
  share_pct: numericStringSchema.nullable(),
  count: z.number().int().nullable(),
  months: numericStringSchema.nullable(),
  label: z.string().nullable(),
});

export const wrappedAnnualResponseSchema = z.object({
  year: z.number().int(),
  available_years: z.array(z.number().int()),
  as_of: z.string().nullable(),
  coverage_days: z.number().int(),
  transaction_count: z.number().int(),
  classified_volume_pct: nullableNumericSchema,
  headline: wrappedHeadlineSchema,
  wealth_engine: wrappedWealthEngineSchema,
  cashflow: wrappedCashflowSchema,
  spending_dna: wrappedSpendingDnaSchema,
  achievements: z.array(wrappedAchievementSchema),
  dk_benchmarks: z.array(wrappedDkBenchmarkSchema),
  watchouts: z.array(wrappedWatchoutSchema),
});

export type WrappedAnnualResponse = z.infer<typeof wrappedAnnualResponseSchema>;
export type WrappedAchievement = z.infer<typeof wrappedAchievementSchema>;
export type WrappedDkBenchmark = z.infer<typeof wrappedDkBenchmarkSchema>;
export type WrappedWatchout = z.infer<typeof wrappedWatchoutSchema>;
export type WrappedMoneyPair = z.infer<typeof wrappedMoneyPairSchema>;
