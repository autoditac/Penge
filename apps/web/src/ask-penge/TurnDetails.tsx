import { useId, useState } from "react";
import Box from "@mui/material/Box";
import ButtonBase from "@mui/material/ButtonBase";
import CircularProgress from "@mui/material/CircularProgress";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { useTranslation } from "react-i18next";

import { LineIcon } from "../components/LineIcon";
import { Pill } from "../components/primitives";
import type { Tone } from "../components/primitives";
import { i18n } from "../i18n";
import type { AskStreamEvidenceEvent } from "./contract";
import { groupToolSteps, toolLabel } from "./turns";
import type { ToolGroup, ToolStep, ToolTotals } from "./turns";

const coverageTone: Record<AskStreamEvidenceEvent["coverage"], Tone> = {
  full: "good",
  partial: "watch",
  missing: "critical",
};

const freshnessTone: Record<AskStreamEvidenceEvent["freshness"], Tone> = {
  fresh: "good",
  stale: "watch",
  missing: "critical",
};

type DisclosureProps = {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly leading?: React.ReactNode;
  readonly summary: React.ReactNode;
  readonly trailing?: React.ReactNode;
  readonly children: React.ReactNode;
};

/** Quiet inline disclosure used for tool activity and sources. */
function Disclosure({
  open,
  onToggle,
  leading,
  summary,
  trailing,
  children,
}: DisclosureProps): React.JSX.Element {
  const panelId = useId();
  return (
    <Box sx={{ minWidth: 0 }}>
      <ButtonBase
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        sx={{
          width: "100%",
          justifyContent: "flex-start",
          gap: 1,
          minHeight: { xs: "2.75rem", md: "2rem" },
          px: 0.5,
          mx: -0.5,
          borderRadius: "4px",
          color: "text.secondary",
          fontSize: "0.875rem",
          textAlign: "left",
          "&:hover": { color: "text.primary" },
        }}
      >
        <LineIcon
          name="right"
          aria-hidden="true"
          sx={{ fontSize: "1rem", transform: open ? "rotate(90deg)" : "none", flexShrink: 0 }}
        />
        {leading}
        <Box component="span" sx={{ minWidth: 0, overflowWrap: "anywhere" }}>
          {summary}
        </Box>
        {trailing !== undefined ? (
          <Box component="span" sx={{ ml: "auto", flexShrink: 0, pl: 1 }}>
            {trailing}
          </Box>
        ) : null}
      </ButtonBase>
      {open ? (
        <Box id={panelId} sx={{ pl: 0.5, pt: 0.5, pb: 1 }}>
          {children}
        </Box>
      ) : null}
    </Box>
  );
}

function StepIcon({
  status,
  settled,
}: {
  readonly status: ToolStep["status"];
  readonly settled: boolean;
}): React.JSX.Element {
  if (status === "complete") {
    return (
      <LineIcon
        name="success"
        aria-hidden="true"
        sx={{ fontSize: "1rem", color: "success.main" }}
      />
    );
  }
  if (status === "failed") {
    return (
      <LineIcon name="error" aria-hidden="true" sx={{ fontSize: "1rem", color: "error.main" }} />
    );
  }
  if (settled) {
    return (
      <LineIcon
        name="warning"
        aria-hidden="true"
        sx={{ fontSize: "1rem", color: "warning.main" }}
      />
    );
  }
  return (
    <CircularProgress
      size={14}
      thickness={5}
      aria-hidden="true"
      sx={{
        color: "text.secondary",
        "@media (prefers-reduced-motion: reduce)": {
          animation: "none",
          "& .MuiCircularProgress-circle": { animation: "none" },
        },
      }}
    />
  );
}

function groupStatusText(group: ToolGroup, settled: boolean): string {
  if (group.unfinished > 0) {
    return i18n.t(settled ? "ask:tools.groupStatus.interrupted" : "ask:tools.groupStatus.running");
  }
  if (group.failed === 0) {
    return i18n.t("ask:tools.groupStatus.complete");
  }
  return i18n.t(
    group.failed === group.calls
      ? "ask:tools.groupStatus.failed"
      : "ask:tools.groupStatus.partlyFailed",
  );
}

/** Several calls of one tool are shown as counts, since results cannot be matched to calls. */
function groupDetail(group: ToolGroup, settled: boolean): string {
  if (group.calls === 1) {
    return group.detail;
  }
  const counts = [
    group.complete > 0 ? i18n.t("ask:tools.counts.complete", { count: group.complete }) : null,
    group.failed > 0 ? i18n.t("ask:tools.counts.failed", { count: group.failed }) : null,
    group.unfinished > 0
      ? i18n.t(settled ? "ask:tools.counts.interrupted" : "ask:tools.counts.running", {
          count: group.unfinished,
        })
      : null,
  ].filter((count) => count !== null);
  const values = { calls: group.calls, counts: counts.join(", ") };
  return group.answerWide
    ? i18n.t("ask:tools.callsAnswerWide", values)
    : i18n.t("ask:tools.calls", values);
}

const noAmbiguousTools: ReadonlyMap<string, ToolTotals> = new Map();

export function ToolActivity({
  steps,
  settled,
  ambiguous = noAmbiguousTools,
}: {
  readonly steps: readonly ToolStep[];
  readonly settled: boolean;
  /** Answer-wide counts for tools whose results could not be matched to calls. */
  readonly ambiguous?: ReadonlyMap<string, ToolTotals>;
}): React.JSX.Element {
  const { t } = useTranslation("ask");
  const [toggled, setToggled] = useState<boolean | null>(null);
  const groups = groupToolSteps(steps, ambiguous);
  const running = !settled && groups.some((group) => group.unfinished > 0);
  const open = toggled ?? running;
  // Answer-wide groups cannot say whether their failures happened here, so they
  // only mark the summary as unclear instead of adding to its counts.
  const exact = groups.filter((group) => !group.answerWide);
  const failed = exact.reduce((sum, group) => sum + group.failed, 0);
  const interrupted = settled ? exact.reduce((sum, group) => sum + group.unfinished, 0) : 0;
  const unclear = groups.some(
    (group) => group.answerWide && (group.failed > 0 || (settled && group.unfinished > 0)),
  );
  const count = steps.length;
  const trailing =
    failed > 0
      ? t("tools.counts.failed", { count: failed })
      : interrupted > 0
        ? t("tools.counts.interrupted", { count: interrupted })
        : unclear
          ? t("tools.unclear")
          : null;

  return (
    <Disclosure
      open={open}
      onToggle={() => setToggled(!open)}
      leading={
        running ? (
          <StepIcon status="running" settled={false} />
        ) : (
          <StepIcon
            status={failed > 0 ? "failed" : trailing !== null ? "started" : "complete"}
            settled
          />
        )
      }
      summary={running ? t("tools.using", { count }) : t("tools.used", { count })}
      trailing={
        trailing !== null ? (
          <Typography component="span" sx={{ color: "warning.main", fontSize: "0.8125rem" }}>
            {trailing}
          </Typography>
        ) : undefined
      }
    >
      <Stack component="ul" sx={{ m: 0, p: 0, listStyle: "none" }}>
        {groups.map((group) => (
          <Box
            component="li"
            key={group.id}
            sx={{
              display: "flex",
              gap: 1,
              py: 0.75,
              borderTop: "1px solid",
              borderColor: "divider",
            }}
          >
            <Box sx={{ pt: "0.2rem", flexShrink: 0 }}>
              <StepIcon status={group.status} settled={settled} />
            </Box>
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <Stack direction="row" sx={{ gap: 1, justifyContent: "space-between" }}>
                <Typography
                  title={group.name}
                  sx={{
                    fontSize: "0.875rem",
                    fontWeight: 600,
                    minWidth: 0,
                    overflowWrap: "anywhere",
                  }}
                >
                  {toolLabel(group.name)}
                  {group.shown > 1 ? ` ×${group.shown}` : ""}
                </Typography>
                <Typography
                  component="span"
                  sx={{ color: "text.secondary", fontSize: "0.8125rem", flexShrink: 0 }}
                >
                  {groupStatusText(group, settled)}
                </Typography>
              </Stack>
              <Typography
                sx={{ color: "text.secondary", fontSize: "0.8125rem", overflowWrap: "anywhere" }}
              >
                {groupDetail(group, settled)}
              </Typography>
            </Box>
          </Box>
        ))}
      </Stack>
    </Disclosure>
  );
}

function needsAttention(item: AskStreamEvidenceEvent): boolean {
  return item.coverage !== "full" || item.freshness !== "fresh";
}

export function Sources({
  items,
}: {
  readonly items: readonly AskStreamEvidenceEvent[];
}): React.JSX.Element {
  const { t } = useTranslation("ask");
  const [open, setOpen] = useState(false);
  const attention = items.filter(needsAttention).length;
  return (
    <Disclosure
      open={open}
      onToggle={() => setOpen((current) => !current)}
      summary={t("sources.summary", { count: items.length })}
      trailing={
        attention > 0 ? (
          <Typography component="span" sx={{ color: "warning.main", fontSize: "0.8125rem" }}>
            {t("sources.attention", { count: attention })}
          </Typography>
        ) : (
          <Typography component="span" sx={{ color: "text.secondary", fontSize: "0.8125rem" }}>
            {t("sources.allGood")}
          </Typography>
        )
      }
    >
      <Stack component="ul" aria-label={t("sources.label")} sx={{ m: 0, p: 0, listStyle: "none" }}>
        {items.map((item) => (
          <Box
            component="li"
            key={item.id}
            sx={{ py: 1, borderTop: "1px solid", borderColor: "divider", minWidth: 0 }}
          >
            <Stack
              direction="row"
              sx={{ gap: 1, alignItems: "center", justifyContent: "space-between" }}
            >
              <Typography
                sx={{
                  fontWeight: 600,
                  fontSize: "0.9375rem",
                  minWidth: 0,
                  flex: 1,
                  overflowWrap: "anywhere",
                }}
              >
                {item.title}
              </Typography>
              <Pill tone={coverageTone[item.coverage]}>
                {t(`sources.coverage.${item.coverage}`)}
              </Pill>
            </Stack>
            <Typography
              sx={{ color: "text.secondary", fontSize: "0.8125rem", overflowWrap: "anywhere" }}
            >
              {item.source}
            </Typography>
            <Stack direction="row" sx={{ mt: 0.75, gap: 1, flexWrap: "wrap" }}>
              <Pill tone={freshnessTone[item.freshness]}>
                {t(`sources.freshness.${item.freshness}`)}
              </Pill>
              <Pill tone="info">
                {item.currency === "mixed" ? t("sources.mixedCurrency") : item.currency}
              </Pill>
            </Stack>
            <Typography
              sx={{
                mt: 0.75,
                fontSize: "0.875rem",
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
              }}
            >
              {item.summary}
            </Typography>
          </Box>
        ))}
      </Stack>
    </Disclosure>
  );
}

export function Assumptions({
  assumptions,
}: {
  readonly assumptions: readonly string[];
}): React.JSX.Element {
  const { t } = useTranslation("ask");
  const headingId = useId();
  return (
    <Box component="section" aria-labelledby={headingId}>
      <Typography
        id={headingId}
        sx={{ fontSize: "0.8125rem", fontWeight: 600, color: "text.secondary" }}
      >
        {t("sources.assumptions")}
      </Typography>
      <Box
        component="ul"
        sx={{ m: 0, mt: 0.5, pl: 2.5, color: "text.secondary", fontSize: "0.8125rem" }}
      >
        {assumptions.map((assumption) => (
          <li key={assumption}>{assumption}</li>
        ))}
      </Box>
    </Box>
  );
}
