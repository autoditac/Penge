import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Link from "@mui/material/Link";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";

import { LineIcon } from "../components/LineIcon";
import type { Tone } from "../components/primitives";
import { Composer, isKeyboardFocus } from "./Composer";
import { AssistantTurn, UserMessage, turnStatusAnnouncement } from "./TurnView";
import type { AskStreamEvent, AskTransport, AskTransportSession } from "./contract";
import { createAskStreamValidator } from "./contract";
import { createTurn, turnsReducer } from "./turns";

type AuthState = "linked" | "not-linked" | "expired" | "not-configured";
type AuthMode = "oauth" | "local";
type ServiceState = "not-configured" | "loading" | "ready" | "error";

const visuallyHidden = {
  position: "absolute",
  width: "1px",
  height: "1px",
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
} as const;

type AskPengePageProps = {
  readonly transport?: AskTransport;
  readonly authMode?: AuthMode;
  readonly authState?: AuthState;
  readonly githubLogin?: string | null;
  readonly modelId?: string;
  readonly modelAvailable?: boolean;
  readonly featureEnabled?: boolean;
  readonly serviceState?: ServiceState;
  readonly serviceError?: string | null;
  readonly onLinkGitHub?: () => void;
  readonly onUnlinkGitHub?: () => void;
  readonly onRetryStatus?: () => void;
  readonly onAuthExpired?: () => void;
  readonly onModelUnavailable?: () => void;
};

const ANSWER_BUFFER_MS = 120;
const FOLLOW_THRESHOLD_PX = 160;

const SUGGESTIONS = [
  "Which balances and tax-check items need a fresh review before the next quarter?",
  "How fresh is each connected source, and where is coverage missing?",
  "Where do our net worth and cashflow stand in EUR and DKK today?",
  "Which risks in our retirement plan matter most?",
] as const;

const toneColor: Record<Tone, string> = {
  good: "success.main",
  watch: "warning.main",
  critical: "error.main",
  info: "text.secondary",
  neutral: "text.secondary",
};

export function AskPengePage({
  transport,
  authMode = "oauth",
  authState = "not-configured",
  githubLogin = null,
  modelId = "hydrafusion",
  modelAvailable = false,
  featureEnabled = transport !== undefined,
  serviceState = transport === undefined ? "not-configured" : "ready",
  serviceError = null,
  onLinkGitHub,
  onUnlinkGitHub,
  onRetryStatus,
  onAuthExpired,
  onModelUnavailable,
}: AskPengePageProps): React.JSX.Element {
  const [turns, dispatch] = useReducer(turnsReducer, []);
  const [announcement, setAnnouncement] = useState<{ id: number; text: string } | null>(null);
  const [draft, setDraft] = useState<string>("");
  const sessionRef = useRef<AskTransportSession | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const attemptRef = useRef<number>(0);
  const turnIdRef = useRef<number>(0);
  const activeTurnIdRef = useRef<number | null>(null);
  const answerBufferRef = useRef<string>("");
  const answerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const announcementIdRef = useRef(0);
  // Text flushed since the last committed announcement. Several flushes can land in one
  // React batch (a tool call flushes the open segment, and a stream chunk can carry many
  // events); replacing the live-log node per flush would drop all but the last.
  const pendingAnnouncementRef = useRef("");
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const composerActionRef = useRef<HTMLButtonElement | null>(null);
  // Suggestions, Retry and Reconnect disappear once a new turn starts; a keyboard
  // user who pressed one is taken to the composer instead of the page body.
  const refocusComposerRef = useRef(false);
  const composerBoxRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(true);
  const canAsk =
    transport !== undefined &&
    serviceState === "ready" &&
    featureEnabled &&
    authState === "linked" &&
    modelAvailable;
  const lastTurn = turns.at(-1);
  const isStreaming = lastTurn?.state === "streaming";
  const isLocalAuth = authMode === "local";
  const lastStatus = lastTurn === undefined ? null : turnStatusAnnouncement(lastTurn, isLocalAuth);

  useLayoutEffect(() => {
    if (!refocusComposerRef.current) {
      return;
    }
    refocusComposerRef.current = false;
    const active = document.activeElement;
    if (active !== null && active !== document.body) {
      return;
    }
    const action = composerActionRef.current;
    if (action !== null && !action.disabled) {
      action.focus();
    } else {
      composerRef.current?.focus();
    }
  }, [lastTurn?.id]);

  // A layout effect, so no flush can slip in between the commit and the reset.
  useLayoutEffect(() => {
    pendingAnnouncementRef.current = "";
  }, [announcement]);

  useEffect(() => {
    return () => {
      sessionRef.current?.close();
      unsubscribeRef.current?.();
      discardBufferedAnswer();
    };
  }, []);

  // Follow the answer while it streams, but never pull the reader back once
  // they scrolled up to read earlier text.
  useEffect(() => {
    const updateFollow = (): void => {
      const root = document.documentElement;
      followRef.current =
        root.scrollHeight - window.scrollY - window.innerHeight < FOLLOW_THRESHOLD_PX;
    };
    window.addEventListener("scroll", updateFollow, { passive: true });
    return () => window.removeEventListener("scroll", updateFollow);
  }, []);

  useEffect(() => {
    const end = endRef.current;
    if (turns.length === 0 || end === null || !followRef.current) {
      return;
    }
    end.style.scrollMarginBottom = `${(composerBoxRef.current?.offsetHeight ?? 0) + 16}px`;
    end.scrollIntoView?.({ block: "end" });
  }, [turns]);

  function discardBufferedAnswer(): void {
    if (answerTimerRef.current !== null) {
      clearTimeout(answerTimerRef.current);
      answerTimerRef.current = null;
    }
    answerBufferRef.current = "";
    pendingAnnouncementRef.current = "";
  }

  function flushBufferedAnswer(): void {
    if (answerTimerRef.current !== null) {
      clearTimeout(answerTimerRef.current);
      answerTimerRef.current = null;
    }
    if (answerBufferRef.current.length === 0) {
      return;
    }

    const chunk = answerBufferRef.current;
    answerBufferRef.current = "";
    const turnId = activeTurnIdRef.current;
    if (turnId !== null) {
      dispatch({ type: "text", turnId, text: chunk });
      pendingAnnouncementRef.current += chunk;
      setAnnouncement({
        id: ++announcementIdRef.current,
        text: pendingAnnouncementRef.current,
      });
    }
  }

  function bufferAnswerDelta(delta: string): void {
    answerBufferRef.current += delta;
    if (answerTimerRef.current === null) {
      answerTimerRef.current = setTimeout(flushBufferedAnswer, ANSWER_BUFFER_MS);
    }
  }

  async function stopSession(): Promise<void> {
    const attempt = attemptRef.current;
    const turnId = activeTurnIdRef.current;
    const session = sessionRef.current;
    const unsubscribe = unsubscribeRef.current;
    if (sessionRef.current === session) {
      sessionRef.current = null;
    }
    if (unsubscribeRef.current === unsubscribe) {
      unsubscribeRef.current = null;
    }
    unsubscribe?.();
    flushBufferedAnswer();
    if (turnId !== null) {
      dispatch({ type: "state", turnId, state: "cancelled" });
    }
    try {
      await session?.stop();
    } catch {
      if (attemptRef.current === attempt && turnId !== null) {
        dispatch({
          type: "localError",
          turnId,
          error: {
            title: "Cancellation could not be confirmed",
            message:
              "The server could not confirm cancellation. The local stream was closed; reconnect before asking again.",
          },
        });
        dispatch({ type: "state", turnId, state: "disconnected" });
      }
    } finally {
      session?.close();
    }
  }

  function startSession(question: string, replaceLast = false): void {
    // Keyboard shortcuts bypass the disabled send button, so an active session must block here too.
    if (!question.trim() || !canAsk || transport === undefined || sessionRef.current !== null) {
      return;
    }

    if (unsubscribeRef.current !== null) {
      unsubscribeRef.current();
    }

    attemptRef.current += 1;
    const normalizedQuestion = question.trim();
    const nextSession = transport.start({ question: normalizedQuestion });
    const turnId = ++turnIdRef.current;
    const validateEvent = createAskStreamValidator();
    let protocolFailed = false;
    sessionRef.current = nextSession;
    activeTurnIdRef.current = turnId;
    discardBufferedAnswer();
    followRef.current = true;
    setAnnouncement(null);
    dispatch({ type: "start", turn: createTurn(turnId, normalizedQuestion), replaceLast });

    let unsubscribe = (): void => undefined;
    const unsubscribeAfterDispatch = (): void => {
      queueMicrotask(() => {
        unsubscribe();
        if (unsubscribeRef.current === unsubscribe) {
          unsubscribeRef.current = null;
        }
      });
    };
    const finishLocalSession = (): void => {
      nextSession.close();
      if (sessionRef.current === nextSession) {
        sessionRef.current = null;
      }
      unsubscribeAfterDispatch();
    };
    unsubscribe = nextSession.subscribe((candidate) => {
      if (protocolFailed) {
        return;
      }
      let event: AskStreamEvent;
      try {
        event = validateEvent(candidate);
      } catch {
        protocolFailed = true;
        flushBufferedAnswer();
        finishLocalSession();
        dispatch({
          type: "localError",
          turnId,
          error: {
            title: "Unsupported answer stream",
            message:
              "The answer stream did not match Ask Penge protocol 1.0. Reconnect after the backend contract is updated.",
          },
        });
        dispatch({ type: "state", turnId, state: "error" });
        return;
      }

      if (event.type === "text") {
        bufferAnswerDelta(event.delta);
        return;
      }

      // Flush first so buffered text keeps its order around the tool step. A new call
      // then ends the text segment; progress for an earlier call leaves it open.
      if (event.type === "tool") {
        flushBufferedAnswer();
      }
      dispatch({ type: "event", turnId, event });
      if (event.type === "error") {
        flushBufferedAnswer();
        dispatch({
          type: "state",
          turnId,
          state: event.code === "session_interrupted" ? "disconnected" : "error",
        });
        finishLocalSession();
        if (event.code === "auth_expired") {
          onAuthExpired?.();
        }
        if (event.code === "hydrafusion_unavailable") {
          onModelUnavailable?.();
        }
      }
      if (event.type === "completion") {
        flushBufferedAnswer();
        dispatch({
          type: "state",
          turnId,
          state: event.finishReason === "cancelled" ? "cancelled" : "complete",
        });
        finishLocalSession();
      }
    });
    unsubscribeRef.current = unsubscribe;
  }

  const ask = (question: string): void => {
    if (!canAsk || sessionRef.current !== null || question.trim() === "") {
      return;
    }
    setDraft("");
    startSession(question);
  };

  const rememberKeyboardFocus = (): void => {
    const active = document.activeElement;
    refocusComposerRef.current = active !== null && isKeyboardFocus(active);
  };

  const askSuggestion = (question: string): void => {
    rememberKeyboardFocus();
    ask(question);
  };

  const retry = (question: string): void => {
    rememberKeyboardFocus();
    startSession(question, true);
  };

  const startNewChat = (): void => {
    if (sessionRef.current !== null) {
      void stopSession();
    }
    // Invalidates a pending stop failure so it cannot resurface on the cleared transcript.
    attemptRef.current += 1;
    activeTurnIdRef.current = null;
    discardBufferedAnswer();
    setAnnouncement(null);
    dispatch({ type: "reset" });
    composerRef.current?.focus();
  };

  const modelLabel = isLocalAuth
    ? `GitHub Copilot SDK (local · ${modelId})`
    : "Copilot Fusion (experimental · hydrafusion)";
  const availability: { readonly tone: Tone; readonly label: string } =
    serviceState === "loading"
      ? { tone: "info", label: "Checking Ask Penge status" }
      : serviceState === "error"
        ? { tone: "critical", label: "Ask Penge status unavailable" }
        : serviceState === "ready" && featureEnabled && modelAvailable
          ? {
              tone: "good",
              label: isLocalAuth
                ? `Copilot SDK ready (${modelId})`
                : "Exact Copilot Fusion available",
            }
          : {
              tone: "critical",
              label: isLocalAuth ? "Copilot SDK unavailable" : "Exact Copilot Fusion unavailable",
            };

  return (
    <Box
      sx={{
        width: "100%",
        maxWidth: "56rem",
        mx: "auto",
        minWidth: 0,
        display: "flex",
        flexDirection: "column",
        gap: 2,
        minHeight: { xs: "calc(100dvh - 12rem)", md: "calc(100dvh - 10rem)" },
      }}
    >
      <Box
        component="header"
        sx={{
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 1.5,
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          <Typography component="h1" variant="h4" sx={{ fontWeight: 600 }}>
            Ask Penge
          </Typography>
          <Stack
            direction="row"
            sx={{
              mt: 0.5,
              alignItems: "center",
              flexWrap: "wrap",
              columnGap: 1.5,
              rowGap: 0.25,
              color: "text.secondary",
              fontSize: "0.8125rem",
            }}
          >
            <Box component="span">{modelLabel}</Box>
            <Box component="span" sx={{ display: "inline-flex", alignItems: "center", gap: 0.75 }}>
              <Box
                component="span"
                aria-hidden="true"
                sx={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  bgcolor: toneColor[availability.tone],
                }}
              />
              {availability.label}
            </Box>
            {authState === "linked" && isLocalAuth ? (
              <Box component="span">
                {githubLogin === null
                  ? "Signed in locally"
                  : `Signed in locally as @${githubLogin}`}
              </Box>
            ) : null}
            {authState === "linked" && !isLocalAuth ? (
              <Box component="span">
                {githubLogin === null ? "GitHub linked" : `Linked as @${githubLogin}`}
              </Box>
            ) : null}
            {authState === "linked" && !isLocalAuth && onUnlinkGitHub ? (
              <Link
                component="button"
                type="button"
                onClick={onUnlinkGitHub}
                sx={{ fontSize: "inherit", color: "inherit" }}
              >
                Unlink GitHub account
              </Link>
            ) : null}
            <Box component="span">EUR + DKK supported</Box>
          </Stack>
        </Box>
        {turns.length > 0 ? (
          <Button
            variant="outlined"
            color="inherit"
            size="small"
            startIcon={<LineIcon name="add" />}
            onClick={startNewChat}
            sx={{ borderColor: "divider", minHeight: "2.25rem" }}
          >
            New chat
          </Button>
        ) : null}
      </Box>

      {serviceState === "loading" ? (
        <Alert severity="info" variant="outlined" sx={{ borderRadius: "6px" }}>
          Checking the server-derived GitHub linkage, feature gate, and exact Copilot Fusion
          availability.
        </Alert>
      ) : serviceState === "error" ? (
        <Alert
          severity="error"
          variant="outlined"
          action={
            onRetryStatus ? (
              <Button color="inherit" size="small" onClick={onRetryStatus}>
                Retry status
              </Button>
            ) : undefined
          }
          sx={{ borderRadius: "6px" }}
        >
          <Box component="strong" sx={{ display: "block" }}>
            Ask Penge status is unavailable
          </Box>
          {serviceError ?? "The trusted chat status could not be loaded. No request will be sent."}
        </Alert>
      ) : serviceState === "ready" && !featureEnabled ? (
        <Alert severity="warning" variant="outlined" sx={{ borderRadius: "6px" }}>
          <Box component="strong" sx={{ display: "block" }}>
            Ask Penge is disabled by the service
          </Box>
          The backend feature gate is closed. No request will be sent.
        </Alert>
      ) : !modelAvailable ? (
        <Alert severity="warning" variant="outlined" sx={{ borderRadius: "6px" }}>
          <Box component="strong" sx={{ display: "block" }}>
            {isLocalAuth
              ? "Local Copilot SDK model is unavailable"
              : "Exact Copilot Fusion is unavailable"}
          </Box>
          {isLocalAuth ? (
            <>
              Configured model <Box component="code">{modelId}</Box> is unavailable or local GitHub
              Copilot authentication is not ready.
            </>
          ) : (
            <>
              The exact <Box component="code">hydrafusion</Box> entitlement is unavailable or the
              chat backend is not configured. Ask Penge will not send a request or substitute
              another model.
            </>
          )}
        </Alert>
      ) : null}

      {authState !== "linked" ? (
        <GitHubStatusCard
          authMode={authMode}
          authState={authState}
          onLink={onLinkGitHub}
          onUnlink={onUnlinkGitHub}
        />
      ) : null}

      <Box sx={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
        {turns.length === 0 ? (
          <EmptyConversation canAsk={canAsk} onSuggest={askSuggestion} />
        ) : (
          <Stack
            component="ol"
            aria-label="Conversation transcript"
            sx={{ m: 0, p: 0, gap: 3, listStyle: "none", minWidth: 0 }}
          >
            {turns.flatMap((turn) => [
              <UserMessage key={`${turn.id}-question`} text={turn.question} />,
              <AssistantTurn
                key={`${turn.id}-answer`}
                turn={turn}
                isLast={turn.id === lastTurn?.id}
                canAsk={canAsk}
                isLocalAuth={isLocalAuth}
                onRetry={retry}
              />,
            ])}
          </Stack>
        )}
        <div ref={endRef} />
      </Box>

      <Box
        role="log"
        aria-label="Answer updates"
        aria-live="polite"
        aria-relevant="additions"
        sx={visuallyHidden}
      >
        {announcement !== null && <span key={announcement.id}>{announcement.text}</span>}
      </Box>

      {/* Persistent, so assistive tech is already listening when the outcome arrives. */}
      <Box role="status" aria-label="Answer status" aria-atomic="true" sx={visuallyHidden}>
        {lastTurn !== undefined && lastStatus !== null ? (
          <span key={lastTurn.id}>{lastStatus}</span>
        ) : null}
      </Box>

      <Box
        ref={composerBoxRef}
        sx={{
          position: "sticky",
          bottom: "calc(3.9rem + env(safe-area-inset-bottom))",
          zIndex: 1,
          pt: 1,
          pb: 1,
          bgcolor: "background.default",
          "@media (min-width: 680px)": { bottom: 0 },
        }}
      >
        <Composer
          value={draft}
          onChange={setDraft}
          onSubmit={() => ask(draft)}
          onStop={() => void stopSession()}
          streaming={isStreaming}
          canAsk={canAsk}
          inputRef={composerRef}
          actionRef={composerActionRef}
          note={
            canAsk
              ? "Each question is answered on its own; the conversation is not saved."
              : "Asking stays disabled until identity and exact-model availability are confirmed by the backend."
          }
        />
      </Box>
    </Box>
  );
}

function EmptyConversation({
  canAsk,
  onSuggest,
}: {
  readonly canAsk: boolean;
  readonly onSuggest: (question: string) => void;
}): React.JSX.Element {
  return (
    <Stack
      sx={{
        flex: 1,
        justifyContent: "center",
        gap: 2.5,
        pt: { xs: 2, md: 4 },
        pb: { xs: 2, md: 12 },
        minWidth: 0,
      }}
    >
      <Box>
        <Typography component="h2" sx={{ fontSize: "1.25rem", fontWeight: 600, lineHeight: 1.3 }}>
          Ask about your household finances
        </Typography>
        <Typography sx={{ mt: 0.75, color: "text.secondary", maxWidth: "52ch" }}>
          Answers come from read-only Penge evidence, with tool progress, source freshness and
          coverage shown next to every answer.
        </Typography>
        {canAsk ? null : (
          <Typography sx={{ mt: 1.5, color: "text.secondary" }}>
            No request has been sent. Linkage, exact-model entitlement, and the bounded backend must
            be available first.
          </Typography>
        )}
      </Box>
      <Box
        component="ul"
        aria-label="Suggested questions"
        sx={{
          m: 0,
          p: 0,
          listStyle: "none",
          display: "grid",
          gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" },
          gap: 1,
        }}
      >
        {SUGGESTIONS.map((suggestion) => (
          <li key={suggestion}>
            <Button
              variant="outlined"
              color="inherit"
              disabled={!canAsk}
              onClick={() => onSuggest(suggestion)}
              sx={{
                width: "100%",
                height: "100%",
                minHeight: "2.75rem",
                justifyContent: "flex-start",
                textAlign: "left",
                fontWeight: 500,
                lineHeight: 1.4,
                borderColor: "divider",
                px: 1.5,
                py: 1,
              }}
            >
              {suggestion}
            </Button>
          </li>
        ))}
      </Box>
    </Stack>
  );
}

export function GitHubStatusCard({
  authMode = "oauth",
  authState,
  onLink,
  onUnlink,
}: {
  readonly authMode?: AuthMode;
  readonly authState: AuthState;
  readonly onLink: (() => void) | undefined;
  readonly onUnlink: (() => void) | undefined;
}): React.JSX.Element {
  const frame = {
    border: "1px solid",
    borderColor: "divider",
    borderRadius: "4px",
    p: 1.5,
  } as const;

  if (authMode === "local") {
    return (
      <Box sx={frame}>
        <Stack spacing={0.5}>
          <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
            Local GitHub Copilot SDK
          </Typography>
          <Typography color="text.secondary">
            Sign in locally with <code>gh auth login</code> or set <code>COPILOT_GITHUB_TOKEN</code>
            , then refresh status.
          </Typography>
        </Stack>
      </Box>
    );
  }
  return (
    <Box sx={frame}>
      <Stack spacing={1}>
        <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
          GitHub account
        </Typography>
        <Typography color="text.secondary">
          {authState === "expired"
            ? "This GitHub authorization expired. Reauthenticate before a live bounded session."
            : authState === "not-configured"
              ? "GitHub account linking is not configured. No local control can simulate a verified identity."
              : "Connect your own account before asking for exact Copilot Fusion or Copilot-backed household answers."}
        </Typography>
        {onLink ? (
          <Link component="button" type="button" onClick={onLink} sx={{ textAlign: "left" }}>
            {authState === "expired" ? "Reauthenticate GitHub account" : "Link GitHub account"}
          </Link>
        ) : (
          <Button variant="outlined" size="small" disabled sx={{ alignSelf: "flex-start" }}>
            GitHub linking unavailable
          </Button>
        )}
        {authState === "expired" && onUnlink ? (
          <Link component="button" type="button" onClick={onUnlink} sx={{ textAlign: "left" }}>
            Unlink GitHub account
          </Link>
        ) : null}
      </Stack>
    </Box>
  );
}
