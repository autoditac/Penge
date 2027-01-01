/** React Query hook for the annual Penge Wrapped summary (ADR-0080). */

import { useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";

import { demoMode } from "./client";
import { fetchWrappedAnnual } from "./wrappedClient";
import type { WrappedAnnualResponse } from "./wrappedSchemas";

const staleTime = 60_000;

export function useWrappedAnnual(year?: number): UseQueryResult<WrappedAnnualResponse, Error> {
  return useQuery({
    queryKey: ["wrapped", "annual", year ?? "default"],
    queryFn: async () => {
      if (demoMode) {
        const mod = await import("../demo/wrappedFixture");
        return mod.demoWrappedAnnual(year);
      }
      return fetchWrappedAnnual(year);
    },
    staleTime,
  });
}
