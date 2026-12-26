import { useState } from "react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import Chip from "@mui/material/Chip";
import FormControl from "@mui/material/FormControl";
import FormControlLabel from "@mui/material/FormControlLabel";
import InputLabel from "@mui/material/InputLabel";
import MenuItem from "@mui/material/MenuItem";
import Paper from "@mui/material/Paper";
import Select from "@mui/material/Select";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useTranslation } from "react-i18next";

import type {
  HouseholdCategory,
  HouseholdMerchant,
  HouseholdTreatment,
  HouseholdTransactionDetail,
  UnmatchedHouseholdPaymentDetail,
} from "../../household/types";
import type { HouseholdAuditResponse } from "../../api/schemas";
import type { TransactionSplitDraft } from "../../household/types";
import {
  formatExactSourceAmount,
  formatHouseholdSourceAmount,
  isHouseholdClassificationCurrency,
} from "../../household/money";
import { displayHouseholdTimestamp } from "../../household/display";
import { displayIsoDate, formatExactDecimal } from "../../i18n/format";
import { CategoryPicker } from "./CategoryPicker";
import { SplitEditor } from "./SplitEditor";
import { Pill } from "../primitives";
import { normalizeDecimalInput, splitsMatchTransaction } from "../../household/splits";
import { isMatchingPayPalCandidate, isPayPalProcessorLabel } from "../../household/adapters";
import { LineIcon } from "../LineIcon";

const treatmentOptions: readonly HouseholdTreatment[] = [
  "expense",
  "income",
  "refund",
  "transfer",
  "excluded",
  "unclassified",
];

const paymentEventKinds = ["purchase", "refund", "funding", "unknown"] as const;

function isPaymentEventKind(value: string): value is (typeof paymentEventKinds)[number] {
  return paymentEventKinds.some((kind) => kind === value);
}

type TransactionDetailPanelProps = {
  readonly detail: HouseholdTransactionDetail;
  readonly audit: readonly HouseholdAuditResponse[] | null;
  readonly auditLoading: boolean;
  readonly categories: readonly HouseholdCategory[];
  readonly merchants: readonly HouseholdMerchant[];
  readonly saving: boolean;
  readonly onManageMerchants: () => void;
  readonly onClose: () => void;
  readonly onSaveCorrection: (correction: {
    readonly treatment: HouseholdTreatment;
    readonly categoryId: string | null;
    readonly merchantId: string | null;
    readonly identityConfirmed: boolean;
  }) => void;
  readonly onSaveSplits: (input: {
    readonly treatment: HouseholdTreatment;
    readonly splits: readonly TransactionSplitDraft[];
  }) => void;
  readonly onUndoOverride: () => void;
  readonly onDisableRule: (ruleId: string) => void;
  readonly unmatchedPaymentDetails: readonly UnmatchedHouseholdPaymentDetail[];
  readonly onApprovePaymentDetails: (
    links: readonly {
      readonly detailId: string;
      readonly detailRevision: number;
      readonly bankAmount: string;
    }[],
  ) => void;
};

export function TransactionDetailPanel({
  detail,
  audit,
  auditLoading,
  categories,
  merchants,
  saving,
  onManageMerchants,
  onClose,
  onSaveCorrection,
  onSaveSplits,
  onUndoOverride,
  onDisableRule,
  unmatchedPaymentDetails,
  onApprovePaymentDetails,
}: TransactionDetailPanelProps): React.JSX.Element {
  const { t } = useTranslation("household");
  const [treatment, setTreatment] = useState(detail.treatment);
  const [categoryId, setCategoryId] = useState(
    detail.splits.length === 1 ? (detail.splits[0]?.categoryId ?? null) : null,
  );
  const [merchantId, setMerchantId] = useState(detail.merchantId);
  const [identityConfirmed, setIdentityConfirmed] = useState(detail.identityConfirmed);
  const categoryRequired =
    treatment === "expense" || treatment === "income" || treatment === "refund";
  const allocationCurrency = isHouseholdClassificationCurrency(detail.transaction.currency)
    ? detail.transaction.currency
    : null;

  return (
    <Paper
      component="section"
      variant="outlined"
      aria-label={t("detail.label", { description: detail.transaction.description })}
      sx={{ p: { xs: 1.75, sm: 2.25 }, borderRadius: 3.5, minWidth: 0 }}
    >
      <Stack
        direction="row"
        sx={{ justifyContent: "space-between", alignItems: "flex-start", gap: 1 }}
      >
        <Box>
          <Typography component="h2" variant="h6" sx={{ fontWeight: 700 }}>
            {t("detail.title")}
          </Typography>
          <Typography color="text.secondary">{detail.transaction.description}</Typography>
        </Box>
        <Button onClick={onClose} aria-label={t("detail.closeLabel")}>
          {t("actions.close")}
        </Button>
      </Stack>
      <Stack spacing={2} sx={{ mt: 2 }}>
        <SourceFacts detail={detail} />
        <AuditHistory entries={audit} loading={auditLoading} />
        <ClassificationControls
          detail={detail}
          categories={categories}
          merchants={merchants}
          treatment={treatment}
          categoryId={categoryId}
          merchantId={merchantId}
          identityConfirmed={identityConfirmed}
          categoryRequired={categoryRequired}
          canCategorize={allocationCurrency !== null}
          saving={saving}
          onTreatmentChange={setTreatment}
          onCategoryChange={setCategoryId}
          onMerchantChange={(nextMerchantId) => {
            setMerchantId(nextMerchantId);
            setIdentityConfirmed(
              nextMerchantId !== null &&
                nextMerchantId === detail.merchantId &&
                detail.identityConfirmed,
            );
          }}
          onIdentityConfirmedChange={setIdentityConfirmed}
          onManageMerchants={onManageMerchants}
          onSave={() =>
            onSaveCorrection({
              treatment,
              categoryId: categoryRequired ? categoryId : null,
              merchantId,
              identityConfirmed: merchantId !== null && identityConfirmed,
            })
          }
          onUndoOverride={onUndoOverride}
          onDisableRule={onDisableRule}
        />
        {categoryRequired && allocationCurrency !== null ? (
          <Paper variant="outlined" sx={{ p: 1.5, bgcolor: "background.default" }}>
            <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 700, mb: 1 }}>
              {t("detail.splitTitle")}
            </Typography>
            <SplitEditor
              key={`${detail.transaction.id}:${detail.classificationRevision}`}
              transactionAmount={detail.transaction.amount}
              currency={allocationCurrency}
              categories={categories}
              initialSplits={detail.splits}
              onSave={(splits) => onSaveSplits({ treatment, splits })}
            />
          </Paper>
        ) : null}
        {categoryRequired && allocationCurrency === null ? (
          <Alert severity="warning">{t("detail.unsupportedCurrency")}</Alert>
        ) : null}
        <PaymentDetails
          key={detail.paymentDetails
            .map((payment) => `${payment.id}:${payment.revision}:${payment.bankAmount}`)
            .join("|")}
          details={detail.paymentDetails}
          unmatchedDetails={unmatchedPaymentDetails}
          isPayPalEligible={isPayPalProcessorLabel(
            detail.sourceCounterparty,
            detail.transaction.description,
          )}
          bankDate={detail.transaction.date}
          bankCurrency={detail.transaction.currency}
          bankAmount={detail.transaction.amount}
          onApprove={onApprovePaymentDetails}
          saving={saving}
        />
      </Stack>
    </Paper>
  );
}

function AuditHistory({
  entries,
  loading,
}: {
  readonly entries: readonly HouseholdAuditResponse[] | null;
  readonly loading: boolean;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  return (
    <Box component="section" aria-label={t("audit.label")}>
      <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 700, mb: 0.75 }}>
        {t("audit.title")}
      </Typography>
      {loading ? (
        <Typography color="text.secondary">{t("audit.loading")}</Typography>
      ) : entries === null ? (
        <Typography color="text.secondary">{t("audit.unavailable")}</Typography>
      ) : entries.length === 0 ? (
        <Typography color="text.secondary">{t("audit.empty")}</Typography>
      ) : (
        <Stack component="ol" spacing={0.75} sx={{ m: 0, pl: 2.5 }}>
          {entries.map((entry) => (
            <Box component="li" key={entry.id}>
              <Typography>
                {entry.action.replaceAll("_", " ")} · {entry.actor} ·{" "}
                <time dateTime={entry.created_at}>
                  {displayHouseholdTimestamp(entry.created_at)}
                </time>
              </Typography>
            </Box>
          ))}
        </Stack>
      )}
    </Box>
  );
}

function SourceFacts({
  detail,
}: {
  readonly detail: HouseholdTransactionDetail;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  const transaction = detail.transaction;
  return (
    <Box
      component="dl"
      sx={{
        display: "grid",
        gridTemplateColumns: { xs: "1fr", sm: "max-content minmax(0, 1fr)" },
        columnGap: 2,
        rowGap: 0.5,
        m: 0,
        "& dt": { color: "text.secondary", fontWeight: 600 },
        "& dd": { m: 0, minWidth: 0, overflowWrap: "anywhere" },
      }}
    >
      <Box component="dt">{t("detail.facts.date")}</Box>
      <Box component="dd">{displayIsoDate(transaction.date)}</Box>
      <Box component="dt">{t("detail.facts.bankAmount")}</Box>
      <Box component="dd">
        <strong>{formatHouseholdSourceAmount(transaction.amount, transaction.currency)}</strong>
        <Typography component="span" color="text.secondary" sx={{ ml: 1 }}>
          {formatExactSourceAmount(transaction.amount, transaction.currency)}
        </Typography>
      </Box>
      <Box component="dt">{t("detail.facts.account")}</Box>
      <Box component="dd">{detail.accountLabel}</Box>
      <Box component="dt">{t("detail.facts.member")}</Box>
      <Box component="dd">{detail.entityLabel}</Box>
      <Box component="dt">{t("detail.facts.merchant")}</Box>
      <Box component="dd">{transaction.merchant ?? t("detail.facts.notConfirmed")}</Box>
      {detail.sourceChanged ? (
        <>
          <Box component="dt">{t("detail.facts.sourceStatus")}</Box>
          <Box component="dd">
            <Pill tone="watch">{t("detail.facts.sourceChanged")}</Pill>
          </Box>
        </>
      ) : null}
      {detail.detailChanged ? (
        <>
          <Box component="dt">{t("detail.facts.detailStatus")}</Box>
          <Box component="dd">
            <Pill tone="watch">{t("detail.facts.detailChanged")}</Pill>
          </Box>
        </>
      ) : null}
    </Box>
  );
}

function ClassificationControls({
  detail,
  categories,
  merchants,
  treatment,
  categoryId,
  merchantId,
  identityConfirmed,
  categoryRequired,
  canCategorize,
  saving,
  onTreatmentChange,
  onCategoryChange,
  onMerchantChange,
  onIdentityConfirmedChange,
  onManageMerchants,
  onSave,
  onUndoOverride,
  onDisableRule,
}: {
  readonly detail: HouseholdTransactionDetail;
  readonly categories: readonly HouseholdCategory[];
  readonly merchants: readonly HouseholdMerchant[];
  readonly treatment: HouseholdTreatment;
  readonly categoryId: string | null;
  readonly merchantId: string | null;
  readonly identityConfirmed: boolean;
  readonly categoryRequired: boolean;
  readonly canCategorize: boolean;
  readonly saving: boolean;
  readonly onTreatmentChange: (treatment: HouseholdTreatment) => void;
  readonly onCategoryChange: (categoryId: string | null) => void;
  readonly onMerchantChange: (merchantId: string | null) => void;
  readonly onIdentityConfirmedChange: (confirmed: boolean) => void;
  readonly onManageMerchants: () => void;
  readonly onSave: () => void;
  readonly onUndoOverride: () => void;
  readonly onDisableRule: (ruleId: string) => void;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  function changeTreatment(value: string): void {
    const nextTreatment = treatmentOptions.find((option) => option === value);
    if (nextTreatment !== undefined) {
      onTreatmentChange(nextTreatment);
    }
  }

  function disableCurrentRule(): void {
    if (detail.ruleId !== null) {
      onDisableRule(detail.ruleId);
    }
  }

  const selectedMerchant = merchants.find((merchant) => merchant.id === merchantId) ?? null;
  const canConfirmMerchant =
    selectedMerchant !== null &&
    selectedMerchant.confirmed &&
    selectedMerchant.identityKind === "stable" &&
    !selectedMerchant.archived;

  return (
    <Stack spacing={1.5}>
      {detail.provenance === "manual" ? (
        <Alert
          severity="info"
          action={
            <Button onClick={onUndoOverride} disabled={saving}>
              {t("detail.undo")}
            </Button>
          }
        >
          {t("detail.provenance.manual")}
        </Alert>
      ) : detail.provenance === "rule" ? (
        <Alert
          severity="info"
          action={
            detail.ruleId === null ? undefined : (
              <Button onClick={disableCurrentRule} disabled={saving}>
                {t("rules.disable")}
              </Button>
            )
          }
        >
          {detail.explanation ?? t("detail.provenance.rule")}
        </Alert>
      ) : detail.provenance === "default" ? (
        <Alert severity="info">{t("detail.provenance.default")}</Alert>
      ) : (
        <Alert severity="warning">{t("detail.provenance.none")}</Alert>
      )}
      {detail.explanation !== null && detail.provenance !== "rule" ? (
        <Typography color="text.secondary">{detail.explanation}</Typography>
      ) : null}
      <FormControl size="small" fullWidth>
        <InputLabel id="transaction-treatment-label">{t("detail.treatment")}</InputLabel>
        <Select
          labelId="transaction-treatment-label"
          label={t("detail.treatment")}
          value={treatment}
          onChange={(event) => changeTreatment(event.target.value)}
        >
          {treatmentOptions.map((option) => (
            <MenuItem key={option} value={option}>
              {t(`treatments.${option}`)}
            </MenuItem>
          ))}
        </Select>
      </FormControl>
      <CategoryPicker
        categories={categories}
        selectedId={categoryId}
        onSelect={onCategoryChange}
        disabled={!categoryRequired || !canCategorize}
      />
      <Paper
        component="section"
        variant="outlined"
        aria-label={t("detail.merchant.label")}
        sx={{ p: 1.5, bgcolor: "background.default" }}
      >
        <Stack spacing={1.25}>
          <Box>
            <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 700 }}>
              {t("detail.merchant.title")}
            </Typography>
            <Typography color="text.secondary">{t("detail.merchant.hint")}</Typography>
          </Box>
          <Stack
            direction={{ xs: "column", sm: "row" }}
            spacing={1}
            sx={{ alignItems: { sm: "flex-start" } }}
          >
            <FormControl size="small" fullWidth>
              <InputLabel id="transaction-merchant-label">{t("detail.merchant.select")}</InputLabel>
              <Select
                labelId="transaction-merchant-label"
                label={t("detail.merchant.select")}
                value={merchantId ?? ""}
                disabled={saving}
                onChange={(event) =>
                  onMerchantChange(event.target.value === "" ? null : event.target.value)
                }
              >
                <MenuItem value="">{t("detail.merchant.none")}</MenuItem>
                {merchants.map((merchant) => (
                  <MenuItem
                    key={merchant.id}
                    value={merchant.id}
                    disabled={merchant.archived && merchant.id !== merchantId}
                  >
                    {merchant.name}
                    {merchant.archived
                      ? t("archivedSuffix")
                      : !merchant.confirmed
                        ? t("notConfirmedSuffix")
                        : merchant.identityKind !== "stable"
                          ? t("identityKindSuffix", {
                              kind: t(`enums.identityKind.${merchant.identityKind}`),
                            })
                          : ""}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
            <Button
              variant="outlined"
              onClick={onManageMerchants}
              disabled={saving}
              sx={{ minHeight: 40, whiteSpace: "nowrap" }}
            >
              {t("detail.merchant.manage")}
            </Button>
          </Stack>
          <FormControlLabel
            control={
              <Checkbox
                checked={identityConfirmed}
                disabled={saving || !canConfirmMerchant}
                onChange={(event) => onIdentityConfirmedChange(event.target.checked)}
                slotProps={{
                  input: {
                    "aria-describedby": "merchant-learning-guidance",
                  },
                }}
              />
            }
            label={t("detail.merchant.confirm")}
          />
          <Alert
            id="merchant-learning-guidance"
            severity={merchantId === null || canConfirmMerchant ? "info" : "warning"}
          >
            {merchantId !== null && !canConfirmMerchant
              ? t("detail.merchant.cannotConfirm")
              : t("detail.merchant.guidance")}
          </Alert>
        </Stack>
      </Paper>
      <Button
        variant="contained"
        disabled={saving || (categoryRequired && (categoryId === null || !canCategorize))}
        onClick={onSave}
        sx={{ alignSelf: "flex-start" }}
      >
        {t("detail.save")}
      </Button>
    </Stack>
  );
}

function PaymentDetails({
  details,
  unmatchedDetails,
  isPayPalEligible,
  bankDate,
  bankCurrency,
  bankAmount,
  onApprove,
  saving,
}: {
  readonly details: HouseholdTransactionDetail["paymentDetails"];
  readonly unmatchedDetails: readonly UnmatchedHouseholdPaymentDetail[];
  readonly isPayPalEligible: boolean;
  readonly bankDate: string;
  readonly bankCurrency: string;
  readonly bankAmount: string;
  readonly onApprove: TransactionDetailPanelProps["onApprovePaymentDetails"];
  readonly saving: boolean;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  const eventKindLabel = (kind: string): string =>
    isPaymentEventKind(kind) ? t(`enums.eventKind.${kind}`) : kind;
  const likelyMatchIds = new Set(
    isPayPalEligible
      ? unmatchedDetails
          .filter((payment) =>
            isMatchingPayPalCandidate(
              { date: bankDate, amount: bankAmount, currency: bankCurrency },
              payment,
            ),
          )
          .map((payment) => payment.id)
      : [],
  );
  const orderedUnmatchedDetails = [
    ...unmatchedDetails.filter((payment) => likelyMatchIds.has(payment.id)),
    ...unmatchedDetails.filter((payment) => !likelyMatchIds.has(payment.id)),
  ];
  const [selectedAmounts, setSelectedAmounts] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(details.map((payment) => [payment.id, payment.bankAmount])),
  );
  const [reviewed, setReviewed] = useState(false);
  const selectedDetails = unmatchedDetails.filter(
    (payment) => selectedAmounts[payment.id] !== undefined,
  );
  const allLinkedDetails = details.every(({ id, eventKind }) => {
    const amount = selectedAmounts[id] ?? "";
    return eventKind !== "funding" && isSignedBankAmount(amount, bankAmount);
  });
  const allNewDetails = selectedDetails.every(({ id, eventKind }) => {
    const amount = selectedAmounts[id] ?? "";
    return eventKind !== "funding" && isSignedBankAmount(amount, bankAmount);
  });
  const conserved = splitsMatchTransaction(bankAmount, [
    ...details.map(({ id }) => selectedAmounts[id] ?? ""),
    ...selectedDetails.map(({ id }) => selectedAmounts[id] ?? ""),
  ]);
  const validAmounts = allLinkedDetails && allNewDetails;

  function toggleDetail(payment: UnmatchedHouseholdPaymentDetail, checked: boolean): void {
    setReviewed(false);
    setSelectedAmounts((current) => {
      const next: Record<string, string> = { ...current };
      if (checked) {
        const prefill =
          likelyMatchIds.has(payment.id) && Object.keys(current).length === 0 ? bankAmount : "";
        next[payment.id] = prefill;
      } else {
        delete next[payment.id];
      }
      return next;
    });
  }

  function approveLinks(): void {
    if (!reviewed || selectedDetails.length === 0 || !validAmounts || !conserved) {
      return;
    }
    onApprove([
      ...details.map((payment) => ({
        detailId: payment.id,
        detailRevision: payment.revision,
        bankAmount: normalizeDecimalInput(selectedAmounts[payment.id] ?? payment.bankAmount),
      })),
      ...selectedDetails.map((payment) => ({
        detailId: payment.id,
        detailRevision: payment.revision,
        bankAmount: normalizeDecimalInput(selectedAmounts[payment.id] ?? ""),
      })),
    ]);
  }

  if (details.length === 0 && unmatchedDetails.length === 0) {
    return <Alert severity="info">{t("payments.none")}</Alert>;
  }

  return (
    <Stack spacing={1.5}>
      {details.length > 0 ? (
        <>
          <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 700 }}>
            {t("payments.linkedTitle")}
          </Typography>
          {details.map((payment) => (
            <Paper
              key={payment.id}
              variant="outlined"
              sx={{ p: 1.5, bgcolor: "background.default" }}
            >
              <Stack spacing={1}>
                <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                  {payment.status === "approved" ? (
                    <Chip label={t("payments.approvedChip")} color="success" size="small" />
                  ) : (
                    <Chip
                      label={t("payments.statusChip", {
                        status: t(`enums.paymentStatus.${payment.status}`),
                      })}
                      color="error"
                      size="small"
                    />
                  )}
                  {payment.eventKind === "unknown" ? (
                    <Chip
                      icon={<LineIcon name="warning" />}
                      label={t("payments.eventKindUnknown")}
                      size="small"
                    />
                  ) : (
                    <Chip label={eventKindLabel(payment.eventKind)} size="small" />
                  )}
                </Stack>
                <PaymentDetailFacts payment={payment} bankCurrency={bankCurrency} />
                <TextField
                  label={t("payments.approvedAllocation", { currency: bankCurrency })}
                  value={selectedAmounts[payment.id] ?? payment.bankAmount}
                  onChange={(event) => {
                    setReviewed(false);
                    setSelectedAmounts((current) => ({
                      ...current,
                      [payment.id]: event.target.value,
                    }));
                  }}
                  disabled={saving}
                  size="small"
                  slotProps={{ htmlInput: { inputMode: "decimal" } }}
                  sx={{ maxWidth: { sm: 280 } }}
                />
                {payment.status === "stale" || payment.status === "mismatch" ? (
                  <Alert severity="warning">{t("payments.linkChanged")}</Alert>
                ) : null}
              </Stack>
            </Paper>
          ))}
        </>
      ) : null}
      {unmatchedDetails.length > 0 ? (
        <Paper
          component="section"
          variant="outlined"
          aria-label={t("payments.unmatchedTitle")}
          sx={{ p: 1.5, bgcolor: "background.default" }}
        >
          <Stack spacing={1.25}>
            <Box>
              <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 700 }}>
                {t("payments.unmatchedTitle")}
              </Typography>
              <Typography color="text.secondary">
                {t("payments.unmatchedHint", {
                  amount: formatExactDecimal(bankAmount),
                  currency: bankCurrency,
                })}
              </Typography>
            </Box>
            <Stack spacing={1}>
              {orderedUnmatchedDetails.map((payment) => (
                <Stack
                  key={payment.id}
                  direction={{ xs: "column", sm: "row" }}
                  spacing={1}
                  sx={{ alignItems: { sm: "center" }, justifyContent: "space-between" }}
                >
                  <FormControlLabel
                    control={
                      <Checkbox
                        checked={selectedAmounts[payment.id] !== undefined}
                        disabled={saving || payment.eventKind === "funding"}
                        onChange={(event) => toggleDetail(payment, event.target.checked)}
                        slotProps={{
                          input: {
                            "aria-label": t("payments.selectDetail", {
                              name: payment.merchant ?? payment.reference ?? payment.id,
                            }),
                          },
                        }}
                      />
                    }
                    label={
                      <Box>
                        <Stack direction="row" spacing={0.75} sx={{ alignItems: "center" }}>
                          <Typography component="span" sx={{ fontWeight: 600 }}>
                            {payment.merchant ?? payment.reference ?? t("payments.detailFallback")}
                          </Typography>
                          {likelyMatchIds.has(payment.id) ? (
                            <Chip label={t("payments.likelyMatchChip")} color="info" size="small" />
                          ) : null}
                        </Stack>
                        <Typography component="span" color="text.secondary" variant="caption">
                          {t("payments.caption", {
                            kind: eventKindLabel(payment.eventKind),
                            amount: formatExactDecimal(payment.originalAmount),
                            currency: payment.originalCurrency,
                            date: displayIsoDate(payment.originalDate),
                            revision: payment.revision,
                          })}
                          {payment.eventKind === "funding" ? t("payments.fundingSuffix") : ""}
                        </Typography>
                      </Box>
                    }
                  />
                  {selectedAmounts[payment.id] !== undefined ? (
                    <TextField
                      label={t("payments.signedAmount", { currency: bankCurrency })}
                      value={selectedAmounts[payment.id] ?? ""}
                      onChange={(event) => {
                        setReviewed(false);
                        setSelectedAmounts((current) => ({
                          ...current,
                          [payment.id]: event.target.value,
                        }));
                      }}
                      disabled={saving}
                      size="small"
                      slotProps={{ htmlInput: { inputMode: "decimal" } }}
                      sx={{ width: { xs: "100%", sm: 240 } }}
                    />
                  ) : null}
                </Stack>
              ))}
            </Stack>
            {selectedDetails.length > 0 ? (
              <>
                {!validAmounts || !conserved ? (
                  <Alert severity="warning">
                    {t("payments.amountsInvalid", {
                      amount: formatExactDecimal(bankAmount),
                      currency: bankCurrency,
                    })}
                  </Alert>
                ) : null}
                <FormControlLabel
                  control={
                    <Checkbox
                      checked={reviewed}
                      onChange={(event) => setReviewed(event.target.checked)}
                      slotProps={{
                        input: {
                          "aria-label": t("payments.verifiedLabel"),
                        },
                      }}
                    />
                  }
                  label={t("payments.verifiedText")}
                />
                <Button
                  variant="contained"
                  disabled={saving || !reviewed || !validAmounts || !conserved}
                  onClick={approveLinks}
                  sx={{ alignSelf: "flex-start" }}
                >
                  {t("payments.approve")}
                </Button>
              </>
            ) : null}
          </Stack>
        </Paper>
      ) : null}
    </Stack>
  );
}

function isSignedBankAmount(value: string, transactionAmount: string): boolean {
  const trimmed = normalizeDecimalInput(value);
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(trimmed) || /^-?0(?:\.0{1,2})?$/.test(trimmed)) {
    return false;
  }
  return trimmed.startsWith("-") === transactionAmount.trim().startsWith("-");
}

function PaymentDetailFacts({
  payment,
  bankCurrency,
}: {
  readonly payment: HouseholdTransactionDetail["paymentDetails"][number];
  readonly bankCurrency: string;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  return (
    <Box
      component="dl"
      sx={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: 0.5, m: 0 }}
    >
      <Box component="dt" sx={{ color: "text.secondary" }}>
        {t("payments.facts.merchant")}
      </Box>
      <Box component="dd" sx={{ m: 0 }}>
        {payment.merchant ?? t("payments.facts.notProvided")}
      </Box>
      <Box component="dt" sx={{ color: "text.secondary" }}>
        {t("payments.facts.reference")}
      </Box>
      <Box component="dd" sx={{ m: 0 }}>
        {payment.reference ?? t("payments.facts.notProvided")}
      </Box>
      <Box component="dt" sx={{ color: "text.secondary" }}>
        {t("payments.facts.providerAmount")}
      </Box>
      <Box component="dd" sx={{ m: 0 }}>
        {formatExactSourceAmount(payment.originalAmount, payment.originalCurrency)}
      </Box>
      <Box component="dt" sx={{ color: "text.secondary" }}>
        {t("payments.facts.providerDate")}
      </Box>
      <Box component="dd" sx={{ m: 0 }}>
        {displayIsoDate(payment.originalDate)}
      </Box>
      <Box component="dt" sx={{ color: "text.secondary" }}>
        {t("payments.facts.bankAmount")}
      </Box>
      <Box component="dd" sx={{ m: 0 }}>
        {formatExactSourceAmount(payment.bankAmount, bankCurrency)}
      </Box>
    </Box>
  );
}
