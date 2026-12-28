import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { InfiniteData, UseInfiniteQueryResult, UseQueryResult } from "@tanstack/react-query";

import {
  fetchHouseholdExpenseDrivers,
  fetchHouseholdReimbursements,
  fetchHouseholdReportCategories,
  fetchHouseholdReportSummary,
  fetchHouseholdReportTransactions,
} from "./householdReportsClient";
import type {
  ExpenseDriversQueryParams,
  ReimbursementsQueryParams,
} from "./householdReportsClient";
import type { HouseholdFilters } from "../household/types";
import type {
  HouseholdExpenseDriversResponse,
  HouseholdReimbursementsResponse,
  HouseholdReportCategoriesResponse,
  HouseholdReportSummaryResponse,
  HouseholdReportTransactionsResponse,
} from "./schemas";

const staleTime = 30_000;

export function useHouseholdExpenseDrivers(
  params: ExpenseDriversQueryParams,
  enabled = true,
): UseQueryResult<HouseholdExpenseDriversResponse, Error> {
  return useQuery({
    queryKey: ["household", "reports", "drivers", params],
    queryFn: () => fetchHouseholdExpenseDrivers(params),
    staleTime,
    enabled,
  });
}

export function useHouseholdReimbursements(
  params: ReimbursementsQueryParams,
  enabled = true,
): UseQueryResult<HouseholdReimbursementsResponse, Error> {
  return useQuery({
    queryKey: ["household", "reports", "reimbursements", params],
    queryFn: () => fetchHouseholdReimbursements(params),
    staleTime,
    enabled: enabled && params.categoryIds.length > 0,
  });
}

export function useHouseholdReportSummary(
  filters: HouseholdFilters,
  enabled = true,
): UseQueryResult<HouseholdReportSummaryResponse, Error> {
  return useQuery({
    queryKey: ["household", "reports", "summary", filters],
    queryFn: () => fetchHouseholdReportSummary(filters),
    staleTime,
    enabled,
  });
}

export function useHouseholdReportCategories(
  filters: HouseholdFilters,
  enabled = true,
): UseQueryResult<HouseholdReportCategoriesResponse, Error> {
  return useQuery({
    queryKey: ["household", "reports", "categories", filters],
    queryFn: () => fetchHouseholdReportCategories(filters),
    staleTime,
    enabled,
  });
}

export function useHouseholdReportTransactions(
  filters: HouseholdFilters,
  limit: number,
  enabled = true,
): UseInfiniteQueryResult<InfiniteData<HouseholdReportTransactionsResponse>, Error> {
  return useInfiniteQuery({
    queryKey: ["household", "reports", "transactions", filters, limit],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => fetchHouseholdReportTransactions(filters, limit, pageParam),
    getNextPageParam: (lastPage) => {
      const nextOffset = lastPage.offset + lastPage.items.length;
      return nextOffset < lastPage.total ? nextOffset : undefined;
    },
    staleTime,
    enabled,
  });
}
