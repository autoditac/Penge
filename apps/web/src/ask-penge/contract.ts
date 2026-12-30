/** Typed stream contract for the Ask Penge web surface.
 *
 * The backend owns the live transport, but the frontend validates every event
 * with zod before rendering. This keeps the UI resilient if the backend contract
 * evolves while preserving an explicit, testable adapter boundary.
 */

import { z } from "zod";

import { supportedLanguages } from "../i18n";

export const ASK_STREAM_PROTOCOL_VERSION = "1.0" as const;

const eventEnvelopeSchema = z.object({
  version: z.literal(ASK_STREAM_PROTOCOL_VERSION),
  sessionId: z.string().min(1),
  id: z.string().min(1),
  sequence: z.number().int().nonnegative(),
});

export const textEventSchema = eventEnvelopeSchema
  .extend({
    type: z.literal("text"),
    stream: z.literal("answer"),
    delta: z.string(),
    source: z.literal("assistant"),
  })
  .strict();

export const toolEventSchema = eventEnvelopeSchema
  .extend({
    type: z.literal("tool"),
    name: z.string().min(1),
    status: z.enum(["started", "running", "complete", "failed"]),
    detail: z.string(),
    startedAt: z.string().datetime().optional(),
  })
  .strict();

export const evidenceEventSchema = eventEnvelopeSchema
  .extend({
    type: z.literal("evidence"),
    title: z.string().min(1),
    source: z.string().min(1),
    coverage: z.enum(["full", "partial", "missing"]),
    freshness: z.enum(["fresh", "stale", "missing"]),
    currency: z.enum(["EUR", "DKK", "mixed"]),
    summary: z.string(),
  })
  .strict();

export const completionEventSchema = eventEnvelopeSchema
  .extend({
    type: z.literal("completion"),
    summary: z.string(),
    coverage: z.enum(["full", "partial"]),
    freshness: z.enum(["fresh", "stale"]),
    finishReason: z.enum(["completed", "cancelled"]),
    assumptions: z.array(z.string().min(1)).max(8),
  })
  .strict();

export const errorEventSchema = eventEnvelopeSchema
  .extend({
    type: z.literal("error"),
    code: z.enum([
      "auth_expired",
      "hydrafusion_unavailable",
      "rate_limit",
      "session_interrupted",
      "data_missing",
      "missing_fx",
      "tool_timeout",
    ]),
    message: z.string(),
    retryable: z.boolean(),
  })
  .strict();

export const askStreamEventSchema = z.discriminatedUnion("type", [
  textEventSchema,
  toolEventSchema,
  evidenceEventSchema,
  completionEventSchema,
  errorEventSchema,
]);

export type AskStreamEvent = z.infer<typeof askStreamEventSchema>;
export type AskStreamTextEvent = z.infer<typeof textEventSchema>;
export type AskStreamToolEvent = z.infer<typeof toolEventSchema>;
export type AskStreamEvidenceEvent = z.infer<typeof evidenceEventSchema>;
export type AskStreamCompletionEvent = z.infer<typeof completionEventSchema>;
export type AskStreamErrorEvent = z.infer<typeof errorEventSchema>;

export const askRequestSchema = z
  .object({
    question: z.string().trim().min(1).max(8_000),
    /** The UI language at submit time; the chat server answers in it. */
    language: z.enum(supportedLanguages),
    conversationId: z.string().uuid().optional(),
  })
  .strict();

export type AskRequest = z.infer<typeof askRequestSchema>;

export const askConversationSummarySchema = z
  .object({
    id: z.string().min(1),
    actorId: z.string().min(1),
    title: z.string().min(1),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    messageCount: z.number().int().nonnegative(),
  })
  .strict();

export const askStoredToolSchema = z
  .object({
    name: z.string().min(1),
    status: z.enum(["started", "running", "complete", "failed"]),
    detail: z.string(),
    startedAt: z.string().datetime().optional(),
  })
  .strict();

export const askStoredEvidenceSchema = z
  .object({
    title: z.string().min(1),
    source: z.string().min(1),
    coverage: z.enum(["full", "partial", "missing"]),
    freshness: z.enum(["fresh", "stale", "missing"]),
    currency: z.enum(["EUR", "DKK", "mixed"]),
    summary: z.string(),
  })
  .strict();

export const askConversationMessageSchema = z
  .object({
    id: z.string().min(1),
    conversationId: z.string().min(1),
    actorId: z.string().min(1),
    sequence: z.number().int().nonnegative(),
    role: z.enum(["user", "assistant"]),
    content: z.string(),
    status: z.enum(["complete", "cancelled", "error", "interrupted"]),
    tools: z.array(askStoredToolSchema),
    evidence: z.array(askStoredEvidenceSchema),
    assumptions: z.array(z.string()),
    createdAt: z.string().datetime(),
  })
  .strict();

export const askConversationDetailSchema = z
  .object({
    id: z.string().min(1),
    actorId: z.string().min(1),
    title: z.string().min(1),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
    messages: z.array(askConversationMessageSchema),
  })
  .strict();

export type AskConversationSummary = z.infer<typeof askConversationSummarySchema>;
export type AskConversationMessage = z.infer<typeof askConversationMessageSchema>;
export type AskConversationDetail = z.infer<typeof askConversationDetailSchema>;

export type AskTransportSession = {
  readonly stop: () => Promise<void>;
  readonly close: () => void;
  readonly subscribe: (callback: (event: unknown) => void) => () => void;
  readonly onConversationId?: (callback: (conversationId: string) => void) => () => void;
};

export type AskTransport = {
  readonly start: (request: AskRequest) => AskTransportSession;
};

export function parseAskStreamEvent(event: unknown): AskStreamEvent {
  return askStreamEventSchema.parse(event);
}

export class AskStreamProtocolError extends Error {
  readonly code = "ask_stream_protocol_error";

  constructor(message: string) {
    super(message);
    this.name = "AskStreamProtocolError";
  }
}

export function createAskStreamValidator(): (event: unknown) => AskStreamEvent {
  let sessionId: string | null = null;
  let expectedSequence = 0;
  let terminal = false;

  return (candidate: unknown): AskStreamEvent => {
    if (terminal) {
      throw new AskStreamProtocolError("Received an event after the stream terminated.");
    }

    const event = parseAskStreamEvent(candidate);
    if (sessionId !== null && event.sessionId !== sessionId) {
      throw new AskStreamProtocolError("Received an event for a different session.");
    }
    if (event.sequence !== expectedSequence) {
      throw new AskStreamProtocolError(
        `Expected stream sequence ${expectedSequence}, received ${event.sequence}.`,
      );
    }

    sessionId = event.sessionId;
    expectedSequence += 1;
    terminal = event.type === "completion" || event.type === "error";
    return event;
  };
}
