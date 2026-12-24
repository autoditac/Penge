import { useState } from "react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import FormControlLabel from "@mui/material/FormControlLabel";
import Paper from "@mui/material/Paper";
import Stack from "@mui/material/Stack";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";
import { useTranslation } from "react-i18next";

import { displayIsoDate } from "../../i18n/format";
import type { HistoricalRulePreview, HouseholdRuleSummary } from "../../household/types";
import { EmptyState, Pill, TableScroll } from "../primitives";

type RuleManagementPanelProps = {
  readonly rules: readonly HouseholdRuleSummary[];
  readonly preview: HistoricalRulePreview | null;
  readonly saving: boolean;
  readonly error: string | null;
  readonly onDisable: (ruleId: string, expectedVersion: number) => void;
  readonly onPreview: (ruleId: string) => void;
  readonly onApplyPreview: (previewId: string) => void;
};

export function RuleManagementPanel({
  rules,
  preview,
  saving,
  error,
  onDisable,
  onPreview,
  onApplyPreview,
}: RuleManagementPanelProps): React.JSX.Element {
  const { t } = useTranslation("household");
  const [reviewedPreviewId, setReviewedPreviewId] = useState<string | null>(null);
  const previewReviewed = preview !== null && reviewedPreviewId === preview.id;

  return (
    <Stack spacing={2}>
      {error !== null ? <Alert severity="error">{error}</Alert> : null}
      <Paper variant="outlined" sx={{ p: { xs: 1.75, sm: 2.25 }, borderRadius: 3.5 }}>
        <Typography component="h2" variant="h6" sx={{ fontWeight: 700, mb: 1.5 }}>
          {t("rules.title")}
        </Typography>
        {rules.length === 0 ? (
          <EmptyState label={t("rules.emptyLabel")} />
        ) : (
          <Stack spacing={1}>
            {rules.map((rule) => (
              <Box
                key={rule.id}
                component="section"
                aria-label={t("rules.ruleLabel", {
                  merchant: rule.merchantName,
                  version: rule.version,
                })}
                sx={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 1.5,
                  borderBottom: "1px solid",
                  borderColor: "divider",
                  py: 1.25,
                }}
              >
                <Box sx={{ minWidth: 0, flex: "1 1 18rem" }}>
                  <Stack direction="row" spacing={1} sx={{ alignItems: "center", mb: 0.5 }}>
                    <Typography component="h3" sx={{ fontWeight: 700 }}>
                      {rule.merchantName}
                    </Typography>
                    <Pill
                      tone={
                        rule.state === "active"
                          ? "good"
                          : rule.state === "conflict"
                            ? "critical"
                            : rule.state === "insufficient"
                              ? "watch"
                              : "neutral"
                      }
                    >
                      {t(`enums.ruleState.${rule.state}`)}
                    </Pill>
                  </Stack>
                  <Typography color="text.secondary" sx={{ fontSize: "0.88rem" }}>
                    {rule.explanation}
                  </Typography>
                  <Typography color="text.secondary" sx={{ fontSize: "0.8rem" }}>
                    {t("rules.target", {
                      target: rule.categoryPath ?? t(`enums.treatment.${rule.treatment}`),
                      version: rule.version,
                    })}
                  </Typography>
                </Box>
                <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: "wrap" }}>
                  <Button
                    onClick={() => onPreview(rule.id)}
                    disabled={saving || rule.state !== "active"}
                    sx={{ minHeight: 44 }}
                  >
                    {t("rules.preview")}
                  </Button>
                  {rule.state === "active" ? (
                    <Button
                      color="warning"
                      onClick={() => onDisable(rule.id, rule.version)}
                      disabled={saving}
                      sx={{ minHeight: 44 }}
                    >
                      {t("rules.disable")}
                    </Button>
                  ) : null}
                </Stack>
              </Box>
            ))}
          </Stack>
        )}
      </Paper>
      {preview !== null ? (
        <HistoricalPreview
          preview={preview}
          saving={saving}
          reviewed={previewReviewed}
          onReviewedChange={(reviewed) => setReviewedPreviewId(reviewed ? preview.id : null)}
          onApply={() => onApplyPreview(preview.id)}
        />
      ) : null}
    </Stack>
  );
}

function HistoricalPreview({
  preview,
  saving,
  reviewed,
  onReviewedChange,
  onApply,
}: {
  readonly preview: HistoricalRulePreview;
  readonly saving: boolean;
  readonly reviewed: boolean;
  readonly onReviewedChange: (reviewed: boolean) => void;
  readonly onApply: () => void;
}): React.JSX.Element {
  const { t } = useTranslation("household");
  return (
    <Paper
      component="section"
      variant="outlined"
      aria-label={t("rules.previewLabel")}
      sx={{ p: { xs: 1.75, sm: 2.25 }, borderRadius: 3.5 }}
    >
      <Stack spacing={1.5}>
        <Box>
          <Typography component="h2" variant="h6" sx={{ fontWeight: 700 }}>
            {t("rules.previewTitle")}
          </Typography>
          <Typography color="text.secondary">{t("rules.previewHint")}</Typography>
        </Box>
        {preview.applied ? <Alert severity="success">{t("rules.previewApplied")}</Alert> : null}
        <Pill tone="info">{t("rules.eligible", { count: preview.candidates.length })}</Pill>
        {preview.candidates.length === 0 ? (
          <EmptyState label={t("rules.candidatesEmptyLabel")} />
        ) : (
          <TableScroll>
            <Table size="small" aria-label={t("rules.candidatesLabel")}>
              <TableHead>
                <TableRow>
                  <TableCell>{t("rules.columns.date")}</TableCell>
                  <TableCell>{t("rules.columns.transaction")}</TableCell>
                  <TableCell>{t("rules.columns.currentCategory")}</TableCell>
                  <TableCell>{t("rules.columns.proposedCategory")}</TableCell>
                  <TableCell>{t("rules.columns.outcome")}</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {preview.candidates.map((candidate) => (
                  <TableRow key={candidate.transactionId}>
                    <TableCell>{displayIsoDate(candidate.date)}</TableCell>
                    <TableCell>
                      <Box>
                        <Typography component="span" sx={{ display: "block", fontWeight: 600 }}>
                          {candidate.description}
                        </Typography>
                        <Typography component="span" variant="caption" color="text.secondary">
                          {candidate.reason}
                        </Typography>
                      </Box>
                    </TableCell>
                    <TableCell>{candidate.currentCategory ?? t("rules.notReturned")}</TableCell>
                    <TableCell>{candidate.proposedCategory ?? "—"}</TableCell>
                    <TableCell>
                      <Pill
                        tone={
                          candidate.outcome === "conflict"
                            ? "critical"
                            : candidate.outcome === "manual_protected"
                              ? "info"
                              : candidate.outcome === "will_change"
                                ? "watch"
                                : "good"
                        }
                      >
                        {t(`enums.outcome.${candidate.outcome}`)}
                      </Pill>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableScroll>
        )}
        <FormControlLabel
          control={
            <Checkbox
              checked={reviewed}
              onChange={(event) => onReviewedChange(event.target.checked)}
              slotProps={{
                input: { "aria-label": t("rules.reviewedLabel") },
              }}
            />
          }
          label={t("rules.reviewedText")}
        />
        <Button
          variant="contained"
          disabled={saving || !reviewed || preview.applied || preview.candidates.length === 0}
          onClick={onApply}
          sx={{ alignSelf: "flex-start" }}
        >
          {t("rules.apply")}
        </Button>
      </Stack>
    </Paper>
  );
}
