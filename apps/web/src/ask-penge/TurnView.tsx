import { useEffect, useRef, useState } from "react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Stack from "@mui/material/Stack";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTranslation } from "react-i18next";

import { LineIcon } from "../components/LineIcon";
import { Pill } from "../components/primitives";
import type { Tone } from "../components/primitives";
import { i18n } from "../i18n";
import { AnswerMarkdown } from "./AnswerMarkdown";
import { ChatIcon } from "./ChatIcons";
import type { AskStreamCompletionEvent, AskStreamErrorEvent } from "./contract";
import { Assumptions, Sources, ToolActivity } from "./TurnDetails";
import { ambiguousToolTotals, answerText } from "./turns";
import type { StreamState, Turn, TurnPart, ToolStep } from "./turns";

const visuallyHidden = {
  position: "absolute",
  width: "1px",
  height: "1px",
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
} as const;

const reducedMotion = { "@media (prefers-reduced-motion: reduce)": { animation: "none" } } as const;

export function completionSeverity(completion: AskStreamCompletionEvent): "success" | "warning" {
  return completion.finishReason === "completed" &&
    completion.coverage === "full" &&
    completion.freshness === "fresh"
    ? "success"
    : "warning";
}

export function answerStatusBadge(
  state: StreamState,
  completion: AskStreamCompletionEvent | undefined,
): { readonly tone: Tone; readonly label: string } {
  switch (state) {
    case "streaming":
      return { tone: "info", label: i18n.t("ask:status.streaming") };
    case "complete":
      if (completion === undefined) {
        return { tone: "critical", label: i18n.t("ask:status.incomplete") };
      }
      return completionSeverity(completion) === "success"
        ? { tone: "good", label: i18n.t("ask:status.ready") }
        : { tone: "watch", label: i18n.t("ask:status.needsReview") };
    case "cancelled":
      return { tone: "watch", label: i18n.t("ask:status.stopped") };
    case "error":
      return { tone: "critical", label: i18n.t("ask:status.incomplete") };
    case "disconnected":
      return { tone: "watch", label: i18n.t("ask:status.interrupted") };
  }
}

export function streamErrorTitle(error: AskStreamErrorEvent, isLocalAuth: boolean): string {
  switch (error.code) {
    case "auth_expired":
      return i18n.t(
        isLocalAuth ? "ask:errorTitles.localSignInRequired" : "ask:errorTitles.signInExpired",
      );
    case "hydrafusion_unavailable":
      return i18n.t("ask:errorTitles.unavailable");
    case "rate_limit":
      return i18n.t("ask:errorTitles.rateLimit");
    case "session_interrupted":
      return i18n.t("ask:errorTitles.interrupted");
    case "data_missing":
      return i18n.t("ask:errorTitles.dataMissing");
    case "missing_fx":
      return i18n.t("ask:errorTitles.missingFx");
    case "tool_timeout":
      return i18n.t("ask:errorTitles.toolTimeout");
  }
}

/** What a screen reader hears once a turn settles; nothing while it streams.
 *
 * The answer text reaches the `Answer updates` log as it streams, but the outcome
 * (ready, needs review, stopped, failed) is only visible in the turn footer, which
 * a reader who stays in the composer would otherwise never hear.
 */
export function turnStatusAnnouncement(turn: Turn, isLocalAuth: boolean): string | null {
  if (turn.state === "streaming") {
    return null;
  }
  const completion =
    turn.state === "complete" || turn.state === "cancelled" ? turn.completion : undefined;
  const parts = [answerStatusBadge(turn.state, completion).label];
  if (turn.localError !== null) {
    parts.push(turn.localError.title);
  } else if (turn.streamError !== null) {
    parts.push(streamErrorTitle(turn.streamError, isLocalAuth));
  } else if (completion !== undefined) {
    parts.push(completion.summary);
  }
  return parts.map((part) => part.trim().replace(/[.!?]$/, "")).join(". ") + ".";
}

type TurnBlock =
  | { readonly kind: "text"; readonly id: string; readonly text: string }
  | { readonly kind: "tools"; readonly id: string; readonly steps: readonly ToolStep[] };

function toBlocks(parts: readonly TurnPart[]): readonly TurnBlock[] {
  const blocks: TurnBlock[] = [];
  for (const part of parts) {
    if (part.kind === "text") {
      if (part.text.trim().length > 0) {
        blocks.push({ kind: "text", id: part.id, text: part.text });
      }
      continue;
    }
    const last = blocks.at(-1);
    if (last?.kind === "tools") {
      blocks[blocks.length - 1] = { ...last, steps: [...last.steps, part] };
    } else {
      blocks.push({ kind: "tools", id: part.id, steps: [part] });
    }
  }
  return blocks;
}

export function UserMessage({ text }: { readonly text: string }): React.JSX.Element {
  const { t } = useTranslation("ask");
  return (
    <Box component="li" sx={{ listStyle: "none", display: "flex", justifyContent: "flex-end" }}>
      <Box component="span" sx={visuallyHidden}>
        {t("turn.youAsked")}
      </Box>
      <Box
        sx={{
          maxWidth: { xs: "92%", sm: "85%" },
          px: 1.75,
          py: 1.25,
          border: "1px solid",
          borderColor: "divider",
          borderRadius: "4px",
          bgcolor: "background.paper",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          lineHeight: 1.55,
        }}
      >
        {text}
      </Box>
    </Box>
  );
}

/** A finished, fully evidenced answer stays quiet; anything else is flagged with a tone. */
function StatusLabel({
  tone,
  label,
}: {
  readonly tone: Tone;
  readonly label: string;
}): React.JSX.Element {
  if (tone !== "good") {
    return <Pill tone={tone}>{label}</Pill>;
  }
  return (
    <Stack
      direction="row"
      sx={{
        alignItems: "center",
        gap: 0.5,
        color: "text.secondary",
        fontSize: "0.8125rem",
        fontWeight: 500,
      }}
    >
      <ChatIcon name="check" aria-hidden="true" sx={{ fontSize: "1rem", color: "success.main" }} />
      {label}
    </Stack>
  );
}

function CopyAnswerButton({ text }: { readonly text: string }): React.JSX.Element | null {
  const { t } = useTranslation("ask");
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) {
        clearTimeout(timer.current);
      }
    },
    [],
  );

  if (typeof navigator === "undefined" || navigator.clipboard === undefined || text === "") {
    return null;
  }

  const copy = (): void => {
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        if (timer.current !== null) {
          clearTimeout(timer.current);
        }
        timer.current = setTimeout(() => setCopied(false), 2000);
      },
      () => undefined,
    );
  };

  return (
    <Tooltip title={t(copied ? "turn.copied" : "turn.copy")} disableTouchListener>
      <IconButton size="small" aria-label={t(copied ? "turn.copied" : "turn.copy")} onClick={copy}>
        <ChatIcon name={copied ? "check" : "copy"} />
      </IconButton>
    </Tooltip>
  );
}

function WorkingIndicator(): React.JSX.Element {
  const { t } = useTranslation("ask");
  return (
    <Stack
      direction="row"
      sx={{ alignItems: "center", gap: 1, color: "text.secondary", fontSize: "0.875rem" }}
    >
      <Box aria-hidden="true" sx={{ display: "inline-flex", gap: "3px" }}>
        {[0, 1, 2].map((index) => (
          <Box
            key={index}
            component="span"
            sx={{
              width: 5,
              height: 5,
              borderRadius: "50%",
              bgcolor: "currentColor",
              animation: "askPulse 1.2s ease-in-out infinite",
              animationDelay: `${index * 0.15}s`,
              "@keyframes askPulse": { "0%, 80%, 100%": { opacity: 0.25 }, "40%": { opacity: 1 } },
              ...reducedMotion,
            }}
          />
        ))}
      </Box>
      {t("turn.working")}
    </Stack>
  );
}

type AssistantTurnProps = {
  readonly turn: Turn;
  readonly isLast: boolean;
  readonly canAsk: boolean;
  readonly isLocalAuth: boolean;
  readonly onRetry: (question: string) => void;
};

export function AssistantTurn({
  turn,
  isLast,
  canAsk,
  isLocalAuth,
  onRetry,
}: AssistantTurnProps): React.JSX.Element {
  const { t } = useTranslation(["ask", "common"]);
  const streaming = turn.state === "streaming";
  const blocks = toBlocks(turn.parts);
  const ambiguousTools = ambiguousToolTotals(turn);
  const completion =
    turn.state === "complete" || turn.state === "cancelled" ? turn.completion : undefined;
  const status = answerStatusBadge(turn.state, completion);
  const text = answerText(turn);

  return (
    <Box component="li" sx={{ listStyle: "none", minWidth: 0 }}>
      <Stack sx={{ gap: 1.25, minWidth: 0 }}>
        <Typography
          component="span"
          sx={{ fontSize: "0.8125rem", fontWeight: 650, color: "text.secondary" }}
        >
          Penge
        </Typography>

        {blocks.map((block) =>
          block.kind === "text" ? (
            <AnswerMarkdown key={block.id} text={block.text} />
          ) : (
            <ToolActivity
              key={block.id}
              steps={block.steps}
              settled={!streaming}
              ambiguous={ambiguousTools}
            />
          ),
        )}

        {streaming ? <WorkingIndicator /> : null}

        {turn.localError !== null ? (
          <Alert severity="error" variant="outlined" sx={{ borderRadius: "6px" }}>
            <Box component="strong" sx={{ display: "block" }}>
              {turn.localError.title}
            </Box>
            {turn.localError.message}
          </Alert>
        ) : null}

        {turn.streamError !== null ? (
          <Alert severity="error" variant="outlined" sx={{ borderRadius: "6px" }}>
            <Box component="strong" sx={{ display: "block" }}>
              {streamErrorTitle(turn.streamError, isLocalAuth)}
            </Box>
            <Box component="span" sx={{ display: "block", mt: 0.5 }}>
              {turn.streamError.message}
            </Box>
          </Alert>
        ) : null}

        {turn.state === "cancelled" ? (
          <Typography sx={{ color: "text.secondary", fontSize: "0.875rem" }}>
            {t("turn.cancelled")}
          </Typography>
        ) : null}

        {turn.state === "disconnected" ? (
          <Alert
            severity="warning"
            variant="outlined"
            action={
              isLast ? (
                <Button
                  color="inherit"
                  size="small"
                  disabled={!canAsk}
                  onClick={() => onRetry(turn.question)}
                >
                  {t("turn.reconnect")}
                </Button>
              ) : undefined
            }
            sx={{ borderRadius: "6px" }}
          >
            {t(canAsk ? "turn.interrupted" : "turn.interruptedBlocked")} {t("turn.notPersisted")}
          </Alert>
        ) : null}

        {turn.evidence.length > 0 ? <Sources items={turn.evidence} /> : null}

        {!streaming ? (
          <Stack sx={{ gap: 1 }}>
            <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap" }}>
              <StatusLabel tone={status.tone} label={status.label} />
              {completion !== undefined ? (
                <Typography
                  data-severity={completionSeverity(completion)}
                  sx={{ fontSize: "0.875rem", color: "text.secondary" }}
                >
                  {completion.summary}
                </Typography>
              ) : null}
              <Box sx={{ ml: "auto", display: "flex", gap: 0.5 }}>
                <CopyAnswerButton text={text} />
                {isLast && canAsk && turn.state !== "disconnected" ? (
                  <Tooltip title={t("common:actions.retry")} disableTouchListener>
                    <IconButton
                      size="small"
                      aria-label={t("common:actions.retry")}
                      onClick={() => onRetry(turn.question)}
                    >
                      <LineIcon name="refresh" />
                    </IconButton>
                  </Tooltip>
                ) : null}
              </Box>
            </Stack>
            {completion?.assumptions.length ? (
              <Assumptions assumptions={completion.assumptions} />
            ) : null}
          </Stack>
        ) : null}
      </Stack>
    </Box>
  );
}
