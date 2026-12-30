import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";
import Drawer from "@mui/material/Drawer";
import IconButton from "@mui/material/IconButton";
import Link from "@mui/material/Link";
import List from "@mui/material/List";
import ListItem from "@mui/material/ListItem";
import ListItemButton from "@mui/material/ListItemButton";
import ListItemText from "@mui/material/ListItemText";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { useTranslation } from "react-i18next";

import { LineIcon } from "../components/LineIcon";
import { currentLanguage, i18n } from "../i18n";
import { displayIsoDate } from "../i18n/format";
import { Composer, isKeyboardFocus } from "./Composer";
import { AssistantTurn, UserMessage, turnStatusAnnouncement } from "./TurnView";
import type {
  AskConversationDetail,
  AskConversationSummary,
  AskStreamEvent,
  AskTransport,
  AskTransportSession,
} from "./contract";
import { createAskStreamValidator } from "./contract";
import { createTurn, turnsFromConversationMessages, turnsReducer } from "./turns";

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
  readonly modelAvailable?: boolean;
  readonly featureEnabled?: boolean;
  readonly serviceState?: ServiceState;
  readonly serviceError?: string | null;
  readonly onLinkGitHub?: () => void;
  readonly onUnlinkGitHub?: () => void;
  readonly onRetryStatus?: () => void;
  /** Names what the service-error Retry action repeats; defaults to the translated "Retry". */
  readonly retryLabel?: string;
  readonly onAuthExpired?: () => void;
  readonly onModelUnavailable?: () => void;
  readonly onListConversations?: () => Promise<readonly AskConversationSummary[]>;
  readonly onLoadConversation?: (conversationId: string) => Promise<AskConversationDetail>;
  readonly onDeleteConversation?: (conversationId: string) => Promise<void>;
};

const ANSWER_BUFFER_MS = 120;
const FOLLOW_THRESHOLD_PX = 160;

const SUGGESTION_KEYS = [
  "netWorthYtd",
  "portfolioPerformance",
  "spendingDrivers",
  "pfaPension",
  "dkDeTaxCheck",
  "idleCash",
] as const;

type ChatNotice = {
  readonly text: string;
  readonly action?: { readonly label: string; readonly onClick: () => void };
};

/** One quiet line under the composer that says why asking is blocked, with
 * the single action that unblocks it. The chat is the whole page, so service
 * and sign-in states never get their own panels. */
function chatNotice({
  authMode,
  authState,
  featureEnabled,
  modelAvailable,
  serviceState,
  serviceError,
  onLinkGitHub,
  onRetryStatus,
  retryLabel,
}: {
  readonly authMode: AuthMode;
  readonly authState: AuthState;
  readonly featureEnabled: boolean;
  readonly modelAvailable: boolean;
  readonly serviceState: ServiceState;
  readonly serviceError: string | null;
  readonly onLinkGitHub: (() => void) | undefined;
  readonly onRetryStatus: (() => void) | undefined;
  readonly retryLabel: string;
}): ChatNotice {
  const retry = onRetryStatus
    ? { label: i18n.t("common:actions.retry"), onClick: onRetryStatus }
    : undefined;
  const withAction = (text: string, action: ChatNotice["action"]): ChatNotice =>
    action === undefined ? { text } : { text, action };

  switch (serviceState) {
    case "not-configured":
      return { text: i18n.t("ask:notice.notSetUp") };
    case "loading":
      return { text: i18n.t("ask:notice.connecting") };
    case "error":
      return withAction(
        serviceError ?? i18n.t("ask:notice.unreachable"),
        onRetryStatus ? { label: retryLabel, onClick: onRetryStatus } : undefined,
      );
    case "ready":
      break;
  }
  if (!featureEnabled) {
    return { text: i18n.t("ask:notice.turnedOff") };
  }
  if (authState === "not-configured") {
    return { text: i18n.t("ask:notice.signInNotSetUp") };
  }
  if (authState !== "linked") {
    const expired = authState === "expired";
    if (authMode === "local") {
      return withAction(
        i18n.t(expired ? "ask:notice.localSignInExpired" : "ask:notice.localSignIn"),
        retry,
      );
    }
    return withAction(
      i18n.t(expired ? "ask:notice.expired" : "ask:notice.signIn"),
      onLinkGitHub
        ? {
            label: i18n.t(expired ? "ask:notice.signInAgainAction" : "ask:notice.signInAction"),
            onClick: onLinkGitHub,
          }
        : undefined,
    );
  }
  if (!modelAvailable) {
    return withAction(i18n.t("ask:notice.unavailable"), retry);
  }
  return { text: i18n.t("ask:notice.ready") };
}

export function AskPengePage({
  transport,
  authMode = "oauth",
  authState = "not-configured",
  modelAvailable = false,
  featureEnabled = transport !== undefined,
  serviceState = transport === undefined ? "not-configured" : "ready",
  serviceError = null,
  onLinkGitHub,
  onUnlinkGitHub,
  onRetryStatus,
  retryLabel,
  onAuthExpired,
  onModelUnavailable,
  onListConversations,
  onLoadConversation,
  onDeleteConversation,
}: AskPengePageProps): React.JSX.Element {
  const { t } = useTranslation(["ask", "common"]);
  const [turns, dispatch] = useReducer(turnsReducer, []);
  const [announcement, setAnnouncement] = useState<{ id: number; text: string } | null>(null);
  const [draft, setDraft] = useState<string>("");
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [conversations, setConversations] = useState<readonly AskConversationSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const sessionRef = useRef<AskTransportSession | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const unsubscribeConvRef = useRef<(() => void) | null>(null);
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
      unsubscribeConvRef.current?.();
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
            title: i18n.t("ask:errorTitles.cancelUnconfirmed"),
            message: i18n.t("ask:localErrors.cancelUnconfirmed"),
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
    if (unsubscribeConvRef.current !== null) {
      unsubscribeConvRef.current();
      unsubscribeConvRef.current = null;
    }

    attemptRef.current += 1;
    const normalizedQuestion = question.trim();
    const nextSession = transport.start({
      question: normalizedQuestion,
      language: currentLanguage(),
      ...(activeConversationId !== null ? { conversationId: activeConversationId } : {}),
    });
    if (nextSession.onConversationId !== undefined) {
      unsubscribeConvRef.current = nextSession.onConversationId((conversationId) => {
        setActiveConversationId(conversationId);
      });
    }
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
            title: i18n.t("ask:errorTitles.unsupportedStream"),
            message: i18n.t("ask:localErrors.unsupportedStream"),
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
    setActiveConversationId(null);
    discardBufferedAnswer();
    setAnnouncement(null);
    dispatch({ type: "reset" });
    composerRef.current?.focus();
  };

  const openHistory = (): void => {
    setHistoryOpen(true);
    if (onListConversations === undefined) {
      return;
    }
    setHistoryLoading(true);
    setHistoryError(null);
    void onListConversations().then(
      (list) => {
        setConversations(list);
        setHistoryLoading(false);
      },
      () => {
        setHistoryError(t("history.loadFailed"));
        setHistoryLoading(false);
      },
    );
  };

  const selectConversation = (conversationId: string): void => {
    if (onLoadConversation === undefined) {
      return;
    }
    if (sessionRef.current !== null) {
      void stopSession();
    }
    setHistoryLoading(true);
    setHistoryError(null);
    void onLoadConversation(conversationId).then(
      (detail) => {
        const hydrated = turnsFromConversationMessages(detail.messages);
        turnIdRef.current = hydrated.length;
        activeTurnIdRef.current = null;
        setActiveConversationId(detail.id);
        discardBufferedAnswer();
        setAnnouncement(null);
        dispatch({ type: "hydrate", turns: hydrated });
        setHistoryLoading(false);
        setHistoryOpen(false);
      },
      () => {
        setHistoryError(t("history.loadFailed"));
        setHistoryLoading(false);
      },
    );
  };

  const deleteSavedConversation = (conversationId: string): void => {
    if (onDeleteConversation === undefined) {
      return;
    }
    setHistoryError(null);
    void onDeleteConversation(conversationId).then(
      () => {
        setConversations((prev) => prev.filter((item) => item.id !== conversationId));
        if (activeConversationId === conversationId) {
          setActiveConversationId(null);
          dispatch({ type: "reset" });
        }
      },
      () => {
        setHistoryError(t("history.deleteFailed"));
      },
    );
  };

  const notice = chatNotice({
    authMode,
    authState,
    featureEnabled,
    modelAvailable,
    serviceState,
    serviceError,
    onLinkGitHub,
    onRetryStatus,
    retryLabel: retryLabel ?? t("common:actions.retry"),
  });
  const textAction = {
    minHeight: "2.25rem",
    px: 1.25,
    color: "text.secondary",
    fontWeight: 500,
    "&:hover": { color: "text.primary" },
  } as const;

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
        sx={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 0.5 }}
      >
        {turns.length > 0 ? (
          <Typography component="h1" sx={visuallyHidden}>
            {t("page.title")}
          </Typography>
        ) : null}
        {onListConversations && canAsk ? (
          <Button variant="text" color="inherit" size="small" onClick={openHistory} sx={textAction}>
            {t("page.history")}
          </Button>
        ) : null}
        {turns.length > 0 ? (
          <Button
            variant="text"
            color="inherit"
            size="small"
            startIcon={<LineIcon name="add" />}
            onClick={startNewChat}
            sx={textAction}
          >
            {t("page.newChat")}
          </Button>
        ) : null}
        {onUnlinkGitHub ? (
          <Button
            variant="text"
            color="inherit"
            size="small"
            onClick={onUnlinkGitHub}
            sx={textAction}
          >
            {t("page.signOut")}
          </Button>
        ) : null}
      </Box>

      <Box sx={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
        {turns.length === 0 ? (
          <Box
            sx={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              gap: 3,
              py: { xs: 2, md: 4 },
            }}
          >
            <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
              <Typography component="h1" variant="h4">
                {t("suggestions.heading")}
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ maxWidth: "42rem" }}>
                {t("suggestions.lead")}
              </Typography>
            </Box>
            <Box
              role="group"
              aria-label={t("suggestions.groupLabel")}
              sx={{
                display: "grid",
                gridTemplateColumns: { xs: "1fr", sm: "repeat(2, minmax(0, 1fr))" },
                gap: 1.5,
              }}
            >
              {SUGGESTION_KEYS.map((key) => {
                const title = t(`suggestions.items.${key}.title`);
                const prompt = t(`suggestions.items.${key}.prompt`);
                return (
                  <Button
                    key={key}
                    variant="outlined"
                    color="inherit"
                    disabled={!canAsk || isStreaming}
                    onClick={() => askSuggestion(prompt)}
                    sx={{
                      justifyContent: "flex-start",
                      alignItems: "flex-start",
                      textAlign: "left",
                      flexDirection: "column",
                      gap: 0.5,
                      p: 2,
                      borderColor: "divider",
                      borderRadius: 1,
                      textTransform: "none",
                      fontWeight: 400,
                      color: "text.primary",
                      "&:hover": {
                        borderColor: "text.secondary",
                        bgcolor: "action.hover",
                      },
                    }}
                  >
                    <Typography component="span" variant="subtitle2" sx={{ fontWeight: 600 }}>
                      {title}
                    </Typography>
                    <Typography component="span" variant="body2" color="text.secondary">
                      {prompt}
                    </Typography>
                  </Button>
                );
              })}
            </Box>
          </Box>
        ) : (
          <Stack
            component="ol"
            aria-label={t("page.transcript")}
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
        aria-label={t("page.answerUpdates")}
        aria-live="polite"
        aria-relevant="additions"
        sx={visuallyHidden}
      >
        {announcement !== null && <span key={announcement.id}>{announcement.text}</span>}
      </Box>

      {/* Persistent, so assistive tech is already listening when the outcome arrives. */}
      <Box role="status" aria-label={t("page.answerStatus")} aria-atomic="true" sx={visuallyHidden}>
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
            <>
              {/* Persistent so screen readers hear every availability change;
                  the action stays outside so it is not read as part of it. */}
              <Box component="span" role="status" aria-live="polite" aria-atomic="true">
                {notice.text}
              </Box>
              {notice.action ? (
                <>
                  {" "}
                  <Link
                    component="button"
                    type="button"
                    onClick={notice.action.onClick}
                    sx={{ font: "inherit", verticalAlign: "baseline" }}
                  >
                    {notice.action.label}
                  </Link>
                </>
              ) : null}
            </>
          }
        />
      </Box>

      <Drawer
        anchor="right"
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        slotProps={{ paper: { sx: { width: { xs: "100%", sm: 360 }, p: 2, gap: 1.5 } } }}
      >
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <Typography variant="h6" component="h2">
            {t("history.title")}
          </Typography>
          <IconButton
            size="small"
            aria-label={t("history.close")}
            onClick={() => setHistoryOpen(false)}
          >
            <LineIcon name="close" />
          </IconButton>
        </Box>
        <Divider />
        {historyLoading ? (
          <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>
            {t("history.loading")}
          </Typography>
        ) : historyError !== null ? (
          <Typography variant="body2" color="error" sx={{ py: 2 }}>
            {historyError}
          </Typography>
        ) : conversations.length === 0 ? (
          <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>
            {t("history.empty")}
          </Typography>
        ) : (
          <List disablePadding aria-label={t("history.title")}>
            {conversations.map((item) => (
              <ListItem
                key={item.id}
                disablePadding
                secondaryAction={
                  onDeleteConversation ? (
                    <IconButton
                      edge="end"
                      size="small"
                      aria-label={t("history.deleteAction", { title: item.title })}
                      onClick={() => deleteSavedConversation(item.id)}
                    >
                      <LineIcon name="close" fontSize="inherit" />
                    </IconButton>
                  ) : null
                }
              >
                <ListItemButton
                  selected={item.id === activeConversationId}
                  onClick={() => selectConversation(item.id)}
                  sx={{ pr: 5 }}
                >
                  <ListItemText
                    primary={item.title}
                    secondary={`${displayIsoDate(item.updatedAt.slice(0, 10))} · ${t("history.messages", { count: item.messageCount })}`}
                    slotProps={{
                      primary: { noWrap: true, variant: "body2", sx: { fontWeight: 500 } },
                      secondary: { variant: "caption" },
                    }}
                  />
                </ListItemButton>
              </ListItem>
            ))}
          </List>
        )}
      </Drawer>
    </Box>
  );
}
