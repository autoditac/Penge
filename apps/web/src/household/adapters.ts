import type { AccountSummary } from "../api/schemas";
import { i18n } from "../i18n";
import type {
  HouseholdAliasResponse,
  HouseholdCategoryResponse,
  HouseholdMerchantResponse,
  HouseholdPaymentDetailResponse,
  HouseholdRuleResponse,
  HouseholdTransactionResponse,
  VendorReferenceIndexStatusResponse,
  VendorReferenceSearchResponse,
} from "../api/schemas";
import type {
  HouseholdCategory,
  HouseholdMerchant,
  HouseholdMerchantAlias,
  HouseholdPaymentDetail,
  HouseholdRuleSummary,
  HouseholdTransactionDetail,
  ReviewTransaction,
  UnmatchedHouseholdPaymentDetail,
  VendorIndexStatus,
  VendorReferenceSearchResult,
} from "./types";
import { flattenHouseholdCategories } from "./categories";
import { splitsMatchTransaction } from "./splits";

type MutableCategory = {
  readonly row: HouseholdCategoryResponse;
  readonly children: MutableCategory[];
};

export function householdCategoryTree(
  rows: readonly HouseholdCategoryResponse[],
): readonly HouseholdCategory[] {
  const byId = new Map<string, MutableCategory>();
  for (const row of rows) {
    if (byId.has(row.id)) {
      throw new Error(i18n.t("household:errors.categoryRepeated", { id: row.id }));
    }
    byId.set(row.id, { row, children: [] });
  }

  const roots: MutableCategory[] = [];
  for (const node of byId.values()) {
    if (node.row.parent_id === null) {
      roots.push(node);
      continue;
    }
    const parent = byId.get(node.row.parent_id);
    if (parent === undefined) {
      throw new Error(i18n.t("household:errors.categoryMissingParent", { id: node.row.id }));
    }
    if (parent.row.kind !== node.row.kind) {
      throw new Error(i18n.t("household:errors.categoryParentKind", { id: node.row.id }));
    }
    parent.children.push(node);
  }

  let visited = 0;
  const mapNode = (node: MutableCategory): HouseholdCategory => {
    visited += 1;
    return {
      id: node.row.id,
      label: node.row.name,
      kind: node.row.kind,
      parentId: node.row.parent_id,
      archived: node.row.archived,
      revision: node.row.revision,
      sortOrder: node.row.sort_order,
      children: node.children
        .sort((left, right) => left.row.sort_order - right.row.sort_order)
        .map(mapNode),
    };
  };
  const tree = roots.sort((left, right) => left.row.sort_order - right.row.sort_order).map(mapNode);
  if (visited !== rows.length) {
    throw new Error(i18n.t("household:errors.categoryCycle"));
  }
  return tree;
}

export function mapHouseholdMerchants(
  rows: readonly HouseholdMerchantResponse[],
): readonly HouseholdMerchant[] {
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    identityKind: row.identity_kind,
    confirmed: row.confirmed,
    archived: row.archived,
    revision: row.revision,
    referenceSource: row.reference_source,
    referenceKey: row.reference_key,
    referenceVersion: row.reference_version,
  }));
}

export function mapVendorReferenceStatus(
  row: VendorReferenceIndexStatusResponse,
): VendorIndexStatus {
  return {
    status: row.status,
    sourceId: row.source_id,
    sourceVersion: row.source_version,
    checksum: row.checksum_sha256,
    packageIntegrity: row.package_integrity,
    candidateIntegrity: row.candidate_integrity,
    sourceUrl: row.source_url,
    license: row.license,
    attribution: row.attribution,
    attributionUrl: row.attribution_url,
    sourceGeneratedAt: row.source_generated_at,
    lastCheckedAt: row.last_checked_at,
    lastAttemptAt: row.last_attempt_at,
    lastSuccessAt: row.last_success_at,
    snapshotStartedAt: row.snapshot_started_at,
    snapshotCompletedAt: row.snapshot_completed_at,
    candidateVersion: row.candidate_version,
    activeGenerationId: row.active_generation_id,
    recordCount: row.record_count,
    errorCode: row.error_code,
    errorMessage: row.error_message,
  };
}

export function mapVendorReferenceSearch(
  row: VendorReferenceSearchResponse,
): VendorReferenceSearchResult {
  return {
    matchStatus: row.match_status,
    sourceStatus: row.source_status,
    sourceVersion: row.source_version,
    limit: row.limit,
    truncated: row.truncated,
    candidates: row.matches.map((match) => ({
      sourceKey: match.source_entity_id,
      sourceVersion: match.source_version,
      name: match.label,
      categoryPath: match.category_path,
      aliases: match.aliases,
      sourceUrl: match.source_url,
      license: match.license,
      wikidataId: match.wikidata_id,
      matchKind: match.match_kind,
    })),
  };
}

export function mapHouseholdAliases(
  rows: readonly HouseholdAliasResponse[],
): readonly HouseholdMerchantAlias[] {
  return rows.map((row) => ({
    id: row.id,
    merchantId: row.merchant_id,
    provider: row.provider,
    label: row.normalized,
    normalizedKey: row.normalized,
    confirmed: row.confirmed,
    revision: row.revision,
  }));
}

export function mapHouseholdRules(
  rows: readonly HouseholdRuleResponse[],
  merchants: readonly HouseholdMerchant[],
  categories: readonly HouseholdCategory[],
): readonly HouseholdRuleSummary[] {
  const merchantNames = new Map(merchants.map(({ id, name }) => [id, name]));
  const categoryPaths = new Map(
    flattenHouseholdCategories(categories).map(({ id, path }) => [id, path]),
  );
  const current = new Map<string, HouseholdRuleResponse>();
  for (const row of rows) {
    const key = row.merchant_id ?? JSON.stringify([row.provider, row.normalized]);
    if (row.version > (current.get(key)?.version ?? 0)) current.set(key, row);
  }
  return [...current.values()].map((row) => ({
    id: row.id,
    merchantName:
      row.merchant_id === null
        ? `${row.provider}: ${row.normalized}`
        : (merchantNames.get(row.merchant_id) ?? i18n.t("household:unknownMerchant")),
    categoryPath:
      row.category_id === null
        ? null
        : (categoryPaths.get(row.category_id) ?? i18n.t("household:archivedCategory")),
    treatment: row.treatment ?? "unclassified",
    version: row.version,
    state: row.state,
    explanation: row.explanation,
  }));
}

function normalizedCents(amount: string): bigint | null {
  const trimmed = amount.trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (match === null) {
    return null;
  }
  const sign = match[1] === "-" ? -1n : 1n;
  const whole = BigInt(match[2] ?? "0");
  const fracRaw = match[3] ?? "";
  if (fracRaw.length > 2 && /[^0]/.test(fracRaw.slice(2))) {
    return null;
  }
  const cents = BigInt(fracRaw.slice(0, 2).padEnd(2, "0"));
  return sign * (whole * 100n + cents);
}

function isoDateDays(isoDate: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.slice(0, 10));
  if (match === null) {
    return null;
  }
  return Math.floor(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86_400_000,
  );
}

export function isPayPalProcessorLabel(
  counterparty: string | null,
  description: string | null,
): boolean {
  const text = `${counterparty ?? ""} ${description ?? ""}`.toLocaleLowerCase();
  return text.includes("paypal");
}

export function isMatchingPayPalCandidate(
  bank: {
    readonly date: string;
    readonly amount: string;
    readonly currency: string;
  },
  detail: {
    readonly originalDate: string;
    readonly originalAmount: string;
    readonly originalCurrency: string;
    readonly eventKind: string;
  },
): boolean {
  if (detail.eventKind === "funding") {
    return false;
  }
  if (detail.originalCurrency.toUpperCase() !== bank.currency.toUpperCase()) {
    return false;
  }
  const bankCents = normalizedCents(bank.amount);
  const detailCents = normalizedCents(detail.originalAmount);
  if (bankCents === null || detailCents === null || bankCents !== detailCents) {
    return false;
  }
  const bankDay = isoDateDays(bank.date);
  const detailDay = isoDateDays(detail.originalDate);
  if (bankDay === null || detailDay === null) {
    return false;
  }
  const deltaDays = bankDay - detailDay;
  return deltaDays >= -1 && deltaDays <= 5;
}

function paymentDetailLabel(payment: HouseholdPaymentDetailResponse): string | null {
  const merchant = payment.merchant_name?.trim() ?? "";
  if (merchant !== "") {
    return merchant;
  }
  const reference = payment.reference?.trim() ?? "";
  return reference !== "" ? reference : null;
}

export function mapReviewTransaction(
  row: HouseholdTransactionResponse,
  merchants: readonly HouseholdMerchant[],
  categories: readonly HouseholdCategory[],
  paymentDetails: readonly HouseholdPaymentDetailResponse[] = [],
): ReviewTransaction {
  const classification = row.classification;
  const merchant = merchants.find(({ id }) => id === classification?.merchant_id);
  const categoryPaths = new Map(
    flattenHouseholdCategories(categories).map(({ id, path }) => [id, path]),
  );
  const categoryLabel =
    classification === null
      ? null
      : classification.allocations.length > 0
        ? classification.allocations
            .map(
              ({ category_id }) =>
                categoryPaths.get(category_id) ?? i18n.t("household:archivedCategory"),
            )
            .join(" + ")
        : classification.treatment === "transfer"
          ? i18n.t("household:reviewCategoryLabel.transfer")
          : classification.treatment === "excluded"
            ? i18n.t("household:reviewCategoryLabel.excluded")
            : classification.treatment === "unclassified"
              ? i18n.t("household:reviewCategoryLabel.unclassified")
              : null;
  const allocations = classification?.allocations ?? [];
  const isSplit = allocations.length > 1;
  const categoryId = allocations.length === 1 ? (allocations[0]?.category_id ?? null) : null;
  const treatment = classification?.treatment ?? "unclassified";
  const linkKinds = [...new Set((classification?.links ?? []).map((link) => link.kind))];
  const date = row.ts.slice(0, 10);

  let paypalDetail: ReviewTransaction["paypalDetail"] = null;
  const detailLinks = classification?.detail_links ?? [];
  if (detailLinks.length > 0 && paymentDetails.length > 0) {
    const byId = new Map(paymentDetails.map((detail) => [detail.id, detail]));
    const resolved = detailLinks.map((link) => ({
      link,
      detail: byId.get(link.detail_id),
    }));
    const labels = resolved
      .filter(
        (
          entry,
        ): entry is {
          readonly link: (typeof detailLinks)[number];
          readonly detail: HouseholdPaymentDetailResponse;
        } => entry.detail !== undefined,
      )
      .map(
        ({ detail }) => paymentDetailLabel(detail) ?? i18n.t("household:payments.detailFallback"),
      );
    if (labels.length > 0) {
      const allResolvedAndCurrent =
        classification !== null &&
        !classification.source_changed &&
        !classification.detail_changed &&
        resolved.every(
          ({ link, detail }) => detail !== undefined && link.detail_revision === detail.revision,
        ) &&
        splitsMatchTransaction(
          row.amount,
          detailLinks.map((link) => link.bank_amount),
        );
      paypalDetail = {
        status: allResolvedAndCurrent ? "approved" : "review",
        label: [...new Set(labels)].join(" · "),
      };
    }
  } else if (row.suggested_payment_detail !== null && row.suggested_payment_detail !== undefined) {
    const label = paymentDetailLabel(row.suggested_payment_detail);
    if (label !== null) {
      paypalDetail = { status: "suggested", label };
    }
  }

  return {
    id: row.transaction_id,
    date,
    description: row.description ?? row.counterparty ?? i18n.t("household:bankTransaction"),
    merchant: merchant?.name ?? row.counterparty,
    amount: row.amount,
    currency: row.currency,
    categoryId,
    categoryLabel,
    isSplit,
    treatment,
    linkKinds,
    reviewState:
      classification === null || classification.review_state === "unclassified"
        ? "unclassified"
        : classification.review_state === "needs_review"
          ? "needs_review"
          : "classified",
    assignmentReason: classification?.explanation ?? null,
    manuallyAssigned: classification?.provenance === "manual",
    paypalDetail,
  };
}

export function mapHouseholdTransactionDetail(
  row: HouseholdTransactionResponse,
  accounts: readonly AccountSummary[],
  merchants: readonly HouseholdMerchant[],
  categories: readonly HouseholdCategory[],
  paymentDetails: readonly HouseholdPaymentDetailResponse[],
): HouseholdTransactionDetail {
  const classification = row.classification;
  const transaction = mapReviewTransaction(row, merchants, categories);
  const account = accounts.find(({ account_id }) => account_id === row.account_id);
  const detailRows = new Map(paymentDetails.map((payment) => [payment.id, payment]));
  const splits = classification?.allocations.map((allocation, index) => ({
    id: `${row.transaction_id}:${allocation.category_id}:${index}`,
    categoryId: allocation.category_id,
    amount: allocation.amount,
  }));
  const linkedPaymentDetails: HouseholdPaymentDetail[] = (
    classification?.detail_links ?? []
  ).flatMap((link) => {
    const payment = detailRows.get(link.detail_id);
    if (payment === undefined) {
      return [];
    }
    const current = link.detail_revision === payment.revision;
    return [
      {
        id: payment.id,
        revision: payment.revision,
        status: current ? "approved" : "stale",
        merchant: payment.merchant_name ?? null,
        reference: payment.reference ?? null,
        eventKind: payment.event_kind,
        originalAmount: payment.amount,
        originalCurrency: payment.currency,
        originalDate: payment.ts.slice(0, 10),
        bankAmount: link.bank_amount,
      },
    ];
  });
  return {
    transaction,
    accountLabel: account?.name ?? i18n.t("household:unknownAccount"),
    entityLabel: account?.entity_name ?? i18n.t("household:unknownMember"),
    provider: row.provider,
    sourceCounterparty: row.counterparty,
    merchantId: classification?.merchant_id ?? null,
    identityConfirmed: classification?.identity_confirmed ?? false,
    treatment: classification?.treatment ?? "unclassified",
    classificationRevision: classification?.revision ?? 0,
    provenance: classification?.provenance ?? "none",
    ruleId: classification?.rule_id ?? null,
    explanation: classification?.explanation ?? null,
    sourceChanged: classification?.source_changed ?? false,
    detailChanged: classification?.detail_changed ?? false,
    splits: splits ?? [],
    paymentDetails: linkedPaymentDetails,
  };
}

export function mapUnmatchedPaymentDetail(
  row: HouseholdPaymentDetailResponse,
): UnmatchedHouseholdPaymentDetail {
  return {
    id: row.id,
    revision: row.revision,
    eventKind: row.event_kind,
    merchant: row.merchant_name ?? null,
    reference: row.reference ?? null,
    originalAmount: row.amount,
    originalCurrency: row.currency,
    originalDate: row.ts.slice(0, 10),
  };
}
