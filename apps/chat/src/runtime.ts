import { randomUUID } from "node:crypto";

import type { GitHubTokenProvider, SessionEvent } from "@github/copilot-sdk";
import { z } from "zod/v3";

import { MCP_SOURCE_ALLOWLIST, type ChatConfig } from "./config.js";
import type { AnswerLanguage } from "./language.js";
import {
  AuthenticationError,
  AuthorizationError,
  FeatureDisabledError,
  HydraFusionUnavailableError,
  ServiceShuttingDownError,
  SessionLimitError,
} from "./errors.js";
import {
  assertExactToolAllowlist,
  assertMcpToolAllowed,
  McpSourceNameSchema,
  type McpToolName,
} from "./mcp.js";
import type { ActiveCopilotRun, CopilotRuntime } from "./sdk.js";
import { assertPromptIsSafe, ToolPolicyError } from "./security.js";
import { createEventFactory, type StreamEvent, type StreamEventInput } from "./stream.js";
import type {
  ChatStore,
  ConversationDetail,
  ConversationMessage,
  ConversationSummary,
  StoredEvidenceEntry,
  StoredToolEntry,
} from "./store.js";
import {
  isAllowedCopilotWebTool,
  isAllowedLocalBuiltInTool,
  type CopilotWebToolName,
} from "./webGuard.js";

export type StreamSink = (event: StreamEvent) => void;

export interface ChatStartOptions {
  language?: AnswerLanguage | undefined;
  conversationId?: string | undefined;
}

const MAX_HISTORY_MESSAGES = 20;
const MAX_HISTORY_CHARS = 24_000;

export function deriveConversationTitle(question: string): string {
  const singleLine = question.replace(/\s+/g, " ").trim();
  if (singleLine.length <= 80) return singleLine || "New conversation";
  return `${singleLine.slice(0, 77).trimEnd()}…`;
}

export function buildContextualPrompt(
  priorMessages: readonly ConversationMessage[],
  currentQuestion: string,
): string {
  if (priorMessages.length === 0) {
    return currentQuestion;
  }
  const recent = priorMessages.slice(-MAX_HISTORY_MESSAGES);
  const selected: string[] = [];
  let usedChars = 0;
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const msg = recent[i]!;
    const label = msg.role === "user" ? "User" : "Assistant";
    const block = `${label}: ${msg.content}`;
    if (usedChars + block.length > MAX_HISTORY_CHARS && selected.length > 0) {
      break;
    }
    selected.unshift(block);
    usedChars += block.length;
  }
  return [
    "<conversation_history>",
    "The following prior messages are from this user's ongoing Ask Penge conversation. Use them for conversational continuity, but re-verify live numbers with Penge MCP tools whenever freshness or exact figures matter.",
    ...selected,
    "</conversation_history>",
    "",
    "<current_question>",
    currentQuestion,
    "</current_question>",
  ].join("\n");
}

interface TokenProviderFactory {
  providerFor(actorId: string): GitHubTokenProvider | undefined;
}

interface ToolEvidence {
  tool: McpToolName;
  coverage: "full" | "partial" | "missing";
  freshness: "fresh" | "stale" | "missing";
}

type ActiveToolCall =
  | { kind: "mcp"; tool: McpToolName; allSourcesRequested: boolean }
  | { kind: "web"; tool: CopilotWebToolName }
  | { kind: "local_builtin"; tool: string };

interface ActiveSession {
  actorId: string;
  sessionId: string;
  conversationId: string;
  language: AnswerLanguage | undefined;
  startedAt: number;
  touchedAt: number;
  run?: ActiveCopilotRun;
  emit: (event: StreamEventInput) => StreamEvent;
  sink: StreamSink;
  timeout: NodeJS.Timeout;
  terminal: boolean;
  releaseCapacity: () => void;
  launchSettled: boolean;
  teardownSettled: boolean;
  toolsByCallId: Map<string, ActiveToolCall>;
  serverWebSearchIndexes: Set<number>;
  eventQueue: Promise<void>;
  evidence: ToolEvidence[];
  answerChunks: string[];
  recordedTools: StoredToolEntry[];
  recordedEvidence: StoredEvidenceEntry[];
  recordedAssumptions: string[];
}

type TerminalStatus = "completed" | "cancelled" | "timeout" | "error";

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

const JsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number(),
    z.string(),
    z.array(JsonValueSchema),
    z.record(z.string(), JsonValueSchema),
  ]),
);

const StructuredContentSchema = z.record(z.string(), JsonValueSchema);
const SOURCE_SET = new Set<string>(MCP_SOURCE_ALLOWLIST);
const SourceCoverageArgumentsSchema = z
  .object({
    source_ids: z
      .array(McpSourceNameSchema)
      .max(MCP_SOURCE_ALLOWLIST.length)
      .refine((sources) => new Set(sources).size === sources.length)
      .optional(),
  })
  .strict();
const SourceCoverageSchema = z.object({
  tool_allowlist: z.array(z.string()).min(1),
  sources: z
    .array(
      z.object({
        id: McpSourceNameSchema,
        coverage: z.object({
          completeness: z.enum(["complete", "partial", "missing"]),
          freshness: z.enum(["fresh", "stale", "unknown"]),
        }),
      }),
    )
    .max(MCP_SOURCE_ALLOWLIST.length)
    .refine((sources) => new Set(sources.map((source) => source.id)).size === sources.length),
  complete: z.boolean(),
  currency: z.enum(["EUR", "DKK"]).optional(),
  _meta: z.object({}).passthrough().optional(),
});

function containsAllSources(sources: readonly string[]): boolean {
  return MCP_SOURCE_ALLOWLIST.every((source) => sources.includes(source));
}

function requestedAllSources(args: unknown): boolean {
  const parsed = SourceCoverageArgumentsSchema.safeParse(args);
  return (
    parsed.success &&
    (parsed.data.source_ids === undefined || containsAllSources(parsed.data.source_ids))
  );
}

function publicErrorMessage(): string {
  return "The chat session was interrupted. Reconnect to try again.";
}

function classifySessionError(
  data: {
    errorType?: string;
    errorCode?: string;
    statusCode?: number;
  },
  config: ChatConfig,
): Extract<StreamEventInput, { type: "error" }> {
  const errorType = data.errorType?.toLowerCase() ?? "";
  const errorCode = data.errorCode?.toLowerCase() ?? "";
  if (
    errorType === "quota" ||
    data.statusCode === 402 ||
    errorCode === "quota_exceeded" ||
    errorCode === "session_quota_exceeded" ||
    errorCode === "billing_not_configured"
  ) {
    return {
      type: "error",
      code: "rate_limit",
      message:
        "The monthly AI usage quota has been reached. Try again after the quota resets or increase your plan limit.",
      retryable: false,
    };
  }
  if (errorType === "rate_limit" || data.statusCode === 429) {
    return {
      type: "error",
      code: "rate_limit",
      message: "Too many AI requests right now. Wait a moment and try again.",
      retryable: true,
    };
  }
  if (
    errorType === "authentication" ||
    errorType === "authorization" ||
    data.statusCode === 401 ||
    data.statusCode === 403
  ) {
    return {
      type: "error",
      code: "auth_expired",
      message:
        config.runtimeMode === "local"
          ? "Local GitHub Copilot authentication is required. Sign in with `gh auth login` or set COPILOT_GITHUB_TOKEN."
          : "GitHub authorization expired. Reconnect GitHub to continue.",
      retryable: false,
    };
  }
  return {
    type: "error",
    code: "session_interrupted",
    message: publicErrorMessage(),
    retryable: true,
  };
}

// The SDK invokes the token provider over its runtime RPC boundary and rejects session
// creation with a wrapped error, so record credential rejection at the provider itself.
function trackCredentialRejection(provider: GitHubTokenProvider | undefined): {
  tokenProvider: GitHubTokenProvider | undefined;
  rejection: () => AuthenticationError | undefined;
} {
  if (provider === undefined) {
    return {
      tokenProvider: undefined,
      rejection: () => undefined,
    };
  }
  let rejection: AuthenticationError | undefined;
  return {
    tokenProvider: async (args) => {
      try {
        return await provider(args);
      } catch (error) {
        if (error instanceof AuthenticationError) {
          rejection = error;
        }
        throw error;
      }
    },
    rejection: () => rejection,
  };
}

function launchErrorEvent(
  error: unknown,
  config: ChatConfig,
): Extract<StreamEventInput, { type: "error" }> {
  const isLocal = config.runtimeMode === "local";
  if (error instanceof AuthenticationError) {
    return {
      type: "error",
      code: "auth_expired",
      message: isLocal
        ? "Local GitHub Copilot authentication is required. Sign in with `gh auth login` or set COPILOT_GITHUB_TOKEN."
        : "GitHub authorization expired. Reconnect GitHub to continue.",
      retryable: false,
    };
  }
  if (error instanceof HydraFusionUnavailableError) {
    return {
      type: "error",
      code: "hydrafusion_unavailable",
      message: isLocal
        ? `Copilot model ${config.model} is unavailable for the local GitHub identity.`
        : "Copilot Fusion is unavailable for the linked GitHub identity.",
      retryable: false,
    };
  }
  return {
    type: "error",
    code: "session_interrupted",
    message: publicErrorMessage(),
    retryable: true,
  };
}

function collectEvidenceSignals(
  value: JsonValue,
  signals: {
    sources: Set<string>;
    currencies: Set<"EUR" | "DKK">;
    completeness: Set<string>;
    freshness: Set<string>;
    nodes: number;
  },
  depth = 0,
  context: { sourceEntry: boolean } = { sourceEntry: false },
): void {
  if (depth > 8 || signals.nodes >= 10_000) {
    return;
  }
  signals.nodes += 1;
  if (Array.isArray(value)) {
    for (const child of value) {
      collectEvidenceSignals(child, signals, depth + 1, context);
    }
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (
        typeof child === "string" &&
        (key === "source" || key === "source_id" || (context.sourceEntry && key === "id")) &&
        SOURCE_SET.has(child)
      ) {
        signals.sources.add(child);
      } else if (key === "currency" && (child === "EUR" || child === "DKK")) {
        signals.currencies.add(child);
      } else if (
        key === "completeness" &&
        typeof child === "string" &&
        ["complete", "full", "partial", "missing"].includes(child)
      ) {
        signals.completeness.add(child);
      } else if (
        key === "freshness" &&
        typeof child === "string" &&
        ["fresh", "stale", "unknown", "missing"].includes(child)
      ) {
        signals.freshness.add(child);
      } else if (key === "complete" && typeof child === "boolean") {
        signals.completeness.add(child ? "complete" : "partial");
      }
      if (key === "sources" && Array.isArray(child)) {
        for (const source of child) {
          collectEvidenceSignals(source, signals, depth + 1, { sourceEntry: true });
        }
      } else {
        collectEvidenceSignals(child, signals, depth + 1, context);
      }
    }
  }
}

const ISO_CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;
const GENERATED_AT_FRESH_WINDOW_MS = 24 * 60 * 60 * 1000;
const AS_OF_FRESH_WINDOW_MS = 35 * 24 * 60 * 60 * 1000;
const FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * Tools whose backing allowlisted catalog source is statically invariant even
 * when individual aggregate rows omit a per-row `source` column.
 */
const DETERMINISTIC_TOOL_SOURCES: Partial<Record<McpToolName, readonly string[]>> = {
  get_household_taxonomy_summary: ["household_classification"],
  get_household_rule_summary: ["household_classification"],
  get_household_merchant_summary: ["household_classification"],
  get_merchant_reference_status: ["nsi_merchant_reference"],
  search_merchant_reference: ["nsi_merchant_reference"],
  query_household_report: ["ecb_fx", "household_classification"],
  query_household_merchants: ["ecb_fx", "household_classification"],
};

function freshnessFromIsoTimestamp(value: unknown, nowMs: number): "fresh" | "stale" | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return null;
  if (parsed > nowMs + FUTURE_CLOCK_SKEW_MS) return "stale";
  return nowMs - parsed <= GENERATED_AT_FRESH_WINDOW_MS ? "fresh" : "stale";
}

function freshnessFromIsoDate(value: unknown, nowMs: number): "fresh" | "stale" | null {
  if (typeof value !== "string" || !ISO_CALENDAR_DATE.test(value)) return null;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed)) return null;
  if (parsed > nowMs + 86_400_000) return "stale";
  return nowMs - parsed <= AS_OF_FRESH_WINDOW_MS ? "fresh" : "stale";
}

function inferDeclaredCompleteness(data: Record<string, JsonValue>): "full" | "partial" | null {
  if (data.truncated === true) {
    return "partial";
  }
  if (typeof data.total === "number" && typeof data.offset === "number") {
    for (const key of ["entries", "items", "rules", "merchants"] as const) {
      const collection = data[key];
      if (Array.isArray(collection)) {
        return data.offset === 0 && collection.length >= data.total ? "full" : "partial";
      }
    }
  }
  if (data.ledger_semantics === "single_source_ledger") {
    return "full";
  }
  if (typeof data.missing_fx_count === "number" && typeof data.truncated === "boolean") {
    return data.missing_fx_count === 0 && !data.truncated ? "full" : "partial";
  }
  if (data.source === "pfa" && "fx_eur_to_dkk" in data) {
    const hasRecords = (
      ["summaries", "balance_observations", "contributions", "payout_projections"] as const
    ).some((key) => Array.isArray(data[key]) && data[key].length > 0);
    return data.fx_eur_to_dkk !== null && hasRecords ? "full" : "partial";
  }
  if (Array.isArray(data.scopes)) {
    const scopes = data.scopes;
    if (scopes.length === 0) return "partial";
    const anyIncomplete = scopes.some((entry) => {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        return true;
      }
      if (entry.daily_truncated === true) return true;
      if (typeof entry.missing_factor_days === "number" && entry.missing_factor_days > 0) {
        return true;
      }
      if ("twr_pct" in entry && entry.twr_pct === null) return true;
      return false;
    });
    return anyIncomplete ? "partial" : "full";
  }
  return null;
}

export function projectEvidence(
  tool: McpToolName,
  structuredContent: unknown,
  allSourcesRequested = false,
  nowMs = Date.now(),
): Extract<StreamEventInput, { type: "evidence" }> {
  const parsed = StructuredContentSchema.safeParse(structuredContent);
  if (!parsed.success) {
    throw new ToolPolicyError(`tool ${tool} returned malformed structuredContent`);
  }

  if (tool === "get_source_coverage") {
    const coverage = SourceCoverageSchema.safeParse(structuredContent);
    if (!coverage.success) {
      throw new ToolPolicyError("get_source_coverage structuredContent is malformed");
    }
    assertExactToolAllowlist(coverage.data.tool_allowlist);
    const sourceNames = coverage.data.sources.map((source) => source.id);
    const freshnessSet = new Set(coverage.data.sources.map((source) => source.coverage.freshness));
    const fullSourceScope = allSourcesRequested && containsAllSources(sourceNames);
    const effectiveCoverage =
      fullSourceScope &&
      coverage.data.complete &&
      coverage.data.sources.every((source) => source.coverage.completeness === "complete")
        ? "full"
        : "partial";
    const effectiveFreshness =
      freshnessSet.has("stale") || freshnessSet.has("unknown")
        ? "stale"
        : freshnessSet.has("fresh")
          ? "fresh"
          : "missing";
    const currency = coverage.data.currency ?? "mixed";
    return {
      type: "evidence",
      title: "Validated get_source_coverage evidence",
      source:
        sourceNames.length > 0 ? sourceNames.sort().join(", ") : "Penge MCP: get_source_coverage",
      coverage: effectiveCoverage,
      freshness: effectiveFreshness,
      currency,
      summary:
        `Validated structured output (${sourceNames.length} allowlisted sources) from the authoritative MCP registration. ` +
        `${fullSourceScope ? "" : "Full source scope was not verified. "}Raw rows were not exposed.`,
    };
  }

  const signals = {
    sources: new Set<string>(),
    currencies: new Set<"EUR" | "DKK">(),
    completeness: new Set<string>(),
    freshness: new Set<string>(),
    nodes: 0,
  };
  collectEvidenceSignals(parsed.data, signals);
  if (parsed.data.truncated === true) {
    signals.completeness.add("partial");
  }
  if (signals.completeness.size === 0) {
    const inferredCompleteness = inferDeclaredCompleteness(parsed.data);
    if (inferredCompleteness !== null) {
      signals.completeness.add(inferredCompleteness);
    }
  }
  if (signals.freshness.size === 0) {
    const inferredFreshness =
      freshnessFromIsoTimestamp(parsed.data.generated_at, nowMs) ??
      freshnessFromIsoDate(parsed.data.as_of, nowMs) ??
      freshnessFromIsoDate(parsed.data.fx_as_of, nowMs);
    if (inferredFreshness !== null) {
      signals.freshness.add(inferredFreshness);
    }
  }
  if (signals.sources.size === 0) {
    const deterministicSources = DETERMINISTIC_TOOL_SOURCES[tool];
    if (deterministicSources !== undefined) {
      for (const source of deterministicSources) {
        if (SOURCE_SET.has(source)) {
          signals.sources.add(source);
        }
      }
    }
  }
  const coverage = signals.completeness.has("missing")
    ? "missing"
    : signals.completeness.has("partial")
      ? "partial"
      : signals.completeness.has("complete") || signals.completeness.has("full")
        ? "full"
        : "partial";
  const freshness = signals.freshness.has("stale")
    ? "stale"
    : signals.freshness.has("unknown") || signals.freshness.has("missing")
      ? "missing"
      : signals.freshness.has("fresh")
        ? "fresh"
        : "missing";
  const currency =
    signals.currencies.size === 1 ? ([...signals.currencies][0] ?? "mixed") : "mixed";
  const sources = [...signals.sources].sort();
  return {
    type: "evidence",
    title: `Validated ${tool} evidence`,
    source: sources.length > 0 ? sources.join(", ") : `Penge MCP: ${tool}`,
    coverage,
    freshness,
    currency,
    summary:
      `Validated structured output (${Object.keys(parsed.data).length} top-level fields, ` +
      `${sources.length} allowlisted ${sources.length === 1 ? "source" : "sources"}). Raw rows were not exposed.`,
  };
}

export function summarizeEvidence(evidence: readonly ToolEvidence[]): {
  coverage: "full" | "partial";
  freshness: "fresh" | "stale";
} {
  const verifiedAllSources = evidence.some(
    (item) => item.tool === "get_source_coverage" && item.coverage === "full",
  );
  return {
    coverage:
      verifiedAllSources && evidence.every((item) => item.coverage === "full") ? "full" : "partial",
    freshness:
      evidence.length > 0 && evidence.every((item) => item.freshness === "fresh")
        ? "fresh"
        : "stale",
  };
}

export class ChatRuntime {
  private readonly sessions = new Map<string, ActiveSession>();
  private readonly sessionConversations = new Map<
    string,
    { actorId: string; conversationId: string }
  >();
  private readonly availableActors = new Set<string>();
  private readonly readinessTasks = new Map<string, Promise<boolean>>();
  private readonly actorGenerations = new Map<string, number>();
  private reservedCapacity = 0;
  private readonly actorCapacity = new Map<string, number>();
  private readonly backgroundTasks = new Set<Promise<void>>();
  private readonly backgroundErrors: unknown[] = [];
  private closing = false;
  private closePromise: Promise<void> | undefined;

  constructor(
    private readonly config: ChatConfig,
    private readonly copilot: CopilotRuntime,
    private readonly tokenService: TokenProviderFactory,
    private readonly store: ChatStore,
  ) {}

  get activeSessionCount(): number {
    return this.sessions.size;
  }

  hasSessionContent(_sessionId: string): false {
    return false;
  }

  isModelAvailable(actorId: string): boolean {
    return this.availableActors.has(actorId);
  }

  async ensureModelAvailable(actorId: string): Promise<boolean> {
    this.assertAccepting();
    if (!this.config.productionEnabled) {
      return false;
    }
    const current = this.readinessTasks.get(actorId);
    if (current !== undefined) {
      return current;
    }
    const releaseCapacity = this.reserveCapacity(actorId);
    const generation = this.actorGenerations.get(actorId) ?? 0;
    const readiness = this.probeModelAvailability(actorId, generation).finally(() => {
      releaseCapacity();
      if (this.readinessTasks.get(actorId) === readiness) {
        this.readinessTasks.delete(actorId);
      }
    });
    this.readinessTasks.set(actorId, readiness);
    return readiness;
  }

  async invalidateActor(actorId: string): Promise<void> {
    this.actorGenerations.set(actorId, (this.actorGenerations.get(actorId) ?? 0) + 1);
    this.availableActors.delete(actorId);
    await Promise.all(
      [...this.sessions.values()]
        .filter((session) => session.actorId === actorId)
        .map((session) =>
          this.finish(
            session,
            "cancelled",
            {
              type: "completion",
              summary: "The linked GitHub identity changed.",
              coverage: "partial",
              freshness: "stale",
              finishReason: "cancelled",
              assumptions: [],
            },
            true,
          ),
        ),
    );
  }

  getSessionConversationId(actorId: string, sessionId: string): string | undefined {
    const entry = this.sessionConversations.get(sessionId);
    if (entry === undefined || entry.actorId !== actorId) {
      return undefined;
    }
    return entry.conversationId;
  }

  async listConversations(actorId: string, limit?: number): Promise<ConversationSummary[]> {
    return this.store.listConversations(actorId, limit);
  }

  async getConversation(
    actorId: string,
    conversationId: string,
  ): Promise<ConversationDetail | null> {
    return this.store.getConversation(actorId, conversationId);
  }

  async renameConversation(
    actorId: string,
    conversationId: string,
    title: string,
  ): Promise<ConversationSummary | null> {
    return this.store.renameConversation(actorId, conversationId, title);
  }

  async deleteConversation(actorId: string, conversationId: string): Promise<boolean> {
    return this.store.deleteConversation(actorId, conversationId);
  }

  async start(
    actorId: string,
    question: string,
    sink: StreamSink,
    options: ChatStartOptions = {},
  ): Promise<string> {
    this.assertAccepting();
    if (!this.config.productionEnabled) {
      throw new FeatureDisabledError("Ask Penge is not enabled");
    }
    assertPromptIsSafe(question);

    let conversationId = options.conversationId;
    let priorMessages: ConversationMessage[] = [];
    if (conversationId !== undefined) {
      const existing = await this.store.getConversation(actorId, conversationId);
      if (existing === null) {
        throw new AuthorizationError(
          "chat conversation does not belong to the authenticated actor",
        );
      }
      priorMessages = existing.messages;
    } else {
      const created = await this.store.createConversation(
        actorId,
        deriveConversationTitle(question),
      );
      conversationId = created.id;
    }

    const releaseCapacity = this.reserveCapacity(actorId);
    const promptWithContext = buildContextualPrompt(priorMessages, question);
    await this.store.appendConversationMessage({
      conversationId,
      actorId,
      role: "user",
      content: question,
      status: "complete",
    });

    const sessionId = randomUUID();
    this.sessionConversations.set(sessionId, { actorId, conversationId });
    const startedAt = Date.now();
    const timeout = setTimeout(() => {
      const session = this.sessions.get(sessionId);
      if (session !== undefined) {
        this.track(
          this.finish(
            session,
            "timeout",
            {
              type: "error",
              code: "tool_timeout",
              message: publicErrorMessage(),
              retryable: true,
            },
            true,
          ),
        );
      }
    }, this.config.requestTimeoutMs);
    timeout.unref();
    const session: ActiveSession = {
      actorId,
      sessionId,
      conversationId,
      language: options.language,
      startedAt,
      touchedAt: startedAt,
      emit: createEventFactory(sessionId, randomUUID),
      sink,
      timeout,
      terminal: false,
      releaseCapacity,
      launchSettled: false,
      teardownSettled: false,
      toolsByCallId: new Map(),
      serverWebSearchIndexes: new Set(),
      eventQueue: Promise.resolve(),
      evidence: [],
      answerChunks: [],
      recordedTools: [],
      recordedEvidence: [],
      recordedAssumptions: [],
    };
    this.sessions.set(sessionId, session);
    this.track(
      this.launch(session, promptWithContext).finally(() => {
        session.launchSettled = true;
        this.releaseWhenSettled(session);
      }),
    );
    return sessionId;
  }

  async cancel(actorId: string, sessionId: string, reason = "user requested stop"): Promise<void> {
    const session = this.ownedSession(actorId, sessionId);
    await this.finish(
      session,
      "cancelled",
      {
        type: "completion",
        summary: reason,
        coverage: "partial",
        freshness: "stale",
        finishReason: "cancelled",
        assumptions: [],
      },
      true,
    );
  }

  async disconnect(actorId: string, sessionId: string): Promise<void> {
    // Transport close can race a terminal event, idle cleanup, or shutdown that already
    // finished the session; disconnect is therefore idempotent for released sessions.
    if (!this.sessions.has(sessionId)) {
      return;
    }
    const session = this.ownedSession(actorId, sessionId);
    await this.finish(session, "cancelled", undefined, true);
  }

  async cleanupIdle(now = Date.now()): Promise<number> {
    const idle = [...this.sessions.values()].filter(
      (session) => now - session.touchedAt >= this.config.idleTimeoutMs,
    );
    await Promise.all(
      idle.map((session) =>
        this.finish(
          session,
          "timeout",
          {
            type: "error",
            code: "tool_timeout",
            message: publicErrorMessage(),
            retryable: true,
          },
          true,
        ),
      ),
    );
    return idle.length;
  }

  close(): Promise<void> {
    this.closing = true;
    this.closePromise ??= this.closeResources();
    return this.closePromise;
  }

  private async closeResources(): Promise<void> {
    const failures: unknown[] = [];
    const readinessResults = await Promise.allSettled([...this.readinessTasks.values()]);
    for (const result of readinessResults) {
      if (result.status === "rejected") {
        failures.push(result.reason);
      }
    }
    const sessionResults = await Promise.allSettled(
      [...this.sessions.values()].map((session) =>
        this.finish(session, "cancelled", undefined, true),
      ),
    );
    for (const result of sessionResults) {
      if (result.status === "rejected") {
        failures.push(result.reason);
      }
    }
    while (this.backgroundTasks.size > 0) {
      await Promise.allSettled([...this.backgroundTasks]);
    }
    this.availableActors.clear();
    failures.push(...this.backgroundErrors.splice(0));
    if (failures.length > 0) {
      throw new AggregateError(failures, "chat background lifecycle failures");
    }
  }

  private assertAccepting(): void {
    if (this.closing) {
      throw new ServiceShuttingDownError("chat runtime is shutting down");
    }
  }

  private track(task: Promise<void>): void {
    const tracked = task
      .catch((error: unknown) => {
        this.backgroundErrors.push(error);
      })
      .finally(() => {
        this.backgroundTasks.delete(tracked);
      });
    this.backgroundTasks.add(tracked);
  }

  // Capacity covers the whole Copilot/MCP lifetime: a stop during setup must not free the
  // slot until the pending launch has settled, and teardown must finish abort/close first.
  private releaseWhenSettled(session: ActiveSession): void {
    if (session.launchSettled && session.teardownSettled) {
      session.releaseCapacity();
    }
  }

  private reserveCapacity(actorId: string): () => void {
    if (this.reservedCapacity >= this.config.maxConcurrentSessions) {
      throw new SessionLimitError("chat concurrency limit reached");
    }
    const actorReserved = this.actorCapacity.get(actorId) ?? 0;
    if (actorReserved >= this.config.maxConcurrentSessionsPerActor) {
      throw new SessionLimitError("per-actor chat concurrency limit reached");
    }
    this.reservedCapacity += 1;
    this.actorCapacity.set(actorId, actorReserved + 1);
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.reservedCapacity -= 1;
      const remaining = (this.actorCapacity.get(actorId) ?? 1) - 1;
      if (remaining === 0) {
        this.actorCapacity.delete(actorId);
      } else {
        this.actorCapacity.set(actorId, remaining);
      }
    };
  }

  private async probeModelAvailability(actorId: string, generation: number): Promise<boolean> {
    let run: ActiveCopilotRun | undefined;
    const credentials = trackCredentialRejection(this.tokenService.providerFor(actorId));
    try {
      run = await this.copilot.createRun({
        actorId,
        sessionId: randomUUID(),
        tokenProvider: credentials.tokenProvider,
        sink: { onEvent: () => undefined },
      });
      await run.close();
      if (this.closing || (this.actorGenerations.get(actorId) ?? 0) !== generation) {
        return false;
      }
      this.availableActors.add(actorId);
      return true;
    } catch (error) {
      this.availableActors.delete(actorId);
      if (error instanceof HydraFusionUnavailableError) {
        return false;
      }
      if (run !== undefined) {
        await run.close().catch(() => undefined);
      }
      throw credentials.rejection() ?? error;
    }
  }

  private async launch(session: ActiveSession, question: string): Promise<void> {
    const credentials = trackCredentialRejection(this.tokenService.providerFor(session.actorId));
    try {
      await this.store.appendAudit({
        actorId: session.actorId,
        sessionId: session.sessionId,
        tool: null,
        status: "started",
        durationMs: null,
        argumentKeys: [],
      });
      if (session.terminal) {
        return;
      }
      const run = await this.copilot.createRun({
        actorId: session.actorId,
        sessionId: session.sessionId,
        tokenProvider: credentials.tokenProvider,
        ...(session.language !== undefined ? { language: session.language } : {}),
        sink: {
          onEvent: (event) => this.enqueueSdkEvent(session.sessionId, event),
        },
      });
      if (session.terminal) {
        await run.abort().catch(() => undefined);
        await run.close();
        return;
      }
      session.run = run;
      this.availableActors.add(session.actorId);
      await run.send(question);
    } catch (error) {
      if (error instanceof HydraFusionUnavailableError) {
        this.availableActors.delete(session.actorId);
      }
      await this.finish(
        session,
        "error",
        launchErrorEvent(credentials.rejection() ?? error, this.config),
        false,
      );
    }
  }

  private enqueueSdkEvent(sessionId: string, event: SessionEvent): void {
    const session = this.sessions.get(sessionId);
    if (session === undefined || session.terminal) {
      return;
    }
    session.eventQueue = session.eventQueue
      .then(() => this.handleSdkEvent(session, event))
      .catch(async (error: unknown) => {
        try {
          await this.finish(
            session,
            "error",
            {
              type: "error",
              code: "session_interrupted",
              message: publicErrorMessage(),
              retryable: false,
            },
            true,
          );
        } finally {
          if (!(error instanceof ToolPolicyError)) {
            this.backgroundErrors.push(error);
          }
        }
      });
    this.track(session.eventQueue);
  }

  private ownedSession(actorId: string, sessionId: string): ActiveSession {
    const session = this.sessions.get(sessionId);
    if (session === undefined || session.actorId !== actorId) {
      throw new AuthorizationError("chat session does not belong to the authenticated actor");
    }
    return session;
  }

  private async handleSdkEvent(session: ActiveSession, event: SessionEvent): Promise<void> {
    if (session.terminal) {
      return;
    }
    session.touchedAt = Date.now();
    switch (event.type) {
      case "assistant.message_delta":
        if (event.agentId === undefined && event.data.deltaContent.length > 0) {
          session.answerChunks.push(event.data.deltaContent);
          session.sink(
            session.emit({
              type: "text",
              stream: "answer",
              delta: event.data.deltaContent,
              source: "assistant",
            }),
          );
        }
        break;
      case "assistant.server_tool_progress": {
        if (
          this.config.runtimeMode === "local" &&
          this.config.enableWebSearch &&
          event.data.kind === "web_search"
        ) {
          const isFirst = !session.serverWebSearchIndexes.has(event.data.outputIndex);
          session.serverWebSearchIndexes.add(event.data.outputIndex);
          const status =
            event.data.status === "completed" ? "complete" : isFirst ? "started" : "running";
          session.sink(
            session.emit({
              type: "tool",
              name: "web_search",
              status,
              detail:
                status === "complete"
                  ? "Public web search completed."
                  : "Searching public web references.",
              ...(status === "started" ? { startedAt: event.timestamp } : {}),
            }),
          );
          if (status === "complete") {
            const webEv: StoredEvidenceEntry = {
              title: "Public web search",
              source: "Public web",
              coverage: "partial",
              freshness: "fresh",
              currency: "mixed",
              summary:
                "External public web context retrieved via Copilot web search; household figures remain grounded in Penge MCP.",
            };
            session.recordedTools.push({
              name: "web_search",
              status: "complete",
              detail: "Public web search completed.",
            });
            session.recordedEvidence.push(webEv);
            session.sink(
              session.emit({
                type: "evidence",
                ...webEv,
              }),
            );
            await this.store.appendAudit({
              actorId: session.actorId,
              sessionId: session.sessionId,
              tool: "web_search",
              status: "completed",
              durationMs: null,
              argumentKeys: [],
            });
          } else if (isFirst) {
            await this.store.appendAudit({
              actorId: session.actorId,
              sessionId: session.sessionId,
              tool: "web_search",
              status: "started",
              durationMs: null,
              argumentKeys: [],
            });
          }
        }
        break;
      }
      case "tool.execution_start": {
        const tool = event.data.mcpToolName;
        const mcpServer = event.data.mcpConfigServerName ?? event.data.mcpServerName;
        if (
          mcpServer === undefined &&
          tool === undefined &&
          this.config.runtimeMode === "local" &&
          isAllowedLocalBuiltInTool(event.data.toolName, this.config.enableWebSearch)
        ) {
          if (isAllowedCopilotWebTool(event.data.toolName)) {
            const webTool = event.data.toolName;
            session.toolsByCallId.set(event.data.toolCallId, { kind: "web", tool: webTool });
            session.sink(
              session.emit({
                type: "tool",
                name: webTool,
                status: "started",
                detail: "Looking up public web reference information.",
                startedAt: event.timestamp,
              }),
            );
            await this.store.appendAudit({
              actorId: session.actorId,
              sessionId: session.sessionId,
              tool: webTool,
              status: "started",
              durationMs: null,
              argumentKeys: [],
            });
          } else {
            const builtInTool = event.data.toolName;
            session.toolsByCallId.set(event.data.toolCallId, {
              kind: "local_builtin",
              tool: builtInTool,
            });
            session.sink(
              session.emit({
                type: "tool",
                name: builtInTool,
                status: "started",
                detail:
                  builtInTool === "skill"
                    ? "Loading Penge domain analysis skill."
                    : "Delegating isolated public-web research task.",
                startedAt: event.timestamp,
              }),
            );
          }
          break;
        }
        if (mcpServer !== "penge" || tool === undefined) {
          await this.denyTool(session, event.data.arguments);
          return;
        }
        try {
          assertMcpToolAllowed(tool);
        } catch {
          await this.denyTool(session, event.data.arguments);
          return;
        }
        session.toolsByCallId.set(event.data.toolCallId, {
          kind: "mcp",
          tool,
          allSourcesRequested:
            tool === "get_source_coverage" && requestedAllSources(event.data.arguments),
        });
        session.sink(
          session.emit({
            type: "tool",
            name: tool,
            status: "started",
            detail: "Running an allowlisted read-only Penge evidence tool.",
            startedAt: event.timestamp,
          }),
        );
        await this.store.appendAudit({
          actorId: session.actorId,
          sessionId: session.sessionId,
          tool,
          status: "started",
          durationMs: null,
          argumentKeys: [],
        });
        break;
      }
      case "tool.execution_complete": {
        const call = session.toolsByCallId.get(event.data.toolCallId);
        if (call !== undefined) {
          session.toolsByCallId.delete(event.data.toolCallId);
          if (call.kind === "local_builtin") {
            const detail = event.data.success
              ? call.tool === "skill"
                ? "Domain analysis skill loaded."
                : "Isolated public-web research completed."
              : "Domain helper step failed.";
            session.recordedTools.push({
              name: call.tool,
              status: event.data.success ? "complete" : "failed",
              detail,
            });
            session.sink(
              session.emit({
                type: "tool",
                name: call.tool,
                status: event.data.success ? "complete" : "failed",
                detail,
              }),
            );
            break;
          }
          if (call.kind === "web") {
            const detail = event.data.success
              ? "Public web lookup completed."
              : "Public web lookup failed.";
            session.recordedTools.push({
              name: call.tool,
              status: event.data.success ? "complete" : "failed",
              detail,
            });
            session.sink(
              session.emit({
                type: "tool",
                name: call.tool,
                status: event.data.success ? "complete" : "failed",
                detail,
              }),
            );
            if (event.data.success) {
              const webEv: StoredEvidenceEntry = {
                title: call.tool === "web_search" ? "Public web search" : "Public web lookup",
                source: "Public web",
                coverage: "partial",
                freshness: "fresh",
                currency: "mixed",
                summary:
                  "External public web context retrieved via Copilot web lookup; household figures remain grounded in Penge MCP.",
              };
              session.recordedEvidence.push(webEv);
              session.sink(
                session.emit({
                  type: "evidence",
                  ...webEv,
                }),
              );
            }
            await this.store.appendAudit({
              actorId: session.actorId,
              sessionId: session.sessionId,
              tool: call.tool,
              status: event.data.success ? "completed" : "error",
              durationMs: null,
              argumentKeys: [],
            });
            break;
          }
          const { tool } = call;
          const mcpDetail = event.data.success
            ? "Read-only evidence lookup completed."
            : "Read-only evidence lookup failed.";
          session.recordedTools.push({
            name: tool,
            status: event.data.success ? "complete" : "failed",
            detail: mcpDetail,
          });
          session.sink(
            session.emit({
              type: "tool",
              name: tool,
              status: event.data.success ? "complete" : "failed",
              detail: mcpDetail,
            }),
          );
          if (event.data.success) {
            const evidence = projectEvidence(
              tool,
              event.data.result?.structuredContent,
              call.allSourcesRequested,
            );
            session.evidence.push({
              tool,
              coverage: evidence.coverage,
              freshness: evidence.freshness,
            });
            session.recordedEvidence.push({
              title: evidence.title,
              source: evidence.source,
              coverage: evidence.coverage,
              freshness: evidence.freshness,
              currency: evidence.currency,
              summary: evidence.summary,
            });
            session.sink(session.emit(evidence));
          } else {
            session.evidence.push({ tool, coverage: "missing", freshness: "missing" });
          }
          await this.store.appendAudit({
            actorId: session.actorId,
            sessionId: session.sessionId,
            tool,
            status: event.data.success ? "completed" : "error",
            durationMs: null,
            argumentKeys: [],
          });
        }
        break;
      }
      case "session.idle":
        const evidenceSummary = summarizeEvidence(session.evidence);
        await this.finish(
          session,
          event.data.aborted ? "cancelled" : "completed",
          {
            type: "completion",
            summary: event.data.aborted
              ? "Answer stopped before completion."
              : evidenceSummary.coverage === "partial"
                ? "Answer completed with partial evidence coverage."
                : "Answer completed from bounded Penge evidence.",
            ...evidenceSummary,
            finishReason: event.data.aborted ? "cancelled" : "completed",
            assumptions: [],
          },
          false,
        );
        break;
      case "session.error":
        await this.finish(session, "error", classifySessionError(event.data, this.config), false);
        break;
      default:
        break;
    }
  }

  private async denyTool(session: ActiveSession, _args: unknown): Promise<void> {
    const deniedTool = "denied_untrusted_tool";
    await this.store.appendAudit({
      actorId: session.actorId,
      sessionId: session.sessionId,
      tool: deniedTool,
      status: "denied",
      durationMs: null,
      argumentKeys: [],
    });
    await this.finish(
      session,
      "error",
      {
        type: "error",
        code: "session_interrupted",
        message: "The model requested a tool outside the read-only Penge allowlist.",
        retryable: false,
      },
      true,
    );
  }

  private async finish(
    session: ActiveSession,
    status: TerminalStatus,
    terminalEvent: StreamEventInput | undefined,
    abort: boolean,
  ): Promise<void> {
    if (session.terminal) {
      return;
    }
    session.terminal = true;
    clearTimeout(session.timeout);
    this.sessions.delete(session.sessionId);
    try {
      await this.teardown(session, status, terminalEvent, abort);
    } finally {
      session.teardownSettled = true;
      this.releaseWhenSettled(session);
    }
  }

  private async teardown(
    session: ActiveSession,
    status: TerminalStatus,
    terminalEvent: StreamEventInput | undefined,
    abort: boolean,
  ): Promise<void> {
    const failures: unknown[] = [];
    if (abort && session.run !== undefined) {
      try {
        await session.run.abort();
      } catch (error) {
        failures.push(error);
      }
    }
    if (terminalEvent !== undefined) {
      try {
        session.sink(session.emit(terminalEvent));
      } catch (error) {
        failures.push(error);
      }
    }
    if (session.run !== undefined) {
      try {
        await session.run.close();
      } catch (error) {
        failures.push(error);
      }
    }
    if (terminalEvent !== undefined && terminalEvent.type === "completion") {
      session.recordedAssumptions.push(...terminalEvent.assumptions);
    }
    const answerText = session.answerChunks.join("").trim();
    if (answerText.length > 0 || session.recordedTools.length > 0 || status === "completed") {
      const persistedStatus =
        status === "completed"
          ? "complete"
          : status === "cancelled"
            ? "cancelled"
            : status === "timeout"
              ? "interrupted"
              : "error";
      try {
        await this.store.appendConversationMessage({
          conversationId: session.conversationId,
          actorId: session.actorId,
          role: "assistant",
          content: answerText,
          status: persistedStatus,
          tools: session.recordedTools,
          evidence: session.recordedEvidence,
          assumptions: session.recordedAssumptions,
        });
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      await this.store.appendAudit({
        actorId: session.actorId,
        sessionId: session.sessionId,
        tool: null,
        status,
        durationMs: Date.now() - session.startedAt,
        argumentKeys: [],
      });
    } catch (error) {
      failures.push(error);
    }
    this.sessionConversations.delete(session.sessionId);
    if (failures.length > 0) {
      throw new AggregateError(failures, `chat session ${status} cleanup failed`);
    }
  }
}
