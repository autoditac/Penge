import { getJson } from "./client";
import type { HouseholdFilters } from "../household/types";
import {
  householdExpenseDriversSchema,
  householdReimbursementsSchema,
  householdReportCategoriesSchema,
  householdReportSummarySchema,
  householdReportTransactionsSchema,
} from "./schemas";
import type {
  HouseholdExpenseDriversResponse,
  HouseholdReimbursementsResponse,
  HouseholdReportCategoriesResponse,
  HouseholdReportSummaryResponse,
  HouseholdReportTransactionsResponse,
} from "./schemas";

export type ExpenseDriversQueryParams = {
  readonly since: string;
  readonly until: string;
  readonly accountIds: readonly string[];
  readonly entityIds: readonly string[];
  readonly excludeCategoryIds: readonly string[];
  readonly baselineMonths?: number | undefined;
};

export type ReimbursementsQueryParams = {
  readonly categoryIds: readonly string[];
  readonly since?: string | undefined;
  readonly until?: string | undefined;
  readonly accountIds: readonly string[];
  readonly entityIds: readonly string[];
};

function reportParams(
  filters: HouseholdFilters,
): Readonly<Record<string, string | number | readonly string[] | undefined>> {
  return {
    account_id: filters.accountIds,
    category_id: filters.categoryId ?? undefined,
    entity_id: filters.entityIds,
    exclude_category_id:
      filters.excludeCategoryIds !== undefined && filters.excludeCategoryIds.length > 0
        ? filters.excludeCategoryIds
        : undefined,
    granularity: filters.granularity,
    since: filters.since,
    until: filters.until,
  };
}

export function fetchHouseholdReportSummary(
  filters: HouseholdFilters,
): Promise<HouseholdReportSummaryResponse> {
  return getJson("/household/reports/summary", reportParams(filters), householdReportSummarySchema);
}

export function fetchHouseholdReportCategories(
  filters: HouseholdFilters,
): Promise<HouseholdReportCategoriesResponse> {
  return getJson(
    "/household/reports/categories",
    reportParams(filters),
    householdReportCategoriesSchema,
  );
}

export function fetchHouseholdExpenseDrivers(
  params: ExpenseDriversQueryParams,
): Promise<HouseholdExpenseDriversResponse> {
  return getJson(
    "/household/reports/drivers",
    {
      account_id: params.accountIds,
      baseline_months: params.baselineMonths,
      entity_id: params.entityIds,
      exclude_category_id: params.excludeCategoryIds,
      since: params.since,
      until: params.until,
    },
    householdExpenseDriversSchema,
  );
}

export function fetchHouseholdReimbursements(
  params: ReimbursementsQueryParams,
): Promise<HouseholdReimbursementsResponse> {
  return getJson(
    "/household/reports/reimbursements",
    {
      account_id: params.accountIds,
      category_id: params.categoryIds,
      entity_id: params.entityIds,
      since: params.since,
      until: params.until,
    },
    householdReimbursementsSchema,
  );
}

export function fetchHouseholdReportTransactions(
  filters: HouseholdFilters,
  limit: number,
  offset: number,
  search?: string,
): Promise<HouseholdReportTransactionsResponse> {
  return getJson(
    "/household/reports/transactions",
    { ...reportParams(filters), limit, offset, search },
    householdReportTransactionsSchema,
  );
}
