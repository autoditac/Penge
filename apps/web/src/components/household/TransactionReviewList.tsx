import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import ListSubheader from "@mui/material/ListSubheader";
import MenuItem from "@mui/material/MenuItem";
import Paper from "@mui/material/Paper";
import Select from "@mui/material/Select";
import Stack from "@mui/material/Stack";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTranslation } from "react-i18next";

import { flattenHouseholdCategories } from "../../household/categories";
import type { HouseholdCategoryOption } from "../../household/categories";
import {
  formatHouseholdSourceAmount,
  householdAmountSign,
  isHouseholdClassificationCurrency,
} from "../../household/money";
import { displayIsoDate } from "../../i18n/format";
import type {
  HouseholdCategory,
  InlineCategorySelection,
  ReviewTransaction,
} from "../../household/types";
import { EmptyState, Pill, SegmentedControl, TableScroll } from "../primitives";
import { LineIcon } from "../LineIcon";
import type { SegmentedOption } from "../primitives";

export type ReviewStateFilter = "all" | "unclassified" | "needs_review";

const reviewStateFilters = [
  "all",
  "unclassified",
  "needs_review",
] as const satisfies readonly ReviewStateFilter[];

const splitSentinelValue = "__split__";
const categoryValuePrefix = "category:";
const treatmentValuePrefix = "treatment:";
const nonCategoryTreatments = ["transfer", "excluded", "unclassified"] as const;

type NonCategoryTreatment = (typeof nonCategoryTreatments)[number];

function isNonCategoryTreatment(value: string): value is NonCategoryTreatment {
  return (nonCategoryTreatments as readonly string[]).includes(value);
}

function inlineValueForTransaction(transaction: ReviewTransaction): string {
  if (transaction.isSplit) {
    return splitSentinelValue;
  }
  if (transaction.categoryId !== null) {
    return `${categoryValuePrefix}${transaction.categoryId}`;
  }
  if (isNonCategoryTreatment(transaction.treatment)) {
    return `${treatmentValuePrefix}${transaction.treatment}`;
  }
  return `${treatmentValuePrefix}unclassified`;
}

function parseInlineSelection(value: string): InlineCategorySelection | null {
  if (value.startsWith(categoryValuePrefix)) {
    const categoryId = value.slice(categoryValuePrefix.length);
    return categoryId === "" ? null : { kind: "category", categoryId };
  }
  if (value.startsWith(treatmentValuePrefix)) {
    const treatment = value.slice(treatmentValuePrefix.length);
    return isNonCategoryTreatment(treatment) ? { kind: "treatment", treatment } : null;
  }
  return null;
}

const subheaderSx = {
  lineHeight: "30px",
  fontSize: "0.75rem",
  fontWeight: 700,
  textTransform: "uppercase",
  letterSpacing: "0.04em",
} as const;

type TransactionReviewListProps = {
  readonly transactions: readonly ReviewTransaction[];
  readonly categories: readonly HouseholdCategory[];
  readonly onOpen: (transactionId: string) => void;
  readonly onBulkAssign: (transactionIds: readonly string[], categoryId: string) => void;
  readonly onAssignCategory?:
    ((transactionId: string, selection: InlineCategorySelection) => void) | undefined;
  readonly savingTransactionIds?: ReadonlySet<string> | undefined;
  readonly disableCategoryAssignment?: boolean | undefined;
  readonly searchValue?: string | undefined;
  readonly onSearchChange?: ((value: string) => void) | undefined;
  readonly initialReviewState?: ReviewStateFilter | undefined;
  readonly onLoadMore?: (() => void) | undefined;
  readonly hasMore?: boolean | undefined;
  readonly loadingMore?: boolean | undefined;
};

export function TransactionReviewList({
  transactions,
  categories,
  onOpen,
  onBulkAssign,
  onAssignCategory,
  savingTransactionIds,
  disableCategoryAssignment = false,
  searchValue,
  onSearchChange,
  initialReviewState = "all",
  onLoadMore,
  hasMore = false,
  loadingMore = false,
}: TransactionReviewListProps): React.JSX.Element {
  const { t } = useTranslation("household");
  const reviewStateOptions: readonly SegmentedOption<ReviewStateFilter>[] = reviewStateFilters.map(
    (value) => ({ value, label: t(`review.filters.${value}`) }),
  );
  const [internalSearch, setInternalSearch] = useState("");
  const search = searchValue ?? internalSearch;
  const [reviewState, setReviewState] = useState<ReviewStateFilter>(initialReviewState);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkCategoryId, setBulkCategoryId] = useState("");
  const visibleTransactions = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return transactions.filter((transaction) => {
      const matchesState = reviewState === "all" || transaction.reviewState === reviewState;
      const matchesSearch =
        query === "" ||
        [
          transaction.description,
          transaction.merchant ?? "",
          transaction.categoryLabel ?? "",
          transaction.paypalDetail?.label ?? "",
        ]
          .join(" ")
          .toLocaleLowerCase()
          .includes(query);
      return matchesState && matchesSearch;
    });
  }, [reviewState, search, transactions]);
  const allCategoryOptions = flattenHouseholdCategories(categories);
  const categoryOptionsById = new Map<string, HouseholdCategoryOption>(
    allCategoryOptions.map((category) => [category.id, category]),
  );
  const activeCategoryOptions = allCategoryOptions.filter((category) => !category.archived);
  const activeExpenseCategories = activeCategoryOptions.filter(
    (category) => category.kind === "expense",
  );
  const activeIncomeCategories = activeCategoryOptions.filter(
    (category) => category.kind === "income",
  );
  const allVisibleSelected =
    visibleTransactions.length > 0 && visibleTransactions.every(({ id }) => selectedIds.has(id));

  function buildInlineMenuItems(transaction: ReviewTransaction): ReactNode[] {
    const items: ReactNode[] = [];
    const sign = householdAmountSign(transaction.amount);
    const canCategorize = isHouseholdClassificationCurrency(transaction.currency) && sign !== 0;
    const hasTransferLink =
      transaction.manuallyAssigned && transaction.linkKinds.includes("transfer");
    const hasRefundLink = transaction.manuallyAssigned && transaction.linkKinds.includes("refund");
    const includedCategoryIds = new Set<string>();

    if (transaction.isSplit) {
      items.push(
        <MenuItem key={splitSentinelValue} value={splitSentinelValue} disabled>
          {transaction.categoryLabel ?? t("review.unclassified")}
        </MenuItem>,
      );
    }

    if (sign < 0 && activeExpenseCategories.length > 0) {
      items.push(
        <ListSubheader key="group-expense" disableSticky sx={subheaderSx}>
          {t("review.categoryGroups.expense")}
        </ListSubheader>,
      );
      for (const category of activeExpenseCategories) {
        includedCategoryIds.add(category.id);
        items.push(
          <MenuItem
            key={`${categoryValuePrefix}${category.id}`}
            value={`${categoryValuePrefix}${category.id}`}
            disabled={!canCategorize || hasTransferLink || hasRefundLink}
          >
            {category.path}
          </MenuItem>,
        );
      }
    } else if (sign > 0) {
      if (activeIncomeCategories.length > 0) {
        items.push(
          <ListSubheader key="group-income" disableSticky sx={subheaderSx}>
            {t("review.categoryGroups.income")}
          </ListSubheader>,
        );
        for (const category of activeIncomeCategories) {
          includedCategoryIds.add(category.id);
          items.push(
            <MenuItem
              key={`${categoryValuePrefix}${category.id}`}
              value={`${categoryValuePrefix}${category.id}`}
              disabled={!canCategorize || hasTransferLink || hasRefundLink}
            >
              {category.path}
            </MenuItem>,
          );
        }
      }
      if (activeExpenseCategories.length > 0) {
        items.push(
          <ListSubheader key="group-refund" disableSticky sx={subheaderSx}>
            {t("review.categoryGroups.refund")}
          </ListSubheader>,
        );
        for (const category of activeExpenseCategories) {
          includedCategoryIds.add(category.id);
          items.push(
            <MenuItem
              key={`${categoryValuePrefix}${category.id}`}
              value={`${categoryValuePrefix}${category.id}`}
              disabled={!canCategorize || hasTransferLink}
            >
              {category.path}
            </MenuItem>,
          );
        }
      }
    }

    if (
      !transaction.isSplit &&
      transaction.categoryId !== null &&
      !includedCategoryIds.has(transaction.categoryId)
    ) {
      const existing = categoryOptionsById.get(transaction.categoryId);
      const label =
        existing !== undefined
          ? `${existing.path}${existing.archived ? t("archivedSuffix") : ""}`
          : (transaction.categoryLabel ?? t("archivedCategory"));
      items.unshift(
        <MenuItem
          key={`${categoryValuePrefix}${transaction.categoryId}`}
          value={`${categoryValuePrefix}${transaction.categoryId}`}
          disabled
        >
          {label}
        </MenuItem>,
      );
    }

    items.push(
      <ListSubheader key="group-other" disableSticky sx={subheaderSx}>
        {t("review.categoryGroups.other")}
      </ListSubheader>,
    );
    for (const treatment of nonCategoryTreatments) {
      const treatmentDisabled =
        treatment === "transfer" ? hasRefundLink : hasTransferLink || hasRefundLink;
      items.push(
        <MenuItem
          key={`${treatmentValuePrefix}${treatment}`}
          value={`${treatmentValuePrefix}${treatment}`}
          disabled={treatmentDisabled}
        >
          {t(`reviewCategoryLabel.${treatment}`)}
        </MenuItem>,
      );
    }
    return items;
  }

  function toggleTransaction(id: string): void {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  function toggleVisible(): void {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (allVisibleSelected) {
        visibleTransactions.forEach(({ id }) => next.delete(id));
      } else {
        visibleTransactions.forEach(({ id }) => next.add(id));
      }
      return next;
    });
  }

  return (
    <Stack spacing={1.5}>
      <Stack
        direction={{ xs: "column", sm: "row" }}
        spacing={1}
        sx={{ alignItems: { sm: "center" }, justifyContent: "space-between" }}
      >
        <TextField
          size="small"
          label={t("review.search")}
          value={search}
          onChange={(event) => {
            const next = event.target.value;
            setInternalSearch(next);
            onSearchChange?.(next);
          }}
          slotProps={{ input: { startAdornment: <LineIcon name="search" /> } }}
          sx={{ width: { xs: "100%", sm: 320 } }}
        />
        <SegmentedControl
          options={reviewStateOptions}
          value={reviewState}
          onChange={setReviewState}
          ariaLabel={t("review.statusFilter")}
        />
        <Stack
          direction="row"
          useFlexGap
          spacing={1}
          sx={{ alignItems: "center", flexWrap: "wrap" }}
        >
          <Typography color="text.secondary" aria-live="polite">
            {t("review.selectedCount", { selected: selectedIds.size })}
          </Typography>
          <FormControl size="small" sx={{ minWidth: 190 }}>
            <InputLabel id="bulk-category-label">{t("review.assignCategory")}</InputLabel>
            <Select
              labelId="bulk-category-label"
              label={t("review.assignCategory")}
              value={bulkCategoryId}
              onChange={(event) => setBulkCategoryId(event.target.value)}
            >
              {activeCategoryOptions.map((category) => (
                <MenuItem key={category.id} value={category.id}>
                  {category.path}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
          <Button
            variant="contained"
            disabled={selectedIds.size === 0 || bulkCategoryId === ""}
            onClick={() => onBulkAssign([...selectedIds], bulkCategoryId)}
          >
            {t("review.applyToSelected")}
          </Button>
        </Stack>
      </Stack>
      {selectedIds.size > 0 ? (
        <Typography color="text.secondary" variant="body2" aria-live="polite">
          {t("review.bulkNote")}
        </Typography>
      ) : null}
      {visibleTransactions.length === 0 ? (
        <EmptyState
          label={transactions.length === 0 ? t("review.emptyLabel") : t("review.noMatchesLabel")}
        />
      ) : (
        <Paper variant="outlined" sx={{ minWidth: 0 }}>
          <TableScroll>
            <Table size="small" aria-label={t("review.tableLabel")}>
              <TableHead>
                <TableRow>
                  <TableCell padding="checkbox">
                    <Checkbox
                      checked={allVisibleSelected}
                      indeterminate={
                        !allVisibleSelected &&
                        visibleTransactions.some(({ id }) => selectedIds.has(id))
                      }
                      onChange={toggleVisible}
                      slotProps={{ input: { "aria-label": t("review.selectAll") } }}
                    />
                  </TableCell>
                  <TableCell>{t("review.columns.date")}</TableCell>
                  <TableCell>{t("review.columns.transaction")}</TableCell>
                  <TableCell>{t("review.columns.category")}</TableCell>
                  <TableCell>{t("review.columns.review")}</TableCell>
                  <TableCell align="right">{t("review.columns.amount")}</TableCell>
                  <TableCell>{t("review.columns.assignment")}</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {visibleTransactions.map((transaction) => (
                  <TableRow key={transaction.id} hover selected={selectedIds.has(transaction.id)}>
                    <TableCell padding="checkbox">
                      <Checkbox
                        checked={selectedIds.has(transaction.id)}
                        onChange={() => toggleTransaction(transaction.id)}
                        slotProps={{
                          input: {
                            "aria-label": t("review.selectRow", {
                              description: transaction.description,
                            }),
                          },
                        }}
                      />
                    </TableCell>
                    <TableCell>{displayIsoDate(transaction.date)}</TableCell>
                    <TableCell>
                      <Button
                        variant="text"
                        onClick={() => onOpen(transaction.id)}
                        sx={{
                          textTransform: "none",
                          justifyContent: "flex-start",
                          textAlign: "left",
                        }}
                      >
                        <Box>
                          <Typography component="span" sx={{ display: "block", fontWeight: 600 }}>
                            {transaction.merchant ?? transaction.description}
                          </Typography>
                          {transaction.paypalDetail !== null &&
                          transaction.paypalDetail !== undefined ? (
                            <Typography
                              component="span"
                              variant="caption"
                              color={
                                transaction.paypalDetail.status === "approved"
                                  ? "primary.main"
                                  : transaction.paypalDetail.status === "review"
                                    ? "warning.main"
                                    : "info.main"
                              }
                              sx={{ display: "block", fontWeight: 600 }}
                            >
                              {transaction.paypalDetail.status === "approved"
                                ? t("payments.inlineApproved", {
                                    label: transaction.paypalDetail.label,
                                  })
                                : transaction.paypalDetail.status === "review"
                                  ? t("payments.inlineReview", {
                                      label: transaction.paypalDetail.label,
                                    })
                                  : t("payments.inlineSuggested", {
                                      label: transaction.paypalDetail.label,
                                    })}
                            </Typography>
                          ) : null}
                          {transaction.merchant !== null ? (
                            <Typography component="span" color="text.secondary" variant="caption">
                              {transaction.description}
                            </Typography>
                          ) : null}
                        </Box>
                      </Button>
                    </TableCell>
                    <TableCell>
                      {(() => {
                        const currentValue = inlineValueForTransaction(transaction);
                        const supportedCurrency = isHouseholdClassificationCurrency(
                          transaction.currency,
                        );
                        const hasTransferLink =
                          transaction.manuallyAssigned &&
                          transaction.linkKinds.includes("transfer");
                        const hasRefundLink =
                          transaction.manuallyAssigned && transaction.linkKinds.includes("refund");
                        const constraintHint = !supportedCurrency
                          ? t("review.unsupportedCurrencyHint")
                          : hasTransferLink
                            ? t("review.linkedTransferHint")
                            : hasRefundLink
                              ? t("review.linkedRefundHint")
                              : null;
                        const rowDisabled =
                          disableCategoryAssignment ||
                          (savingTransactionIds?.has(transaction.id) ?? false) ||
                          !supportedCurrency;
                        return (
                          <Box>
                            <Select
                              size="small"
                              value={currentValue}
                              disabled={rowDisabled}
                              SelectDisplayProps={{
                                "aria-label": t("review.rowCategory", {
                                  description: transaction.description,
                                }),
                              }}
                              MenuProps={{
                                slotProps: {
                                  paper: {
                                    sx: {
                                      maxHeight: 360,
                                      border: 1,
                                      borderColor: "divider",
                                    },
                                  },
                                },
                              }}
                              onChange={(event) => {
                                const nextValue = event.target.value;
                                if (nextValue === currentValue) {
                                  return;
                                }
                                const selection = parseInlineSelection(nextValue);
                                if (selection !== null) {
                                  onAssignCategory?.(transaction.id, selection);
                                }
                              }}
                              sx={{
                                minWidth: 185,
                                maxWidth: 260,
                                width: "100%",
                                "& .MuiSelect-select": {
                                  py: 0.625,
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                },
                              }}
                            >
                              {buildInlineMenuItems(transaction)}
                            </Select>
                            {constraintHint !== null ? (
                              <Typography
                                variant="caption"
                                color="text.secondary"
                                sx={{ display: "block", mt: 0.25 }}
                              >
                                {constraintHint}
                              </Typography>
                            ) : null}
                          </Box>
                        );
                      })()}
                    </TableCell>
                    <TableCell>
                      <Pill tone={transaction.reviewState === "classified" ? "good" : "watch"}>
                        {t(`enums.reviewState.${transaction.reviewState}`)}
                      </Pill>
                    </TableCell>
                    <TableCell align="right">
                      {formatHouseholdSourceAmount(transaction.amount, transaction.currency)}
                    </TableCell>
                    <TableCell>
                      {transaction.manuallyAssigned ? (
                        <Pill tone="info">{t("review.manual")}</Pill>
                      ) : (
                        (transaction.assignmentReason ?? "—")
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableScroll>
        </Paper>
      )}
      {onLoadMore !== undefined && hasMore ? (
        <Button
          variant="outlined"
          disabled={loadingMore}
          onClick={onLoadMore}
          sx={{ alignSelf: "center", minHeight: 44 }}
        >
          {loadingMore ? t("review.loadingMore") : t("review.loadMore")}
        </Button>
      ) : null}
    </Stack>
  );
}
