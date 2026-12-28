/** Live household review and correction surfaces backed by `/household` APIs. */

import { useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";
import Tab from "@mui/material/Tab";
import Tabs from "@mui/material/Tabs";
import Stack from "@mui/material/Stack";
import { useTranslation } from "react-i18next";

import { useAccounts } from "../api/queries";
import {
  useHouseholdExpenseDrivers,
  useHouseholdReimbursements,
  useHouseholdReportCategories,
  useHouseholdReportSummary,
  useHouseholdReportTransactions,
} from "../api/householdReportQueries";
import {
  useApplyHouseholdPreview,
  useControlHouseholdRule,
  useCorrectHouseholdTransaction,
  useCorrectHouseholdTransactions,
  useHouseholdAudit,
  useHouseholdAliases,
  useHouseholdCategories,
  useHouseholdMerchants,
  useHouseholdPaymentDetails,
  useHouseholdPreview,
  useHouseholdRules,
  useHouseholdTransaction,
  useInfiniteHouseholdTransactions,
  usePreviewHouseholdRule,
  useSaveHouseholdAlias,
  useSaveHouseholdCategory,
  useSaveHouseholdMerchant,
  useUndoHouseholdTransaction,
  useUnmatchedHouseholdPaymentDetails,
} from "../api/householdQueries";
import {
  useVendorReferenceIndexStatus,
  useVendorReferenceSearch,
} from "../api/vendorReferenceQueries";
import type { components } from "../api/schema";
import type { HouseholdTransactionResponse } from "../api/schemas";
import { useNotify } from "../components/Notifications";
import { CategoryManagementPanel } from "../components/household/CategoryManagementPanel";
import { HouseholdDashboardView } from "../components/household/HouseholdDashboardView";
import { householdPresetRange } from "../components/household/HouseholdFilters";
import { MerchantManagementPanel } from "../components/household/MerchantManagementPanel";
import { ReimbursementReportView } from "../components/household/ReimbursementReportView";
import { RuleManagementPanel } from "../components/household/RuleManagementPanel";
import { TransactionDetailPanel } from "../components/household/TransactionDetailPanel";
import { TransactionReviewList } from "../components/household/TransactionReviewList";
import type { ReviewStateFilter } from "../components/household/TransactionReviewList";
import { PKV_CATEGORY_ID } from "../household/defaultCategories";
import {
  householdCategoryTree,
  mapHouseholdTransactionDetail,
  mapHouseholdAliases,
  mapReviewTransaction,
  mapUnmatchedPaymentDetail,
  mapHouseholdRules,
  mapHouseholdMerchants,
  mapVendorReferenceSearch,
  mapVendorReferenceStatus,
} from "../household/adapters";
import { flattenHouseholdCategories } from "../household/categories";
import {
  formatExactSourceAmount,
  householdAmountSign,
  isHouseholdClassificationCurrency,
} from "../household/money";
import { householdReportViewData } from "../household/reporting";
import { i18n } from "../i18n";
import { timeframeToday } from "../timeframe";
import type { TimeframeChoice } from "../timeframe";
import { EmptyState, ErrorState, LoadingState, PageHeader, Panel } from "../components/primitives";
import type {
  HouseholdCategory,
  HouseholdFilters,
  HouseholdTreatment,
  InlineCategorySelection,
  TransactionSplitDraft,
} from "../household/types";

type CategoryWrite = components["schemas"]["CategoryWrite"];
type ClassificationWrite = components["schemas"]["ClassificationWrite"];
type PaymentDetailLinkInput = components["schemas"]["PaymentDetailLink-Input"];
type ReconciliationLink = components["schemas"]["ReconciliationLink"];
type SplitInput = components["schemas"]["Split-Input"];

const householdTabs = [
  { path: "/household/report", label: "overview" },
  { path: "/household/reimbursements", label: "reimbursements" },
  { path: "/household", label: "transactions" },
  { path: "/household/categories", label: "categories" },
  { path: "/household/merchants", label: "merchants" },
  { path: "/household/rules", label: "rules" },
] as const;

export function HouseholdPage(): React.JSX.Element {
  const location = useLocation();
  const navigate = useNavigate();
  const { t } = useTranslation("household");
  const selectedTab =
    householdTabs.find(({ path }) => path === location.pathname)?.path ?? "/household/report";
  return (
    <>
      <PageHeader title={t("page.title")} description={t("page.description")} />
      <Tabs
        value={selectedTab}
        onChange={(_event, value: string) => navigate(value)}
        variant="scrollable"
        scrollButtons="auto"
        aria-label={t("page.tabsLabel")}
      >
        {householdTabs.map(({ path, label }) => (
          <Tab key={path} value={path} label={t(`tabs.${label}`)} sx={{ minHeight: 48 }} />
        ))}
      </Tabs>
      {selectedTab === "/household/categories" ? (
        <HouseholdCategoriesPage />
      ) : selectedTab === "/household/merchants" ? (
        <HouseholdMerchantsPage />
      ) : selectedTab === "/household/rules" ? (
        <HouseholdRulesPage />
      ) : selectedTab === "/household/reimbursements" ? (
        <HouseholdReimbursementsPage />
      ) : selectedTab === "/household/report" ? (
        <HouseholdDashboardPage />
      ) : (
        <HouseholdReviewPage />
      )}
    </>
  );
}

const hidePkvReportStorageKey = "penge.household.hidePkvReport";

function readHidePkvReport(): boolean {
  try {
    const raw = window.localStorage.getItem(hidePkvReportStorageKey);
    if (raw === null) {
      return true;
    }
    return raw !== "false";
  } catch {
    return true;
  }
}

function writeHidePkvReport(hide: boolean): void {
  try {
    window.localStorage.setItem(hidePkvReportStorageKey, hide ? "true" : "false");
  } catch {
    // Ignore storage quota / private-mode errors.
  }
}

function HouseholdDashboardPage(): React.JSX.Element {
  const { t } = useTranslation("household");
  const navigate = useNavigate();
  const accounts = useAccounts();
  const categoriesQuery = useHouseholdCategories();
  const [filters, setFilters] = useState<HouseholdFilters>(() => initialHouseholdFilters());
  const [timeframePreset, setTimeframePreset] = useState<TimeframeChoice>("last-3-months");
  const [drilldownFilters, setDrilldownFilters] = useState<HouseholdFilters | null>(null);
  const [hidePkv, setHidePkv] = useState<boolean>(() => readHidePkvReport());
  const transactionLimit = 100;
  const hasPkvCategory = (categoriesQuery.data ?? []).some(({ id }) => id === PKV_CATEGORY_ID);
  const effectiveExcludeCategoryIds = hidePkv && hasPkvCategory ? [PKV_CATEGORY_ID] : [];
  const effectiveFilters: HouseholdFilters = {
    ...filters,
    excludeCategoryIds: effectiveExcludeCategoryIds,
  };
  const categoriesReady = categoriesQuery.data !== undefined;
  const report = useHouseholdReportSummary(effectiveFilters, categoriesReady);
  const categoryReport = useHouseholdReportCategories(effectiveFilters, categoriesReady);
  const driversReport = useHouseholdExpenseDrivers(
    {
      since: filters.since,
      until: filters.until,
      accountIds: filters.accountIds,
      entityIds: filters.entityIds,
      excludeCategoryIds: effectiveExcludeCategoryIds,
      baselineMonths: 12,
    },
    categoriesReady,
  );
  const activeDrilldown: HouseholdFilters =
    drilldownFilters !== null
      ? { ...drilldownFilters, excludeCategoryIds: effectiveExcludeCategoryIds }
      : effectiveFilters;
  const reportTransactions = useHouseholdReportTransactions(
    activeDrilldown,
    transactionLimit,
    categoriesReady && drilldownFilters !== null,
  );

  const prerequisiteError = accounts.error ?? categoriesQuery.error ?? null;
  if (prerequisiteError !== null) {
    return (
      <ErrorState
        label={t("labels.report")}
        error={prerequisiteError}
        onRetry={() => {
          void accounts.refetch();
          void categoriesQuery.refetch();
        }}
      />
    );
  }
  if (accounts.isPending || categoriesQuery.isPending) {
    return <LoadingState label={t("labels.report")} />;
  }
  const reportError = report.error ?? categoryReport.error ?? null;
  if (reportError !== null) {
    return (
      <ErrorState
        label={t("labels.report")}
        error={reportError}
        onRetry={() => {
          void report.refetch();
          void categoryReport.refetch();
        }}
      />
    );
  }
  if (report.isPending || categoryReport.isPending) {
    return <LoadingState label={t("labels.report")} />;
  }
  if (
    accounts.data === undefined ||
    categoriesQuery.data === undefined ||
    report.data === undefined ||
    categoryReport.data === undefined
  ) {
    return (
      <ErrorState
        label={t("labels.report")}
        error={new Error(t("errors.reportMissing"))}
        onRetry={() => {
          void accounts.refetch();
          void categoriesQuery.refetch();
          void report.refetch();
          void categoryReport.refetch();
        }}
      />
    );
  }
  const categories = householdCategoryTree(categoriesQuery.data);
  const flatCategories = flattenHouseholdCategories(categories);
  const filterOptions = {
    accounts: accounts.data
      .filter(({ reporting_kind }) => reporting_kind === "checking")
      .map(({ account_id, name, entity_name }) => ({
        id: account_id,
        label: `${name} · ${entity_name}`,
      })),
    householdMembers: [
      ...new Map(
        accounts.data
          .filter(({ reporting_kind }) => reporting_kind === "checking")
          .map(({ entity_id, entity_name }) => [entity_id, entity_name]),
      ).entries(),
    ].map(([id, label]) => ({ id, label })),
    categories: flatCategories.map(({ id, path }) => ({
      id,
      label: path,
    })),
  };
  const viewData = householdReportViewData(report.data, categoryReport.data);
  const onDrilldown = (next: HouseholdFilters): void => {
    if (next.since !== filters.since || next.until !== filters.until) {
      setTimeframePreset("custom");
    }
    setFilters(next);
    setDrilldownFilters(next);
  };
  return (
    <HouseholdDashboardView
      filters={effectiveFilters}
      timeframePreset={timeframePreset}
      filterOptions={filterOptions}
      report={viewData}
      showPkvToggle={hasPkvCategory}
      hidePkv={hidePkv}
      onHidePkvChange={(nextHide) => {
        setHidePkv(nextHide);
        writeHidePkvReport(nextHide);
        if (nextHide && filters.categoryId === PKV_CATEGORY_ID) {
          setFilters({ ...filters, categoryId: null });
          setDrilldownFilters(null);
        }
      }}
      onReviewUnclassified={() => navigate("/household?status=unclassified")}
      onFiltersChange={(next, preset) => {
        if (next.categoryId === PKV_CATEGORY_ID && hidePkv) {
          setHidePkv(false);
          writeHidePkvReport(false);
        }
        setFilters(next);
        setTimeframePreset(preset);
        setDrilldownFilters(null);
      }}
      onDrilldown={onDrilldown}
      driversData={driversReport.data}
      driversLoading={driversReport.isPending}
      driversError={driversReport.error}
      onRetryDrivers={() => void driversReport.refetch()}
      showTransactions={drilldownFilters !== null}
      transactions={reportTransactions.data?.pages.flatMap(({ items }) => items)}
      transactionTotal={reportTransactions.data?.pages.at(-1)?.total}
      transactionOffset={
        reportTransactions.data?.pages
          .slice(0, -1)
          .reduce((total, page) => total + page.items.length, 0) ?? 0
      }
      transactionsLoading={reportTransactions.isPending}
      transactionsError={reportTransactions.error}
      onRetryTransactions={() => void reportTransactions.refetch()}
      onLoadMoreTransactions={() => {
        void reportTransactions.fetchNextPage();
      }}
    />
  );
}

function initialHouseholdFilters(): HouseholdFilters {
  return {
    ...householdPresetRange("last-3-months", timeframeToday()),
    granularity: "month",
    accountIds: [],
    entityIds: [],
    categoryId: null,
  };
}

const reimbursementCategoriesStorageKey = "penge.household.reimbursementCategoryIds";

function readReimbursementCategories(): readonly string[] | null {
  try {
    const raw = window.localStorage.getItem(reimbursementCategoriesStorageKey);
    if (raw === null) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : null;
  } catch {
    return null;
  }
}

function writeReimbursementCategories(ids: readonly string[]): void {
  try {
    window.localStorage.setItem(reimbursementCategoriesStorageKey, JSON.stringify(ids));
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

function defaultReimbursementCategoryIds(
  categories: readonly HouseholdCategory[],
): readonly string[] {
  const health = categories.find(
    (category) =>
      category.kind === "expense" &&
      !category.archived &&
      (category.label.toLocaleLowerCase() === "health" ||
        category.label.toLocaleLowerCase() === "gesundheit"),
  );
  if (health !== undefined) {
    const activeChildren = health.children.filter((child) => !child.archived);
    const matching = activeChildren.find((child) =>
      /pkv|beihilfe|debeka|erstatt|reimburs/i.test(child.label),
    );
    if (matching !== undefined) {
      return [matching.id];
    }
    if (activeChildren.length > 0 && activeChildren[0] !== undefined) {
      return [activeChildren[0].id];
    }
    return [health.id];
  }
  const firstExpense = categories.find(
    (category) => category.kind === "expense" && !category.archived,
  );
  return firstExpense === undefined ? [] : [firstExpense.id];
}

function HouseholdReimbursementsPage(): React.JSX.Element {
  const { t } = useTranslation("household");
  const navigate = useNavigate();
  const accounts = useAccounts();
  const categoriesQuery = useHouseholdCategories();
  const [savedCategoryIds, setSavedCategoryIds] = useState<readonly string[] | null>(() =>
    readReimbursementCategories(),
  );
  const [selectedEntityIds, setSelectedEntityIds] = useState<readonly string[]>([]);
  const [selectedYear, setSelectedYear] = useState<number | null>(null);

  const categoryTree =
    categoriesQuery.data === undefined ? [] : householdCategoryTree(categoriesQuery.data);
  const flatCategories = flattenHouseholdCategories(categoryTree);
  const validExpenseIds = new Set(
    flatCategories.filter(({ kind }) => kind === "expense").map(({ id }) => id),
  );
  const selectedCategoryIds =
    categoriesQuery.data === undefined
      ? []
      : savedCategoryIds === null
        ? defaultReimbursementCategoryIds(categoryTree)
        : savedCategoryIds.filter((id) => validExpenseIds.has(id));

  const yearBounds =
    selectedYear === null
      ? { since: undefined, until: timeframeToday() }
      : { since: `${selectedYear}-01-01`, until: `${selectedYear}-12-31` };

  const allYearsQuery = useHouseholdReimbursements(
    {
      categoryIds: selectedCategoryIds,
      until: timeframeToday(),
      accountIds: [],
      entityIds: selectedEntityIds,
    },
    categoriesQuery.data !== undefined && selectedCategoryIds.length > 0,
  );
  const reportQuery = useHouseholdReimbursements(
    {
      categoryIds: selectedCategoryIds,
      since: yearBounds.since,
      until: yearBounds.until,
      accountIds: [],
      entityIds: selectedEntityIds,
    },
    categoriesQuery.data !== undefined && selectedCategoryIds.length > 0 && selectedYear !== null,
  );
  const activeQuery = selectedYear === null ? allYearsQuery : reportQuery;

  const baseError = accounts.error ?? categoriesQuery.error ?? null;
  if (accounts.isPending || categoriesQuery.isPending) {
    return <LoadingState label={t("reimbursements.loading")} />;
  }
  if (baseError !== null) {
    return (
      <ErrorState
        label={t("reimbursements.loading")}
        error={baseError}
        onRetry={() => {
          void accounts.refetch();
          void categoriesQuery.refetch();
        }}
      />
    );
  }
  if (accounts.data === undefined || categoriesQuery.data === undefined) {
    return (
      <ErrorState
        label={t("reimbursements.loading")}
        error={new Error(t("errors.reportMissing"))}
        onRetry={() => {
          void accounts.refetch();
          void categoriesQuery.refetch();
        }}
      />
    );
  }

  const selectedSet = new Set(selectedCategoryIds);
  const categoryOptions = flatCategories
    .filter(({ id, kind, archived }) => kind === "expense" && (!archived || selectedSet.has(id)))
    .map(({ id, path, archived }) => ({
      id,
      label: archived ? `${path}${t("archivedSuffix")}` : path,
    }));
  const memberOptions = [
    ...new Map(
      accounts.data
        .filter(({ reporting_kind }) => reporting_kind === "checking")
        .map(({ entity_id, entity_name }) => [entity_id, entity_name]),
    ).entries(),
  ].map(([id, label]) => ({ id, label }));

  const selectedNodesAreSubcategories =
    selectedCategoryIds.length > 0 &&
    selectedCategoryIds.every((id) =>
      categoriesQuery.data.some((row) => row.id === id && row.parent_id !== null),
    );
  const availableYears = (allYearsQuery.data?.years ?? []).map(({ year }) => year);

  return (
    <ReimbursementReportView
      categoryOptions={categoryOptions}
      selectedCategoryIds={selectedCategoryIds}
      onSelectedCategoryIdsChange={(ids) => {
        setSavedCategoryIds(ids);
        writeReimbursementCategories(ids);
        setSelectedYear(null);
      }}
      memberOptions={memberOptions}
      selectedEntityIds={selectedEntityIds}
      onSelectedEntityIdsChange={setSelectedEntityIds}
      selectedYear={selectedYear}
      onSelectedYearChange={setSelectedYear}
      availableYears={availableYears}
      showSetupHint={!selectedNodesAreSubcategories}
      onManageCategories={() => navigate("/household/categories")}
      data={activeQuery.data}
      loading={selectedCategoryIds.length > 0 && activeQuery.isPending}
      error={activeQuery.error}
      onRetry={() => void activeQuery.refetch()}
    />
  );
}

function HouseholdCategoriesPage(): React.JSX.Element {
  const { t } = useTranslation("household");
  const categories = useHouseholdCategories();
  const saveCategory = useSaveHouseholdCategory();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const notify = useNotify();

  if (categories.isPending) {
    return <LoadingState label={t("labels.categories")} />;
  }
  if (categories.isError) {
    return (
      <ErrorState
        label={t("labels.categories")}
        error={categories.error}
        onRetry={() => void categories.refetch()}
      />
    );
  }

  const categoryTree = householdCategoryTree(categories.data);
  return (
    <CategoryManagementPanel
      categories={categoryTree}
      selectedId={selectedId}
      saving={saveCategory.isPending}
      error={saveCategory.error?.message ?? null}
      onSelect={setSelectedId}
      onSave={(categoryId, values) => {
        const body: CategoryWrite = {
          archived: values.archived,
          expected_revision: values.expectedRevision,
          kind: values.kind,
          name: values.name,
          parent_id: values.parentId,
          sort_order: values.sortOrder,
        };
        saveCategory.mutate(
          { id: categoryId, body },
          {
            onSuccess: () => notify(t("notify.categorySaved"), "success"),
            onError: (error) => notify(error.message, "error"),
          },
        );
      }}
    />
  );
}

function HouseholdMerchantsPage(): React.JSX.Element {
  const { t } = useTranslation("household");
  const merchantResponse = useHouseholdMerchants();
  const aliasResponse = useHouseholdAliases();
  const saveMerchant = useSaveHouseholdMerchant();
  const saveAlias = useSaveHouseholdAlias();
  const vendorStatusResponse = useVendorReferenceIndexStatus();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [referenceQuery, setReferenceQuery] = useState<string | null>(null);
  const referenceSearchResponse = useVendorReferenceSearch(referenceQuery);
  const notify = useNotify();

  if (merchantResponse.isPending || aliasResponse.isPending) {
    return <LoadingState label={t("labels.merchants")} />;
  }
  const error = merchantResponse.error ?? aliasResponse.error;
  if (error !== null) {
    return (
      <ErrorState
        label={t("labels.merchants")}
        error={error}
        onRetry={() => {
          void merchantResponse.refetch();
          void aliasResponse.refetch();
        }}
      />
    );
  }
  if (merchantResponse.data === undefined || aliasResponse.data === undefined) {
    return (
      <ErrorState
        label={t("labels.merchants")}
        error={new Error(t("errors.merchantsMissing"))}
        onRetry={() => {
          void merchantResponse.refetch();
          void aliasResponse.refetch();
        }}
      />
    );
  }

  const merchantRows = mapHouseholdMerchants(merchantResponse.data);
  const aliasRows = mapHouseholdAliases(aliasResponse.data);
  return (
    <MerchantManagementPanel
      merchants={merchantRows}
      aliases={aliasRows}
      selectedMerchantId={selectedId}
      vendorStatus={
        vendorStatusResponse.data === undefined
          ? undefined
          : mapVendorReferenceStatus(vendorStatusResponse.data)
      }
      vendorStatusLoading={vendorStatusResponse.isPending}
      vendorStatusError={vendorStatusResponse.error?.message ?? null}
      saving={saveMerchant.isPending || saveAlias.isPending}
      error={saveMerchant.error?.message ?? saveAlias.error?.message ?? null}
      referenceSearch={
        referenceSearchResponse.data === undefined
          ? null
          : mapVendorReferenceSearch(referenceSearchResponse.data)
      }
      referenceSearchLoading={referenceSearchResponse.isFetching}
      referenceSearchError={referenceSearchResponse.error?.message ?? null}
      onSelectMerchant={setSelectedId}
      onSearchReference={(query) => setReferenceQuery(query)}
      onSelectReference={(candidate) => {
        const merchant = merchantRows.find(({ id }) => id === selectedId);
        if (merchant === undefined) {
          notify(t("notify.selectMerchantBeforeLink"), "error");
          return;
        }
        saveMerchant.mutate(
          {
            id: merchant.id,
            body: {
              archived: merchant.archived,
              confirmed: merchant.confirmed,
              expected_revision: merchant.revision,
              identity_kind: merchant.identityKind,
              name: merchant.name,
              reference_key: candidate.sourceKey,
              reference_source: "name-suggestion-index",
              reference_version: candidate.sourceVersion,
            },
          },
          {
            onSuccess: () => notify(t("notify.referenceLinked"), "success"),
            onError: (mutationError) => notify(mutationError.message, "error"),
          },
        );
      }}
      onCreateMerchant={(update) => {
        saveMerchant.mutate(
          {
            id: null,
            body: {
              archived: false,
              confirmed: update.confirmed,
              expected_revision: 0,
              identity_kind: update.identityKind,
              name: update.name,
            },
          },
          {
            onSuccess: (merchant) => {
              setSelectedId(merchant.id);
              notify(t("notify.merchantCreated"), "success");
            },
            onError: (mutationError) => notify(mutationError.message, "error"),
          },
        );
      }}
      onSaveMerchant={(merchantId, expectedRevision, update) => {
        const merchant = merchantRows.find(({ id }) => id === merchantId);
        if (merchant === undefined) {
          notify(t("notify.merchantGoneBeforeSave"), "error");
          return;
        }
        saveMerchant.mutate(
          {
            id: merchantId,
            body: {
              archived: merchant.archived,
              confirmed: update.confirmed,
              expected_revision: expectedRevision,
              identity_kind: update.identityKind,
              name: update.name,
              reference_key: merchant.referenceKey,
              reference_source: merchant.referenceSource,
              reference_version: merchant.referenceVersion,
            },
          },
          {
            onSuccess: () => notify(t("notify.merchantSaved"), "success"),
            onError: (mutationError) => notify(mutationError.message, "error"),
          },
        );
      }}
      onArchiveMerchant={(merchantId, expectedRevision) => {
        const merchant = merchantRows.find(({ id }) => id === merchantId);
        if (merchant === undefined) {
          notify(t("notify.merchantGoneBeforeArchive"), "error");
          return;
        }
        saveMerchant.mutate(
          {
            id: merchantId,
            body: {
              archived: true,
              confirmed: merchant.confirmed,
              expected_revision: expectedRevision,
              identity_kind: merchant.identityKind,
              name: merchant.name,
              reference_key: merchant.referenceKey,
              reference_source: merchant.referenceSource,
              reference_version: merchant.referenceVersion,
            },
          },
          {
            onSuccess: () => notify(t("notify.merchantArchived"), "success"),
            onError: (mutationError) => notify(mutationError.message, "error"),
          },
        );
      }}
      onSaveAlias={(alias, update) => {
        saveAlias.mutate(
          {
            id: alias?.id ?? null,
            body: {
              confirmed: update.confirmed,
              expected_revision: alias?.revision ?? 0,
              label: update.label,
              merchant_id: update.merchantId,
              provider: update.provider,
            },
          },
          {
            onSuccess: () => notify(t("notify.aliasSaved"), "success"),
            onError: (mutationError) => notify(mutationError.message, "error"),
          },
        );
      }}
    />
  );
}

function HouseholdRulesPage(): React.JSX.Element {
  const { t } = useTranslation("household");
  const ruleResponse = useHouseholdRules();
  const merchantResponse = useHouseholdMerchants();
  const categoryResponse = useHouseholdCategories();
  const controlRule = useControlHouseholdRule();
  const createPreview = usePreviewHouseholdRule();
  const applyPreview = useApplyHouseholdPreview();
  const [previewId, setPreviewId] = useState<string | null>(null);
  const previewQuery = useHouseholdPreview(previewId);
  const notify = useNotify();

  const initialError =
    ruleResponse.error ?? merchantResponse.error ?? categoryResponse.error ?? null;
  if (ruleResponse.isPending || merchantResponse.isPending || categoryResponse.isPending) {
    return <LoadingState label={t("labels.rules")} />;
  }
  if (initialError !== null) {
    return (
      <ErrorState
        label={t("labels.rules")}
        error={initialError}
        onRetry={() => {
          void ruleResponse.refetch();
          void merchantResponse.refetch();
          void categoryResponse.refetch();
        }}
      />
    );
  }
  if (
    ruleResponse.data === undefined ||
    merchantResponse.data === undefined ||
    categoryResponse.data === undefined
  ) {
    return (
      <ErrorState
        label={t("labels.rules")}
        error={new Error(t("errors.rulesMissing"))}
        onRetry={() => {
          void ruleResponse.refetch();
          void merchantResponse.refetch();
          void categoryResponse.refetch();
        }}
      />
    );
  }
  const categories = householdCategoryTree(categoryResponse.data);
  const merchants = mapHouseholdMerchants(merchantResponse.data);
  const rules = mapHouseholdRules(ruleResponse.data, merchants, categories);
  const categoryPaths = new Map(
    flattenHouseholdCategories(categories).map(({ id, path }) => [id, path]),
  );
  const rawPreview = previewQuery.data;
  const rawRule =
    rawPreview === undefined
      ? null
      : (ruleResponse.data.find(({ id }) => id === rawPreview.rule_id) ?? null);
  const preview =
    rawPreview === undefined
      ? null
      : {
          id: rawPreview.id,
          applied: rawPreview.applied,
          candidates: rawPreview.candidates.map((candidate) => ({
            transactionId: candidate.transaction_id,
            date: candidate.source_ts.slice(0, 10),
            description:
              candidate.source_counterparty ??
              candidate.normalized_counterparty ??
              t("preview.bankMovement"),
            currentCategory: null,
            proposedCategory:
              rawRule?.category_id === null || rawRule?.category_id === undefined
                ? null
                : (categoryPaths.get(rawRule.category_id) ?? t("archivedCategory")),
            outcome: "will_change" as const,
            reason: [
              t("preview.sourceRevision", { revision: candidate.expected_revision }),
              t("preview.provider", { provider: candidate.provider }),
              t("preview.kind", { kind: candidate.source_kind }),
              formatExactSourceAmount(candidate.source_amount, candidate.source_currency),
              candidate.alias_revision === null
                ? t("preview.noAliasSnapshot")
                : t("preview.aliasRevision", { revision: candidate.alias_revision }),
            ].join(" · "),
          })),
        };
  const pageError =
    controlRule.error ?? createPreview.error ?? applyPreview.error ?? previewQuery.error ?? null;

  return (
    <Stack spacing={2}>
      {pageError !== null ? <Alert severity="error">{pageError.message}</Alert> : null}
      <RuleManagementPanel
        rules={rules}
        preview={preview}
        saving={controlRule.isPending || createPreview.isPending || applyPreview.isPending}
        error={null}
        onDisable={(ruleId, expectedVersion) => {
          controlRule.mutate(
            { ruleId, body: { disabled: true, expected_version: expectedVersion } },
            {
              onSuccess: () => notify(t("notify.ruleDisabled"), "success"),
              onError: (error) => notify(error.message, "error"),
            },
          );
        }}
        onPreview={(ruleId) => {
          createPreview.mutate(ruleId, {
            onSuccess: (created) => {
              setPreviewId(created.id);
              notify(t("notify.previewCreated"), "success");
            },
            onError: (error) => notify(error.message, "error"),
          });
        }}
        onApplyPreview={(id) => {
          applyPreview.mutate(id, {
            onSuccess: () => notify(t("notify.previewApplied"), "success"),
            onError: (error) => notify(error.message, "error"),
          });
        }}
      />
      {previewId !== null && previewQuery.isError ? (
        <ErrorState
          label={t("labels.preview")}
          error={previewQuery.error}
          onRetry={() => void previewQuery.refetch()}
        />
      ) : null}
    </Stack>
  );
}

function HouseholdReviewPage(): React.JSX.Element {
  const { t } = useTranslation(["household", "common"]);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const statusParam = searchParams.get("status");
  const initialReviewState: ReviewStateFilter =
    statusParam === "unclassified" || statusParam === "needs_review" ? statusParam : "all";
  const [search, setSearch] = useState("");
  const [selectedTransactionId, setSelectedTransactionId] = useState<string | null>(null);
  const [savingTransactionIds, setSavingTransactionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const transactions = useInfiniteHouseholdTransactions(search);
  const accounts = useAccounts();
  const categories = useHouseholdCategories();
  const merchants = useHouseholdMerchants();
  const aliases = useHouseholdAliases();
  const rules = useHouseholdRules();
  const paymentDetails = useHouseholdPaymentDetails();
  const unmatchedPaymentDetails = useUnmatchedHouseholdPaymentDetails();
  const detailQuery = useHouseholdTransaction(selectedTransactionId);
  const auditQuery = useHouseholdAudit(selectedTransactionId);
  const correct = useCorrectHouseholdTransaction();
  const bulkCorrect = useCorrectHouseholdTransactions();
  const undo = useUndoHouseholdTransaction();
  const controlRule = useControlHouseholdRule();
  const notify = useNotify();

  const requiredQueries = [
    transactions,
    accounts,
    categories,
    merchants,
    aliases,
    rules,
    paymentDetails,
    unmatchedPaymentDetails,
  ] as const;
  const loading = requiredQueries.some((query) => query.isPending);
  const error = requiredQueries.find((query) => query.isError)?.error ?? null;
  if (loading) {
    return <LoadingState label={t("labels.review")} />;
  }
  if (error !== null) {
    return (
      <ErrorState
        label={t("labels.review")}
        error={error}
        onRetry={() => {
          for (const query of requiredQueries) {
            void query.refetch();
          }
        }}
      />
    );
  }
  if (
    transactions.data === undefined ||
    accounts.data === undefined ||
    categories.data === undefined ||
    merchants.data === undefined ||
    aliases.data === undefined ||
    rules.data === undefined ||
    paymentDetails.data === undefined ||
    unmatchedPaymentDetails.data === undefined
  ) {
    return (
      <ErrorState
        label={t("labels.review")}
        error={new Error(t("errors.reviewMissing"))}
        onRetry={() => {
          for (const query of requiredQueries) {
            void query.refetch();
          }
        }}
      />
    );
  }

  const categoryTree = householdCategoryTree(categories.data);
  const merchantRows = mapHouseholdMerchants(merchants.data);
  const ruleRows = rules.data;
  const transactionRows = transactions.data.pages.flat();
  const reviewRows = transactionRows.map((row) =>
    mapReviewTransaction(row, merchantRows, categoryTree, paymentDetails.data),
  );
  const selectedRow = detailQuery.data;
  const detail =
    selectedRow === undefined
      ? null
      : mapHouseholdTransactionDetail(
          selectedRow,
          accounts.data,
          merchantRows,
          categoryTree,
          paymentDetails.data,
        );
  const detailError = detailQuery.error ?? auditQuery.error;

  function runTransactionCorrection(
    transactionId: string,
    body: ClassificationWrite,
    successMessage: string,
  ): void {
    if (savingTransactionIds.has(transactionId) || bulkCorrect.isPending || undo.isPending) {
      return;
    }
    setSavingTransactionIds((previous) => {
      const next = new Set(previous);
      next.add(transactionId);
      return next;
    });
    void correct
      .mutateAsync({ transactionId, body })
      .then(
        () => notify(successMessage, "success"),
        (mutationError: unknown) =>
          notify(
            mutationError instanceof Error ? mutationError.message : String(mutationError),
            "error",
          ),
      )
      .finally(() => {
        setSavingTransactionIds((previous) => {
          if (!previous.has(transactionId)) {
            return previous;
          }
          const next = new Set(previous);
          next.delete(transactionId);
          return next;
        });
      });
  }

  function makeClassificationWrite(
    treatment: HouseholdTreatment,
    allocations: readonly SplitInput[],
    detailLinks?: readonly PaymentDetailLinkInput[],
    identity?: {
      readonly merchantId: string | null;
      readonly confirmed: boolean;
    },
  ): ClassificationWrite {
    if (selectedRow === undefined) {
      throw new Error(t("errors.selectedTransactionNotLoaded"));
    }
    const current = selectedRow.classification;
    const compatibleLinks = (current?.links ?? []).filter(
      (link) =>
        (link.kind === "transfer" && treatment === "transfer") ||
        (link.kind === "refund" && treatment === "refund"),
    );
    return {
      expected_revision: current?.revision ?? 0,
      treatment,
      merchant_id: identity === undefined ? (current?.merchant_id ?? null) : identity.merchantId,
      identity_confirmed: identity?.confirmed ?? current?.identity_confirmed ?? false,
      allocations: [...allocations],
      links: compatibleLinks satisfies ReconciliationLink[],
      detail_links: [...(detailLinks ?? current?.detail_links ?? [])],
      explanation: "Household correction approved in transaction review.",
    };
  }

  function saveCorrection(input: {
    readonly treatment: HouseholdTreatment;
    readonly categoryId: string | null;
    readonly merchantId: string | null;
    readonly identityConfirmed: boolean;
  }): void {
    if (detail === null) {
      return;
    }
    const category = categoryTree
      .flatMap((item) => flattenHouseholdCategories([item]))
      .find(({ id }) => id === input.categoryId);
    const splits: SplitInput[] =
      input.categoryId !== null &&
      input.treatment !== "transfer" &&
      input.treatment !== "excluded" &&
      input.treatment !== "unclassified"
        ? [{ category_id: input.categoryId, amount: detail.transaction.amount }]
        : [];
    if (input.categoryId !== null && category === undefined) {
      notify(t("notify.categoryGoneBeforeSave"), "error");
      return;
    }
    runTransactionCorrection(
      detail.transaction.id,
      makeClassificationWrite(input.treatment, splits, undefined, {
        merchantId: input.merchantId,
        confirmed: input.identityConfirmed,
      }),
      t("notify.correctionSaved"),
    );
  }

  function saveSplits(input: {
    readonly treatment: HouseholdTreatment;
    readonly splits: readonly TransactionSplitDraft[];
  }): void {
    if (detail === null) {
      return;
    }
    runTransactionCorrection(
      detail.transaction.id,
      makeClassificationWrite(
        input.treatment,
        input.splits.map(({ categoryId, amount }) => ({ category_id: categoryId, amount })),
      ),
      t("notify.allocationsSaved"),
    );
  }

  function approvePaymentLinks(
    links: readonly {
      readonly detailId: string;
      readonly detailRevision: number;
      readonly bankAmount: string;
    }[],
  ): void {
    if (detail === null) {
      return;
    }
    runTransactionCorrection(
      detail.transaction.id,
      makeClassificationWrite(
        detail.treatment,
        selectedRow?.classification?.allocations ?? [],
        links.map((link) => ({
          detail_id: link.detailId,
          detail_revision: link.detailRevision,
          bank_amount: link.bankAmount,
        })),
      ),
      t("notify.paymentDetailsLinked"),
    );
  }

  function undoOverride(): void {
    const latest = auditQuery.data?.[0];
    if (detail === null || latest === undefined || selectedRow?.classification === null) {
      notify(t("notify.nothingToUndo"), "warning");
      return;
    }
    undo.mutate(
      {
        transactionId: detail.transaction.id,
        body: {
          audit_id: latest.id,
          expected_revision: detail.classificationRevision,
        },
      },
      {
        onSuccess: () => notify(t("notify.undone"), "success"),
        onError: (mutationError) => notify(mutationError.message, "error"),
      },
    );
  }

  function disableCurrentRule(ruleId: string): void {
    const rule = ruleRows.find((candidate) => candidate.id === ruleId);
    if (rule === undefined) {
      notify(t("notify.ruleGone"), "error");
      return;
    }
    controlRule.mutate(
      { ruleId, body: { disabled: true, expected_version: rule.version } },
      {
        onSuccess: () => notify(t("notify.ruleDisabled"), "success"),
        onError: (mutationError) => notify(mutationError.message, "error"),
      },
    );
  }

  function assignInlineCategory(transactionId: string, selection: InlineCategorySelection): void {
    if (savingTransactionIds.has(transactionId) || bulkCorrect.isPending || undo.isPending) {
      return;
    }
    const row = transactionRows.find((candidate) => candidate.transaction_id === transactionId);
    if (row === undefined) {
      notify(t("notify.inlineRowMissing"), "error");
      return;
    }
    if (!isHouseholdClassificationCurrency(row.currency)) {
      notify(t("notify.inlineCategoryIncompatible"), "error");
      return;
    }
    const current = row.classification;
    let treatment: HouseholdTreatment;
    let allocations: SplitInput[];
    if (selection.kind === "treatment") {
      treatment = selection.treatment;
      allocations = [];
    } else {
      const category = flattenHouseholdCategories(categoryTree).find(
        ({ id }) => id === selection.categoryId,
      );
      if (category === undefined || category.archived) {
        notify(t("notify.categoryGoneBeforeSave"), "error");
        return;
      }
      const sign = householdAmountSign(row.amount);
      if (sign === 0 || (category.kind === "income" && sign < 0)) {
        notify(t("notify.inlineCategoryIncompatible"), "error");
        return;
      }
      treatment = category.kind === "income" ? "income" : sign > 0 ? "refund" : "expense";
      allocations = [{ category_id: category.id, amount: row.amount }];
    }
    const existingLinks = current?.links ?? [];
    const isAutomaticDefault = current?.provenance === "default";
    const hasManualLinkConflict =
      !isAutomaticDefault &&
      existingLinks.some(
        (link) =>
          (link.kind === "transfer" && treatment !== "transfer") ||
          (link.kind === "refund" && treatment !== "refund"),
      );
    if (hasManualLinkConflict) {
      notify(t("notify.inlineLinkConflict"), "error");
      return;
    }
    const compatibleLinks = existingLinks.filter(
      (link) =>
        (link.kind === "transfer" && treatment === "transfer") ||
        (link.kind === "refund" && treatment === "refund"),
    );
    const body: ClassificationWrite = {
      expected_revision: current?.revision ?? 0,
      treatment,
      merchant_id: current?.merchant_id ?? null,
      identity_confirmed: current?.identity_confirmed ?? false,
      allocations,
      links: compatibleLinks satisfies ReconciliationLink[],
      detail_links: [...(current?.detail_links ?? [])],
      explanation: "Household correction approved in transaction review.",
    };
    runTransactionCorrection(transactionId, body, t("notify.correctionSaved"));
  }

  return (
    <Stack spacing={2}>
      <Panel title={t("review.panelTitle")}>
        <TransactionReviewList
          transactions={reviewRows}
          categories={categoryTree}
          onOpen={setSelectedTransactionId}
          onAssignCategory={assignInlineCategory}
          savingTransactionIds={savingTransactionIds}
          disableCategoryAssignment={bulkCorrect.isPending || undo.isPending}
          onBulkAssign={(transactionIds, categoryId) => {
            bulkAssignTransactions({
              ids: transactionIds,
              categoryId,
              rows: transactionRows,
              categories: categoryTree,
              bulkCorrect,
              notify,
            });
          }}
          searchValue={search}
          onSearchChange={setSearch}
          initialReviewState={initialReviewState}
          onLoadMore={() => void transactions.fetchNextPage()}
          hasMore={transactions.hasNextPage}
          loadingMore={transactions.isFetchingNextPage}
        />
      </Panel>
      {transactions.isFetchNextPageError ? (
        <Alert severity="error">
          {t("review.loadMoreFailed", { message: transactions.error.message })}
          <Button onClick={() => void transactions.fetchNextPage()}>
            {t("common:actions.retry")}
          </Button>
        </Alert>
      ) : null}
      {selectedTransactionId !== null ? (
        <Panel title={t("review.selectedTitle")}>
          {detailQuery.isPending ? (
            <LoadingState label={t("labels.selectedTransaction")} />
          ) : detailError !== null ? (
            <ErrorState
              label={t("labels.selectedTransaction")}
              error={detailError}
              onRetry={() => {
                void detailQuery.refetch();
                void auditQuery.refetch();
              }}
            />
          ) : detail === null ? (
            <EmptyState label={t("labels.selectedTransactionDetail")} />
          ) : (
            <TransactionDetailPanel
              key={`${detail.transaction.id}:${detail.classificationRevision}`}
              detail={detail}
              audit={auditQuery.data ?? null}
              auditLoading={auditQuery.isPending}
              categories={categoryTree}
              merchants={merchantRows}
              saving={
                savingTransactionIds.has(detail.transaction.id) ||
                bulkCorrect.isPending ||
                undo.isPending ||
                controlRule.isPending
              }
              onManageMerchants={() => navigate("/household/merchants")}
              onClose={() => setSelectedTransactionId(null)}
              onSaveCorrection={saveCorrection}
              onSaveSplits={saveSplits}
              onUndoOverride={undoOverride}
              onDisableRule={disableCurrentRule}
              unmatchedPaymentDetails={unmatchedPaymentDetails.data
                .filter(({ id }) => !detail.paymentDetails.some((linked) => linked.id === id))
                .map(mapUnmatchedPaymentDetail)}
              onApprovePaymentDetails={approvePaymentLinks}
            />
          )}
        </Panel>
      ) : null}
    </Stack>
  );
}

function bulkAssignTransactions({
  ids,
  categoryId,
  rows,
  categories,
  bulkCorrect,
  notify,
}: {
  readonly ids: readonly string[];
  readonly categoryId: string;
  readonly rows: readonly HouseholdTransactionResponse[];
  readonly categories: readonly HouseholdCategory[];
  readonly bulkCorrect: ReturnType<typeof useCorrectHouseholdTransactions>;
  readonly notify: ReturnType<typeof useNotify>;
}): void {
  const category = flattenHouseholdCategories(categories).find(({ id }) => id === categoryId);
  if (category === undefined || category.archived) {
    notify(i18n.t("household:notify.bulkNeedsActiveCategory"), "error");
    return;
  }
  const selectedRows = ids.map((id) => rows.find((row) => row.transaction_id === id));
  if (!selectedRows.every((row) => row !== undefined)) {
    notify(i18n.t("household:notify.bulkRowsMissing"), "error");
    return;
  }
  const writes = selectedRows.map((row) => {
    const sign = householdAmountSign(row.amount);
    const treatment: HouseholdTreatment =
      category.kind === "income" ? "income" : sign > 0 ? "refund" : "expense";
    if (
      sign === 0 ||
      !isHouseholdClassificationCurrency(row.currency) ||
      (category.kind === "income" && sign < 0)
    ) {
      return null;
    }
    const current = row.classification;
    return {
      transaction_id: row.transaction_id,
      classification: {
        expected_revision: current?.revision ?? 0,
        treatment,
        merchant_id: current?.merchant_id ?? null,
        identity_confirmed: current?.identity_confirmed ?? false,
        allocations: [{ category_id: categoryId, amount: row.amount }],
        links: current?.links ?? [],
        detail_links: current?.detail_links ?? [],
        explanation: "Household bulk correction approved in transaction review.",
      } satisfies ClassificationWrite,
    };
  });
  if (!writes.every((write) => write !== null)) {
    notify(i18n.t("household:notify.bulkSignMismatch"), "error");
    return;
  }

  bulkCorrect.mutate(writes, {
    onSuccess: (saved) => notify(i18n.t("household:notify.bulkSaved", { count: saved }), "success"),
    onError: (error) => notify(error.message, "error"),
  });
}
