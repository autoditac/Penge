/** Typed fetch client for the Penge read API (ADR-0035, ADR-0036).
 *
 * Every response is validated with the zod schemas in `schemas.ts` before it
 * reaches the UI. Failures surface as `PengeApiError` with a machine code.
 */

import type { ZodType } from "zod";

import { i18n } from "../i18n";
import { PengeApiError } from "../errors";
import {
  accountOverviewResponseSchema,
  accountsResponseSchema,
  allocationResponseSchema,
  aspspListResponseSchema,
  benchmarkSeriesResponseSchema,
  benchmarksResponseSchema,
  cashflowSeriesResponseSchema,
  commitResponseSchema,
  connectionListResponseSchema,
  connectionSchema,
  feesResponseSchema,
  freshnessResponseSchema,
  importRowSchema,
  importSessionListSchema,
  importSessionSchema,
  importSessionWithRowsSchema,
  linkResponseSchema,
  metaRefreshResponseSchema,
  netWorthSeriesResponseSchema,
  netWorthTotalSeriesResponseSchema,
  returnsSeriesResponseSchema,
  returnsSummaryResponseSchema,
  suggestionsResponseSchema,
  syncResponseSchema,
} from "./schemas";
import type {
  AccountOverviewResponse,
  AccountSummary,
  AllocationDimension,
  AllocationResponse,
  AspspListResponse,
  BenchmarkInfo,
  BenchmarkSeriesResponse,
  CashflowSeriesResponse,
  CommitResponse,
  Connection,
  ConnectionListResponse,
  FeesResponse,
  FreshnessResponse,
  ImportRow,
  ImportSession,
  ImportSessionList,
  ImportSessionWithRows,
  LinkResponse,
  MetaRefreshResponse,
  NetWorthSeriesResponse,
  NetWorthTotalSeriesResponse,
  NetWorthValuation,
  ReturnsScope,
  ReturnsSeriesResponse,
  ReturnsSummaryResponse,
  SuggestionsResponse,
  SyncResponse,
} from "./schemas";

export function resolveApiBaseUrl(configured: string | undefined, browserOrigin?: string): string {
  const trimmed = configured?.trim() ?? "";
  if (trimmed === "same-origin") {
    if (browserOrigin !== undefined && browserOrigin !== "") {
      return browserOrigin;
    }
    if (typeof window !== "undefined" && window.location.origin !== "") {
      return window.location.origin;
    }
    return "http://127.0.0.1:8000";
  }
  if (trimmed !== "") {
    return trimmed;
  }
  return "http://127.0.0.1:8000";
}

export const apiBaseUrl: string = resolveApiBaseUrl(import.meta.env.VITE_PENGE_API_URL);

/** True when the UI serves deterministic synthetic fixtures instead of the API. */
export const demoMode: boolean = import.meta.env.VITE_PENGE_DEMO === "true";

export type SeriesParams = {
  readonly require_complete_dkk?: boolean;
  readonly require_complete_eur?: boolean;
  readonly since?: string;
  readonly until?: string;
  readonly limit?: number;
};

export type NetWorthSeriesParams = SeriesParams & {
  readonly valuation?: NetWorthValuation;
};

export type QueryValue = boolean | string | number | readonly string[] | undefined;

/** Request complete daily totals in the given currency: days where any
 * non-zero balance lacks that conversion come back as gaps (ADR-0065). */
export function requireCompleteTotals(
  currency: "EUR" | "DKK",
): Pick<SeriesParams, "require_complete_eur" | "require_complete_dkk"> {
  return currency === "EUR" ? { require_complete_eur: true } : { require_complete_dkk: true };
}

// Mirrors the API's MAX_LIMIT; used as the page size when callers set none.
const maxPageSize = 10_000;

type PagedSeries = {
  readonly points: readonly unknown[];
  readonly limit: number;
  readonly offset: number;
  readonly total: number;
};

/** Fetch every page of an offset-paginated series, so a long window is never
 * silently cut at the first page. */
async function getAllPages<T extends PagedSeries>(
  path: string,
  params: Readonly<Record<string, QueryValue>>,
  schema: ZodType<T>,
  label: string,
): Promise<T> {
  const limit = typeof params.limit === "number" ? params.limit : maxPageSize;
  let page = await getJson(path, { ...params, limit, offset: 0 }, schema);
  const points: T["points"][number][] = [...page.points];
  while (points.length < page.total) {
    page = await getJson(path, { ...params, limit, offset: points.length }, schema);
    if (page.points.length === 0) {
      throw new PengeApiError(
        "api_invalid_pagination",
        i18n.t("apiErrors.emptyPage", { label, offset: points.length, total: page.total }),
      );
    }
    points.push(...page.points);
  }
  return { ...page, limit, offset: 0, points, total: points.length };
}

export async function getJson<T>(
  path: string,
  params: Readonly<Record<string, QueryValue>>,
  schema: ZodType<T>,
): Promise<T> {
  return requestJson(path, { params }, schema);
}

export type RequestOptions = {
  readonly method?: string;
  readonly params?: Readonly<Record<string, QueryValue>>;
  readonly jsonBody?: unknown;
  readonly formBody?: FormData;
};

function causeMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** Extract the FastAPI `detail` string from a 4xx/5xx body, if present. */
function errorDetail(payload: unknown): string | null {
  if (typeof payload === "object" && payload !== null && "detail" in payload) {
    const detail = (payload as { detail: unknown }).detail;
    if (typeof detail === "string") {
      return detail;
    }
  }
  return null;
}

export async function requestJson<T>(
  path: string,
  options: RequestOptions,
  schema: ZodType<T>,
): Promise<T> {
  const url = new URL(path, apiBaseUrl);
  for (const [key, value] of Object.entries(options.params ?? {})) {
    if (Array.isArray(value)) {
      for (const item of value) {
        url.searchParams.append(key, item);
      }
    } else if (value !== undefined) {
      url.searchParams.set(key, String(value));
    }
  }

  const headers: Record<string, string> = { Accept: "application/json" };
  let body: BodyInit | undefined;
  if (options.formBody !== undefined) {
    body = options.formBody; // fetch sets the multipart boundary itself
  } else if (options.jsonBody !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.jsonBody);
  }

  let response: Response;
  try {
    response = await fetch(url, { method: options.method ?? "GET", headers, body: body ?? null });
  } catch (cause) {
    throw new PengeApiError(
      "api_unreachable",
      i18n.t("apiErrors.unreachable", { url: apiBaseUrl, cause: causeMessage(cause) }),
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (cause) {
    if (!response.ok) {
      throw new PengeApiError(
        "api_http_error",
        i18n.t("apiErrors.httpStatus", { status: response.status, path }),
        response.status,
      );
    }
    throw new PengeApiError(
      "api_invalid_json",
      i18n.t("apiErrors.invalidJson", { path, cause: causeMessage(cause) }),
      response.status,
    );
  }

  if (!response.ok) {
    const detail = errorDetail(payload);
    throw new PengeApiError(
      "api_http_error",
      detail ?? i18n.t("apiErrors.httpStatus", { status: response.status, path }),
      response.status,
    );
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new PengeApiError(
      "api_schema_mismatch",
      i18n.t("apiErrors.schemaMismatch", { path, cause: parsed.error.message }),
      response.status,
    );
  }
  return parsed.data;
}

export function fetchAccounts(): Promise<readonly AccountSummary[]> {
  return getJson("/accounts", {}, accountsResponseSchema);
}

export type AccountOverviewParams = {
  readonly since: string;
  readonly until: string;
  /** Compare with the last balance on or before this day (default: one month earlier). */
  readonly compare_to?: string;
};

export function fetchAccountOverview(
  params: AccountOverviewParams,
): Promise<AccountOverviewResponse> {
  return getJson("/accounts/overview", params, accountOverviewResponseSchema);
}

export function fetchAllocation(by: AllocationDimension): Promise<AllocationResponse> {
  return getJson("/allocation/current", { by }, allocationResponseSchema);
}

export function fetchNetWorthTotal(
  params: NetWorthSeriesParams,
): Promise<NetWorthTotalSeriesResponse> {
  return getAllPages(
    "/net-worth/daily",
    { group: "total", ...params },
    netWorthTotalSeriesResponseSchema,
    "net-worth total",
  );
}

/** Fetch every account-level point, following the API's offset pagination. */
export function fetchAllNetWorthByAccount(
  params: NetWorthSeriesParams,
): Promise<NetWorthSeriesResponse> {
  return getAllPages(
    "/net-worth/daily",
    { group: "account", ...params },
    netWorthSeriesResponseSchema,
    "account-history",
  );
}

export function fetchCashflowDaily(params: SeriesParams): Promise<CashflowSeriesResponse> {
  return getAllPages("/cashflow/daily", { ...params }, cashflowSeriesResponseSchema, "cashflow");
}

export function fetchFreshness(): Promise<FreshnessResponse> {
  return getJson("/meta/freshness", {}, freshnessResponseSchema);
}

/**
 * Trigger the guarded dbt-only refresh (issue #285, ADR-0046).
 *
 * Does not re-sync bank connections. Resolves only once the shadow build,
 * validation, and atomic promotion have completed; a lock conflict or dbt
 * failure surfaces as a `PengeApiError` (503/502) instead.
 */
export function triggerMetaRefresh(): Promise<MetaRefreshResponse> {
  return requestJson("/meta/refresh", { method: "POST" }, metaRefreshResponseSchema);
}

/* ---- returns, benchmarks, fees (#206) ---- */

export type ReturnsParams = SeriesParams & {
  readonly scope?: ReturnsScope;
  readonly scopeKey?: string;
};

export function fetchReturnsDaily(params: ReturnsParams): Promise<ReturnsSeriesResponse> {
  return getAllPages(
    "/returns/daily",
    {
      scope: params.scope,
      scope_key: params.scopeKey,
      since: params.since,
      until: params.until,
      limit: params.limit,
    },
    returnsSeriesResponseSchema,
    "returns",
  );
}

export function fetchReturnsSummary(params: ReturnsParams): Promise<ReturnsSummaryResponse> {
  return getJson(
    "/returns/summary",
    { scope: params.scope, since: params.since, until: params.until },
    returnsSummaryResponseSchema,
  );
}

export function fetchBenchmarks(): Promise<readonly BenchmarkInfo[]> {
  return getJson("/benchmarks", {}, benchmarksResponseSchema);
}

export function fetchBenchmarkDaily(
  instrumentId: string,
  params: SeriesParams,
): Promise<BenchmarkSeriesResponse> {
  return getAllPages(
    "/benchmarks/daily",
    { instrument_id: instrumentId, ...params },
    benchmarkSeriesResponseSchema,
    "benchmark",
  );
}

export function fetchFees(params: SeriesParams): Promise<FeesResponse> {
  return getJson("/returns/fees", { since: params.since, until: params.until }, feesResponseSchema);
}

/* ---- import sessions (#207/#208) ---- */

export type UploadImportOptions = {
  readonly source?: string | undefined;
  readonly entityName?: string | undefined;
  readonly accountName?: string | undefined;
};

export function uploadImport(
  file: File,
  options: UploadImportOptions = {},
): Promise<ImportSessionWithRows> {
  const form = new FormData();
  form.set("file", file, file.name);
  if (options.source !== undefined && options.source !== "") {
    form.set("source", options.source);
  }
  if (options.entityName !== undefined && options.entityName !== "") {
    form.set("entity_name", options.entityName);
  }
  if (options.accountName !== undefined && options.accountName !== "") {
    form.set("account_name", options.accountName);
  }
  return requestJson("/imports", { method: "POST", formBody: form }, importSessionWithRowsSchema);
}

export function fetchImportSessions(): Promise<ImportSessionList> {
  return getJson("/imports", {}, importSessionListSchema);
}

/** Matches the API's DEFAULT_ROW_LIMIT; MAX_ROW_LIMIT is 10_000. */
const importRowPageSize = 1_000;

/** Fetch a staged session with ALL rows, following `limit`/`offset` pagination
 * until `rows.length === total_rows` so review and commit gating never operate
 * on a partial first page. */
export async function fetchImportSession(sessionId: string): Promise<ImportSessionWithRows> {
  const first = await getJson(
    `/imports/${sessionId}`,
    { limit: importRowPageSize, offset: 0 },
    importSessionWithRowsSchema,
  );
  const rows = [...first.rows];
  while (rows.length < first.total_rows) {
    const page = await getJson(
      `/imports/${sessionId}`,
      { limit: importRowPageSize, offset: rows.length },
      importSessionWithRowsSchema,
    );
    if (page.rows.length === 0) {
      break; // defensive: total_rows shrank mid-pagination (concurrent edit)
    }
    rows.push(...page.rows);
  }
  return { ...first, rows };
}

export type RowPatch = {
  readonly payload?: Record<string, unknown> | undefined;
  readonly excluded?: boolean | undefined;
  readonly mappings?: Record<string, string> | undefined;
  readonly suggestedBy?: string | undefined;
};

export function patchImportRow(
  sessionId: string,
  rowId: string,
  patch: RowPatch,
): Promise<ImportRow> {
  const body: Record<string, unknown> = {};
  if (patch.payload !== undefined) {
    body["payload"] = patch.payload;
  }
  if (patch.excluded !== undefined) {
    body["excluded"] = patch.excluded;
  }
  if (patch.mappings !== undefined) {
    body["mappings"] = patch.mappings;
  }
  if (patch.suggestedBy !== undefined) {
    body["suggested_by"] = patch.suggestedBy;
  }
  return requestJson(
    `/imports/${sessionId}/rows/${rowId}`,
    { method: "PATCH", jsonBody: body },
    importRowSchema,
  );
}

/** Ask the MCP suggestion tool for mapping proposals. The API answers 503
 * when no MCP command is configured — callers must degrade gracefully. */
export function fetchImportSuggestions(sessionId: string): Promise<SuggestionsResponse> {
  return requestJson(
    `/imports/${sessionId}/suggestions`,
    { method: "POST" },
    suggestionsResponseSchema,
  );
}

export type CommitOptions = {
  readonly entityName?: string | undefined;
  readonly accountName?: string | undefined;
};

export function commitImport(
  sessionId: string,
  options: CommitOptions = {},
): Promise<CommitResponse> {
  const body: Record<string, string> = {};
  if (options.entityName !== undefined && options.entityName !== "") {
    body["entity_name"] = options.entityName;
  }
  if (options.accountName !== undefined && options.accountName !== "") {
    body["account_name"] = options.accountName;
  }
  return requestJson(
    `/imports/${sessionId}/commit`,
    { method: "POST", jsonBody: body },
    commitResponseSchema,
  );
}

export function discardImport(sessionId: string): Promise<ImportSession> {
  return requestJson(`/imports/${sessionId}`, { method: "DELETE" }, importSessionSchema);
}

/* ---- bank connections (Enable Banking, #230) ---- */

export function fetchAspsps(): Promise<AspspListResponse> {
  return getJson("/connections/aspsps", {}, aspspListResponseSchema);
}

export function fetchConnections(): Promise<ConnectionListResponse> {
  return getJson("/connections", {}, connectionListResponseSchema);
}

export function startConnectionLink(provider: string, entityName: string): Promise<LinkResponse> {
  return requestJson(
    "/connections/link",
    { method: "POST", jsonBody: { provider, entity_name: entityName } },
    linkResponseSchema,
  );
}

/** Start a fresh consent for an existing connection (ADR-0064). Authorizing
 * the returned `state` keeps the connection and its accounts. */
export function renewConnection(connectionId: string): Promise<LinkResponse> {
  return requestJson(`/connections/${connectionId}/renew`, { method: "POST" }, linkResponseSchema);
}

export type AuthorizeConnectionInput = {
  readonly code: string;
  readonly state?: string | undefined;
};

export function authorizeConnection(input: AuthorizeConnectionInput): Promise<Connection> {
  const body: Record<string, string> = { code: input.code };
  if (input.state !== undefined && input.state !== "") {
    body["state"] = input.state;
  }
  return requestJson(
    "/connections/authorize",
    { method: "POST", jsonBody: body },
    connectionSchema,
  );
}

export function syncConnection(connectionId: string, days?: number): Promise<SyncResponse> {
  return requestJson(
    `/connections/${connectionId}/sync`,
    { method: "POST", params: { days } },
    syncResponseSchema,
  );
}
