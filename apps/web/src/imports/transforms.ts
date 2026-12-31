/** Pure presentation/transform helpers for the import wizard (tested). */

import type { ImportRow, RowIssue } from "../api/schemas";
import { i18n } from "../i18n";
import { dateTimeFormat, formatExactDecimal } from "../i18n/format";

/** Import sources the wizard offers, in picker order. */
export const SOURCE_IDS = [
  "nordnet_transactions",
  "nordnet_holdings",
  "nordnet_bundle",
  "growney",
  "growney_bundle",
  "pfa",
  "manual_balances",
] as const;

export type SourceId = (typeof SOURCE_IDS)[number];

function isSourceId(source: string): source is SourceId {
  return SOURCE_IDS.some((id) => id === source);
}

/** Human label for a source id in the active language; unknown ids pass through. */
export function sourceLabel(source: string): string {
  return isSourceId(source) ? i18n.t(`imports:sources.${source}`) : source;
}

export type BadgeTone = "good" | "watch" | "critical" | "info";

export type RowBadge = {
  readonly label: string;
  readonly tone: BadgeTone;
};

/** Visual badge for one staged row; exclusion wins over status. */
export function rowBadge(row: Pick<ImportRow, "status" | "excluded">): RowBadge {
  if (row.excluded) {
    return { label: i18n.t("imports:rows.badges.excluded"), tone: "info" };
  }
  switch (row.status) {
    case "ok":
      return { label: i18n.t("imports:rows.badges.ok"), tone: "good" };
    case "warning":
      return { label: i18n.t("imports:rows.badges.duplicate"), tone: "watch" };
    case "error":
      return { label: i18n.t("imports:rows.badges.error"), tone: "critical" };
    default:
      return { label: row.status, tone: "info" };
  }
}

export function summarizeIssues(issues: readonly RowIssue[]): string {
  return issues.map((issue) => issue.detail).join("; ");
}

export function rowSummary(row: Pick<ImportRow, "kind" | "payload" | "issues">): string {
  const issueText = summarizeIssues(row.issues);
  if (issueText !== "") {
    return issueText;
  }
  if (row.kind === "product" && typeof row.payload["balance_dkk"] === "string") {
    return `${String(row.payload["scheme_kind"])} · ${formatExactDecimal(row.payload["balance_dkk"])} DKK`;
  }
  if (row.kind === "policy_summary" && typeof row.payload["closing_balance_dkk"] === "string") {
    return i18n.t("imports:rows.policyBalance", {
      balance: formatExactDecimal(row.payload["closing_balance_dkk"]),
    });
  }
  if (row.kind === "pfa_historical_balance" && typeof row.payload["total_dkk"] === "string") {
    return `${String(row.payload["as_of"] ?? "")} · ${formatExactDecimal(row.payload["total_dkk"])} DKK`;
  }
  if (row.kind === "pfa_contribution" && typeof row.payload["amount_dkk"] === "string") {
    return `${String(row.payload["payment_date"] ?? "")} · ${formatExactDecimal(row.payload["amount_dkk"])} DKK`;
  }
  if (row.kind === "pfa_payout_projection" && row.payload["year"] !== undefined) {
    const rate = formatExactDecimal(String(row.payload["ratepension_pre_tax_dkk"] ?? "0"));
    const liv = formatExactDecimal(String(row.payload["livrente_pre_tax_dkk"] ?? "0"));
    return `${String(row.payload["year"])} · Ratepension ${rate} DKK · Livrente ${liv} DKK`;
  }
  if (
    row.kind === "growney_historical_valuation" &&
    typeof row.payload["market_value_eur"] === "string"
  ) {
    return `${String(row.payload["as_of"] ?? "")} · ${formatExactDecimal(row.payload["market_value_eur"])} EUR`;
  }
  if (row.kind === "cash_balance" && typeof row.payload["cash_balance_eur"] === "string") {
    const depot = String(row.payload["depot_number"] ?? "");
    const asOf = String(row.payload["as_of"] ?? "");
    const currency = String(row.payload["currency"] ?? "EUR");
    return `${depot} · ${asOf} · ${formatExactDecimal(row.payload["cash_balance_eur"])} ${currency}`;
  }
  if (row.kind === "cash_balance" && typeof row.payload["saldo"] === "string") {
    const account = String(row.payload["account_number"] ?? "");
    const asOf = String(row.payload["as_of"] ?? "");
    const currency = String(row.payload["currency"] ?? "DKK");
    return `${account} · ${asOf} · ${formatExactDecimal(row.payload["saldo"])} ${currency}`;
  }
  if (row.kind === "holding" && typeof row.payload["market_value_dkk"] === "string") {
    const { name, quantity, market_value_dkk: marketValue } = row.payload;
    return i18n.t("imports:rows.holding", {
      name: String(name ?? i18n.t("imports:rows.unknownHolding")),
      quantity: formatExactDecimal(String(quantity ?? "—")),
      value: formatExactDecimal(String(marketValue ?? "—")),
    });
  }
  return editableFields(row.payload)
    .slice(0, 4)
    .map((field) => `${field.key}: ${field.value}`)
    .join(" · ");
}

export type EditableField = {
  readonly key: string;
  readonly value: string;
};

function isScalar(value: unknown): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

/** Flat scalar payload fields as editable strings, preserving key order. */
export function editableFields(payload: Readonly<Record<string, unknown>>): EditableField[] {
  return Object.entries(payload)
    .filter((entry): entry is [string, string | number | boolean | null] => isScalar(entry[1]))
    .map(([key, value]) => ({ key, value: value === null ? "" : String(value) }));
}

/** Merge edited string values back over the original payload.
 *
 * Empty strings become `null` (the wire encoding for "unset"); non-scalar
 * fields (nested objects/arrays) are passed through untouched.
 */
export function applyEdits(
  payload: Readonly<Record<string, unknown>>,
  edits: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...payload };
  for (const [key, value] of Object.entries(edits)) {
    next[key] = value === "" ? null : value;
  }
  return next;
}

/** A session page is committable when every included row is non-error.
 *
 * The server enforces this independently; the client check only drives
 * the button state for the rows it can see.
 */
export function canCommit(
  rows: readonly Pick<ImportRow, "status" | "excluded">[],
  allowEmpty = false,
): boolean {
  return (
    (rows.length > 0 || allowEmpty) &&
    (rows.length === 0 || rows.some((row) => !row.excluded)) &&
    rows.every((row) => row.excluded || row.status !== "error")
  );
}

export function shortSha(sha256: string): string {
  return sha256.slice(0, 12);
}

export function formatTimestamp(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) {
    return isoTimestamp;
  }
  return dateTimeFormat({
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(parsed);
}
