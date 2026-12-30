import { z } from "zod";

import { i18n } from "../i18n";
import {
  ASK_STREAM_PROTOCOL_VERSION,
  askConversationDetailSchema,
  askConversationSummarySchema,
  askRequestSchema,
  askStreamEventSchema,
} from "./contract";
import type {
  AskConversationDetail,
  AskConversationSummary,
  AskRequest,
  AskStreamErrorEvent,
  AskStreamEvent,
  AskTransport,
  AskTransportSession,
} from "./contract";

const AUTH_REQUEST_TIMEOUT_MS = 15_000;
const HTTP_ERROR_BODY_TIMEOUT_MS = 3_000;
const CHAT_START_TIMEOUT_MS = 30_000;
// Allow the default two-minute backend request budget plus its final delivery window.
const CHAT_STREAM_IDLE_TIMEOUT_MS = 135_000;
const STOP_CONFIRMATION_TIMEOUT_MS = 15_000;
const TERMINAL_CLOSE_TIMEOUT_MS = 15_000;

const githubAuthStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("linked"), login: z.string().min(1) }).strict(),
  z.object({ state: z.literal("not-linked"), login: z.null() }).strict(),
  z
    .object({
      state: z.literal("expired"),
      login: z.string().min(1).nullable(),
    })
    .strict(),
]);

const oauthAskAuthStatusSchema = z
  .object({
    authMode: z.literal("oauth").optional(),
    github: githubAuthStatusSchema,
    model: z
      .object({
        id: z.literal("hydrafusion"),
        available: z.boolean(),
      })
      .strict(),
    featureEnabled: z.boolean(),
  })
  .strict();

const localAskAuthStatusSchema = z
  .object({
    authMode: z.literal("local"),
    github: githubAuthStatusSchema,
    model: z
      .object({
        id: z.string().min(1),
        available: z.boolean(),
      })
      .strict(),
    featureEnabled: z.boolean(),
  })
  .strict();

export const askAuthStatusSchema = z.union([oauthAskAuthStatusSchema, localAskAuthStatusSchema]);

const unlinkResponseSchema = z.object({ status: z.literal("unlinked") }).strict();
const stopResponseSchema = z.object({ status: z.literal("cancelling") }).strict();
const conversationsListResponseSchema = z
  .object({ conversations: z.array(askConversationSummarySchema) })
  .strict();
const conversationDetailResponseSchema = z
  .object({ conversation: askConversationDetailSchema })
  .strict();
const deleteConversationResponseSchema = z.object({ status: z.literal("deleted") }).strict();

export type AskAuthStatus = z.infer<typeof askAuthStatusSchema>;
export type FetchLike = typeof fetch;

export class AskChatClientError extends Error {
  readonly code: string;
  readonly status: number | null;

  constructor(code: string, message: string, status: number | null = null) {
    super(message);
    this.name = "AskChatClientError";
    this.code = code;
    this.status = status;
  }
}

export type AskChatClient = {
  readonly getStatus: () => Promise<AskAuthStatus>;
  readonly githubStartUrl: string;
  readonly unlinkGitHub: () => Promise<void>;
  readonly listConversations: () => Promise<readonly AskConversationSummary[]>;
  readonly getConversation: (conversationId: string) => Promise<AskConversationDetail>;
  readonly deleteConversation: (conversationId: string) => Promise<void>;
  readonly transport: AskTransport;
};

export function createAskChatClient(
  configuredBaseUrl: string,
  fetchFn: FetchLike = fetch,
  currentLocation = window.location.href,
): AskChatClient {
  const baseUrl = resolveSameOriginBaseUrl(configuredBaseUrl, currentLocation);

  return {
    getStatus: () =>
      withAuthRequestDeadline(async (signal) => {
        const response = await fetchFn(endpoint(baseUrl, "v1/auth/status"), {
          credentials: "same-origin",
          headers: { Accept: "application/json" },
          signal,
        });
        if (!response.ok) {
          throw httpError("auth_status_failed", i18n.t("ask:errors.authStatusFailed"), response);
        }
        return askAuthStatusSchema.parse(await response.json());
      }),
    githubStartUrl: endpoint(baseUrl, "oauth/github/start").toString(),
    unlinkGitHub: () =>
      withAuthRequestDeadline(async (signal) => {
        const response = await fetchFn(endpoint(baseUrl, "v1/auth/github"), {
          method: "DELETE",
          credentials: "same-origin",
          headers: { Accept: "application/json" },
          signal,
        });
        if (!response.ok) {
          throw httpError("github_unlink_failed", i18n.t("ask:errors.unlinkFailed"), response);
        }
        unlinkResponseSchema.parse(await response.json());
      }),
    listConversations: () =>
      withAuthRequestDeadline(async (signal) => {
        const response = await fetchFn(endpoint(baseUrl, "v1/conversations"), {
          credentials: "same-origin",
          headers: { Accept: "application/json" },
          signal,
        });
        if (!response.ok) {
          throw httpError("conversations_list_failed", i18n.t("ask:history.loadFailed"), response);
        }
        return conversationsListResponseSchema.parse(await response.json()).conversations;
      }),
    getConversation: (conversationId: string) =>
      withAuthRequestDeadline(async (signal) => {
        const response = await fetchFn(
          endpoint(baseUrl, `v1/conversations/${encodeURIComponent(conversationId)}`),
          {
            credentials: "same-origin",
            headers: { Accept: "application/json" },
            signal,
          },
        );
        if (!response.ok) {
          throw httpError("conversation_load_failed", i18n.t("ask:history.loadFailed"), response);
        }
        return conversationDetailResponseSchema.parse(await response.json()).conversation;
      }),
    deleteConversation: (conversationId: string) =>
      withAuthRequestDeadline(async (signal) => {
        const response = await fetchFn(
          endpoint(baseUrl, `v1/conversations/${encodeURIComponent(conversationId)}`),
          {
            method: "DELETE",
            credentials: "same-origin",
            headers: { Accept: "application/json" },
            signal,
          },
        );
        if (!response.ok) {
          throw httpError(
            "conversation_delete_failed",
            i18n.t("ask:history.deleteFailed"),
            response,
          );
        }
        deleteConversationResponseSchema.parse(await response.json());
      }),
    transport: createFetchAskTransport(baseUrl, fetchFn),
  };
}

async function withAuthRequestDeadline<T>(
  request: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), AUTH_REQUEST_TIMEOUT_MS);
  try {
    return await request(controller.signal);
  } finally {
    clearTimeout(timeout);
  }
}

export function resolveSameOriginBaseUrl(configuredBaseUrl: string, currentLocation: string): URL {
  const value = configuredBaseUrl.trim();
  if (!value) {
    throw new AskChatClientError("chat_base_url_empty", i18n.t("ask:errors.baseUrlEmpty"));
  }

  const locationUrl = new URL(currentLocation);
  const resolved = new URL(value, locationUrl);
  if (resolved.origin !== locationUrl.origin) {
    throw new AskChatClientError(
      "chat_base_url_cross_origin",
      i18n.t("ask:errors.baseUrlCrossOrigin"),
    );
  }

  resolved.pathname = `${resolved.pathname.replace(/\/+$/, "")}/`;
  resolved.search = "";
  resolved.hash = "";
  return resolved;
}

export class SseDataParser {
  private lineBuffer = "";
  private dataLines: string[] = [];

  push(chunk: string): string[] {
    this.lineBuffer += chunk;
    const payloads: string[] = [];

    while (this.lineBuffer.length > 0) {
      const lineBreak = findLineBreak(this.lineBuffer);
      if (lineBreak === null) {
        break;
      }
      const line = this.lineBuffer.slice(0, lineBreak.index);
      this.lineBuffer = this.lineBuffer.slice(lineBreak.index + lineBreak.length);
      this.processLine(line, payloads);
    }

    return payloads;
  }

  finish(): string[] {
    const payloads: string[] = [];
    if (this.lineBuffer.endsWith("\r")) {
      this.processLine(this.lineBuffer.slice(0, -1), payloads);
      this.lineBuffer = "";
    }
    if (
      (this.lineBuffer.length > 0 && !this.lineBuffer.startsWith(":")) ||
      this.dataLines.length > 0
    ) {
      throw new AskChatClientError("stream_incomplete", i18n.t("ask:errors.streamIncomplete"));
    }
    this.lineBuffer = "";
    return payloads;
  }

  private processLine(line: string, payloads: string[]): void {
    if (line === "") {
      this.dispatch(payloads);
      return;
    }
    if (line.startsWith(":")) {
      return;
    }

    const separator = line.indexOf(":");
    const field = separator === -1 ? line : line.slice(0, separator);
    if (field !== "data") {
      return;
    }
    let value = separator === -1 ? "" : line.slice(separator + 1);
    if (value.startsWith(" ")) {
      value = value.slice(1);
    }
    this.dataLines.push(value);
  }

  private dispatch(payloads: string[]): void {
    if (this.dataLines.length === 0) {
      return;
    }
    payloads.push(this.dataLines.join("\n"));
    this.dataLines = [];
  }
}

function createFetchAskTransport(baseUrl: URL, fetchFn: FetchLike): AskTransport {
  return {
    start(candidate: AskRequest): AskTransportSession {
      const request = askRequestSchema.parse(candidate);
      const controller = new AbortController();
      const listeners = new Set<(event: unknown) => void>();
      const conversationListeners = new Set<(conversationId: string) => void>();
      let resolvedConversationId: string | null = null;
      let started = false;
      let closed = false;
      let userStopped = false;
      let sessionId: string | null = null;
      let nextSequence = 0;
      let terminal = false;
      let pendingTerminal: AskStreamEvent | null = null;
      let terminalCloseTimer: ReturnType<typeof setTimeout> | null = null;
      let connectionTimer: ReturnType<typeof setTimeout> | null = null;

      const clearTerminalCloseTimer = (): void => {
        if (terminalCloseTimer !== null) {
          clearTimeout(terminalCloseTimer);
          terminalCloseTimer = null;
        }
      };

      const clearConnectionTimer = (): void => {
        if (connectionTimer !== null) {
          clearTimeout(connectionTimer);
          connectionTimer = null;
        }
      };

      const emit = (event: unknown): void => {
        if (userStopped) {
          return;
        }
        for (const listener of listeners) {
          listener(event);
        }
      };

      const emitClientError = (
        code: AskStreamErrorEvent["code"],
        message: string,
        retryable: boolean,
      ): void => {
        if (terminal || closed) {
          return;
        }
        terminal = true;
        emit({
          version: ASK_STREAM_PROTOCOL_VERSION,
          sessionId: sessionId ?? createClientSessionId(),
          id: `client-error-${nextSequence}`,
          sequence: nextSequence,
          type: "error",
          code,
          message,
          retryable,
        } satisfies AskStreamErrorEvent);
      };

      const close = (): void => {
        if (closed) {
          return;
        }
        closed = true;
        clearTerminalCloseTimer();
        clearConnectionTimer();
        controller.abort();
      };

      const armConnectionTimer = (timeoutMs: number, message: string): void => {
        clearConnectionTimer();
        connectionTimer = setTimeout(() => {
          emitClientError("session_interrupted", message, true);
          close();
        }, timeoutMs);
      };

      const waitForStreamData = (): void => {
        armConnectionTimer(CHAT_STREAM_IDLE_TIMEOUT_MS, i18n.t("ask:errors.idleTimeout"));
      };

      const processPayload = (payload: string): boolean => {
        if (userStopped) {
          return true;
        }
        if (pendingTerminal !== null) {
          emit({ postTerminalEvent: true });
          close();
          return false;
        }
        let candidateEvent: unknown;
        try {
          candidateEvent = JSON.parse(payload);
        } catch {
          emit({ malformedSseData: payload });
          close();
          return false;
        }

        const parsed = askStreamEventSchema.safeParse(candidateEvent);
        if (!parsed.success) {
          emit(candidateEvent);
          close();
          return false;
        }
        if (sessionId !== null && parsed.data.sessionId !== sessionId) {
          emit({
            sessionIdMismatch: {
              expected: sessionId,
              received: parsed.data.sessionId,
            },
          });
          close();
          return false;
        }

        sessionId = parsed.data.sessionId;
        if (parsed.data.type === "completion" || parsed.data.type === "error") {
          clearConnectionTimer();
          pendingTerminal = parsed.data;
          terminalCloseTimer = setTimeout(() => {
            emitClientError("session_interrupted", i18n.t("ask:errors.terminalClose"), true);
            close();
          }, TERMINAL_CLOSE_TIMEOUT_MS);
        } else {
          nextSequence = parsed.data.sequence + 1;
          emit(parsed.data);
        }
        return true;
      };

      const start = async (): Promise<void> => {
        if (closed) {
          return;
        }
        armConnectionTimer(CHAT_START_TIMEOUT_MS, i18n.t("ask:errors.startTimeout"));
        try {
          const response = await fetchFn(endpoint(baseUrl, "v1/chat"), {
            method: "POST",
            credentials: "same-origin",
            headers: {
              Accept: "text/event-stream",
              "Content-Type": "application/json",
            },
            body: JSON.stringify(request),
            signal: controller.signal,
          });
          clearConnectionTimer();
          if (closed) {
            return;
          }
          if (!response.ok) {
            const mapped = await mapChatHttpError(response, controller.signal);
            emitClientError(mapped.code, mapped.message, mapped.retryable);
            return;
          }
          const responseSessionId = response.headers.get("X-Penge-Chat-Session-Id")?.trim();
          if (responseSessionId) {
            sessionId = responseSessionId;
          }
          const responseConversationId = response.headers
            .get("X-Penge-Chat-Conversation-Id")
            ?.trim();
          if (responseConversationId) {
            resolvedConversationId = responseConversationId;
            for (const listener of conversationListeners) {
              listener(responseConversationId);
            }
          }
          if (response.body === null) {
            emitClientError("session_interrupted", i18n.t("ask:errors.bodyUnavailable"), true);
            return;
          }

          const reader = response.body.getReader();
          const decoder = new TextDecoder("utf-8", { fatal: true });
          const parser = new SseDataParser();
          waitForStreamData();
          while (!closed) {
            const result = await reader.read();
            if (closed) {
              return;
            }
            if (!result.done && result.value.byteLength > 0 && !userStopped && !pendingTerminal) {
              waitForStreamData();
            }
            const payloads = result.done
              ? [...parser.push(decoder.decode()), ...parser.finish()]
              : parser.push(decoder.decode(result.value, { stream: true }));
            for (const payload of payloads) {
              if (!processPayload(payload)) {
                return;
              }
            }
            if (result.done) {
              clearTerminalCloseTimer();
              if (!closed && !userStopped && pendingTerminal !== null) {
                terminal = true;
                emit(pendingTerminal);
              }
              break;
            }
          }

          if (!terminal && !closed && !userStopped) {
            emitClientError("session_interrupted", i18n.t("ask:errors.endedEarly"), true);
          }
        } catch {
          if (!userStopped && !closed) {
            emitClientError("session_interrupted", i18n.t("ask:errors.interrupted"), true);
          }
        } finally {
          clearTerminalCloseTimer();
          clearConnectionTimer();
        }
      };

      return {
        stop: async () => {
          userStopped = true;
          clearTerminalCloseTimer();
          clearConnectionTimer();
          if (sessionId === null || pendingTerminal !== null) {
            close();
            return;
          }

          const stopController = new AbortController();
          const timeout = setTimeout(() => stopController.abort(), STOP_CONFIRMATION_TIMEOUT_MS);
          try {
            const response = await fetchFn(endpoint(baseUrl, "v1/chat/stop"), {
              method: "POST",
              credentials: "same-origin",
              headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ sessionId }),
              signal: stopController.signal,
            });
            if (!response.ok) {
              throw httpError("chat_stop_failed", i18n.t("ask:errors.stopFailed"), response);
            }
            stopResponseSchema.parse(await response.json());
          } finally {
            clearTimeout(timeout);
            close();
          }
        },
        close,
        subscribe: (callback) => {
          listeners.add(callback);
          if (!started) {
            started = true;
            void start();
          }
          return () => {
            listeners.delete(callback);
          };
        },
        onConversationId: (callback) => {
          conversationListeners.add(callback);
          if (resolvedConversationId !== null) {
            callback(resolvedConversationId);
          }
          return () => {
            conversationListeners.delete(callback);
          };
        },
      };
    },
  };
}

function endpoint(baseUrl: URL, path: string): URL {
  return new URL(path.replace(/^\/+/, ""), baseUrl);
}

function httpError(code: string, message: string, response: Response): AskChatClientError {
  return new AskChatClientError(code, message, response.status);
}

const publicChatErrorSchema = z
  .object({
    code: z.enum([
      "auth_expired",
      "hydrafusion_unavailable",
      "rate_limit",
      "session_interrupted",
      "data_missing",
      "missing_fx",
      "tool_timeout",
    ]),
    message: z.string().max(1_000),
  })
  .strict();

async function mapChatHttpError(
  response: Response,
  signal: AbortSignal,
): Promise<{
  code: AskStreamErrorEvent["code"];
  message: string;
  retryable: boolean;
}> {
  const publicCode = await readPublicErrorCode(response, signal);
  if (publicCode === "hydrafusion_unavailable") {
    return {
      code: publicCode,
      message: i18n.t("ask:errors.modelUnavailable"),
      retryable: false,
    };
  }
  if (publicCode === "auth_expired") {
    return {
      code: "auth_expired",
      message: i18n.t("ask:errors.authExpired"),
      retryable: false,
    };
  }
  if (publicCode === "rate_limit") {
    return {
      code: publicCode,
      message: i18n.t("ask:errors.rateLimit"),
      retryable: true,
    };
  }
  if (publicCode === "tool_timeout") {
    return {
      code: publicCode,
      message: i18n.t("ask:errors.toolTimeout"),
      retryable: true,
    };
  }
  if (
    publicCode === "data_missing" ||
    publicCode === "missing_fx" ||
    publicCode === "session_interrupted"
  ) {
    return {
      code: publicCode,
      message: i18n.t("ask:errors.couldNotStart"),
      retryable: true,
    };
  }
  if (response.status === 401 || response.status === 403) {
    return {
      code: "auth_expired",
      message: i18n.t("ask:errors.authUnverified"),
      retryable: false,
    };
  }
  if (response.status === 429) {
    return {
      code: "rate_limit",
      message: i18n.t("ask:errors.rateLimit"),
      retryable: true,
    };
  }
  if (response.status === 504) {
    return {
      code: "tool_timeout",
      message: i18n.t("ask:errors.toolTimeout"),
      retryable: true,
    };
  }
  return {
    code: "session_interrupted",
    message: i18n.t("ask:errors.couldNotStart"),
    retryable: true,
  };
}

async function readPublicErrorCode(
  response: Response,
  signal: AbortSignal,
): Promise<AskStreamErrorEvent["code"] | null> {
  if (response.body === null || signal.aborted) {
    return null;
  }
  const reader = response.body.getReader();
  let cancelled = false;
  const cancelRead = (): void => {
    cancelled = true;
    // Cancel pending reads without waiting for the underlying source to finish cleanup.
    void reader.cancel().catch(() => undefined);
  };
  const timeout = setTimeout(cancelRead, HTTP_ERROR_BODY_TIMEOUT_MS);
  signal.addEventListener("abort", cancelRead, { once: true });
  try {
    const decoder = new TextDecoder();
    let body = "";
    let byteLength = 0;
    while (true) {
      const result = await reader.read();
      if (cancelled) {
        return null;
      }
      if (result.done) {
        body += decoder.decode();
        break;
      }
      byteLength += result.value.byteLength;
      if (byteLength > 4_096) {
        cancelRead();
        return null;
      }
      body += decoder.decode(result.value, { stream: true });
    }
    if (body.length === 0) {
      return null;
    }
    const parsed = publicChatErrorSchema.safeParse(JSON.parse(body));
    return parsed.success ? parsed.data.code : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancelRead);
    reader.releaseLock();
  }
}

function createClientSessionId(): string {
  return `client-${globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)}`;
}

function findLineBreak(value: string): { index: number; length: number } | null {
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === "\n") {
      return { index, length: 1 };
    }
    if (character === "\r") {
      if (index === value.length - 1) {
        return null;
      }
      return { index, length: value[index + 1] === "\n" ? 2 : 1 };
    }
  }
  return null;
}
