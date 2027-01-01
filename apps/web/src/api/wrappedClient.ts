/** Typed client for the annual Penge Wrapped endpoint (ADR-0080). */

import { getJson } from "./client";
import { wrappedAnnualResponseSchema } from "./wrappedSchemas";
import type { WrappedAnnualResponse } from "./wrappedSchemas";

export function fetchWrappedAnnual(year?: number): Promise<WrappedAnnualResponse> {
  return getJson(
    "/wrapped/annual",
    year === undefined ? {} : { year },
    wrappedAnnualResponseSchema,
  );
}
