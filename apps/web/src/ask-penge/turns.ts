/** Turn-based transcript state for Ask Penge.
 *
 * A turn is one question and the ordered answer to it. Text segments and tool
 * steps keep their stream order so a model that writes, calls a tool and keeps
 * writing is rendered as separate blocks rather than one concatenated run.
 */

import { i18n } from "../i18n";
import enAsk from "../i18n/locales/en/ask";
import type {
  AskConversationMessage,
  AskStreamCompletionEvent,
  AskStreamErrorEvent,
  AskStreamEvent,
  AskStreamEvidenceEvent,
  AskStreamToolEvent,
} from "./contract";
import { ASK_STREAM_PROTOCOL_VERSION } from "./contract";

export type StreamState = "streaming" | "complete" | "cancelled" | "error" | "disconnected";

export type ToolStatus = AskStreamToolEvent["status"];

export type TextSegment = {
  readonly kind: "text";
  readonly id: string;
  readonly text: string;
};

export type ToolStep = {
  readonly kind: "tool";
  readonly id: string;
  readonly name: string;
  readonly status: ToolStatus;
  readonly detail: string;
};

export type TurnPart = TextSegment | ToolStep;

export type LocalError = { readonly title: string; readonly message: string };

export type Turn = {
  readonly id: number;
  readonly question: string;
  readonly state: StreamState;
  readonly parts: readonly TurnPart[];
  /** True while the last part is a text segment that further deltas may extend. */
  readonly segmentOpen: boolean;
  readonly evidence: readonly AskStreamEvidenceEvent[];
  readonly completion: AskStreamCompletionEvent | undefined;
  readonly streamError: AskStreamErrorEvent | null;
  readonly localError: LocalError | null;
  /** Tools whose results arrived while several of their calls were unfinished. */
  readonly ambiguousTools: readonly string[];
};

export type StructuredStreamEvent = Exclude<AskStreamEvent, { type: "text" }>;

export type TurnAction =
  | { readonly type: "start"; readonly turn: Turn; readonly replaceLast: boolean }
  | { readonly type: "text"; readonly turnId: number; readonly text: string }
  | { readonly type: "event"; readonly turnId: number; readonly event: StructuredStreamEvent }
  | { readonly type: "state"; readonly turnId: number; readonly state: StreamState }
  | { readonly type: "localError"; readonly turnId: number; readonly error: LocalError }
  | { readonly type: "hydrate"; readonly turns: readonly Turn[] }
  | { readonly type: "reset" };

export function turnsFromConversationMessages(messages: readonly AskConversationMessage[]): Turn[] {
  const turns: Turn[] = [];
  let nextTurnId = 1;
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg === undefined || msg.role !== "user") {
      continue;
    }
    const next = messages[i + 1];
    const reply = next !== undefined && next.role === "assistant" ? next : undefined;
    if (reply !== undefined) {
      i += 1;
    }
    const parts: TurnPart[] = [];
    if (reply !== undefined) {
      for (const [idx, tool] of reply.tools.entries()) {
        parts.push({
          kind: "tool",
          id: `${reply.id}-tool-${idx}`,
          name: tool.name,
          status: tool.status,
          detail: tool.detail,
        });
      }
      if (reply.content.length > 0) {
        parts.push({
          kind: "text",
          id: `${reply.id}-text`,
          text: reply.content,
        });
      }
    }
    const evidence: AskStreamEvidenceEvent[] =
      reply?.evidence.map((ev, idx) => ({
        version: ASK_STREAM_PROTOCOL_VERSION,
        sessionId: reply.conversationId,
        id: `${reply.id}-ev-${idx}`,
        sequence: idx,
        type: "evidence",
        ...ev,
      })) ?? [];
    const state: StreamState =
      reply === undefined
        ? "disconnected"
        : reply.status === "complete"
          ? "complete"
          : reply.status === "cancelled"
            ? "cancelled"
            : reply.status === "interrupted"
              ? "disconnected"
              : "error";
    turns.push({
      id: nextTurnId++,
      question: msg.content,
      state,
      parts,
      segmentOpen: false,
      evidence,
      completion:
        reply !== undefined && (state === "complete" || state === "cancelled")
          ? {
              version: ASK_STREAM_PROTOCOL_VERSION,
              sessionId: reply.conversationId,
              id: `${reply.id}-completion`,
              sequence: evidence.length,
              type: "completion",
              summary: "",
              coverage: evidence.some((e) => e.coverage === "partial" || e.coverage === "missing")
                ? "partial"
                : "full",
              freshness: evidence.some((e) => e.freshness === "stale" || e.freshness === "missing")
                ? "stale"
                : "fresh",
              finishReason: state === "cancelled" ? "cancelled" : "completed",
              assumptions: reply.assumptions,
            }
          : undefined,
      streamError: null,
      localError: null,
      ambiguousTools: [],
    });
  }
  return turns;
}

export function createTurn(id: number, question: string): Turn {
  return {
    id,
    question,
    state: "streaming",
    parts: [],
    segmentOpen: false,
    evidence: [],
    completion: undefined,
    streamError: null,
    localError: null,
    ambiguousTools: [],
  };
}

export function isToolUnfinished(status: ToolStatus): boolean {
  return status === "started" || status === "running";
}

/** Call counts for one tool. */
export type ToolTotals = {
  readonly calls: number;
  readonly complete: number;
  readonly failed: number;
  readonly unfinished: number;
};

/** All calls of one tool within a run of tool activity, counted but not told apart. */
export type ToolGroup = ToolTotals & {
  readonly id: string;
  readonly name: string;
  /** Calls of this tool that started in this run of tool activity. */
  readonly shown: number;
  /**
   * The counts cover every call of this tool in the answer, not just this run:
   * its results could not be matched to calls, and the calls span several runs.
   */
  readonly answerWide: boolean;
  /** Status of the first call that has not finished, else `failed` if any failed, else `complete`. */
  readonly status: ToolStatus;
  readonly detail: string;
};

function countCalls(steps: readonly ToolStep[]): ToolTotals {
  return {
    calls: steps.length,
    complete: steps.filter((step) => step.status === "complete").length,
    failed: steps.filter((step) => step.status === "failed").length,
    unfinished: steps.filter((step) => isToolUnfinished(step.status)).length,
  };
}

/** Answer-wide counts for each tool whose results could not be matched to its calls. */
export function ambiguousToolTotals(turn: Turn): ReadonlyMap<string, ToolTotals> {
  return new Map(
    turn.ambiguousTools.map((name) => [
      name,
      countCalls(
        turn.parts.filter((part): part is ToolStep => part.kind === "tool" && part.name === name),
      ),
    ]),
  );
}

/** Groups steps by tool name in first-call order; the counts do not depend on result order.
 *
 * A tool in `ambiguous` whose calls also appear outside `steps` is reported with
 * its answer-wide counts, since a result here may belong to a call elsewhere.
 */
export function groupToolSteps(
  steps: readonly ToolStep[],
  ambiguous: ReadonlyMap<string, ToolTotals> = new Map(),
): readonly ToolGroup[] {
  const groups = new Map<string, { first: ToolStep; steps: ToolStep[] }>();
  for (const step of steps) {
    const group = groups.get(step.name);
    if (group === undefined) {
      groups.set(step.name, { first: step, steps: [step] });
    } else {
      group.steps.push(step);
    }
  }
  return Array.from(groups.values(), ({ first, steps: calls }) => {
    const totals = ambiguous.get(first.name);
    const answerWide = totals !== undefined && totals.calls > calls.length;
    const counts = answerWide ? totals : countCalls(calls);
    const firstUnfinished = calls.find((step) => isToolUnfinished(step.status));
    const unfinishedStatus = answerWide ? "running" : (firstUnfinished?.status ?? "running");
    return {
      ...counts,
      id: first.id,
      name: first.name,
      shown: calls.length,
      answerWide,
      status: counts.unfinished > 0 ? unfinishedStatus : counts.failed > 0 ? "failed" : "complete",
      detail: first.detail,
    };
  });
}

/** Applies a tool event; `appended` is true only when it added a new step. */
function applyToolEvent(
  parts: readonly TurnPart[],
  event: AskStreamToolEvent,
): {
  readonly parts: readonly TurnPart[];
  readonly appended: boolean;
  /** A result arrived while several calls of the tool were unfinished. */
  readonly ambiguous: boolean;
} {
  // A new call always opens a step. Protocol 1.0 carries no tool-call id, so a
  // result cannot be tied to one specific call: it settles the oldest unfinished
  // step of the same tool. Concurrent calls of one tool may therefore finish in a
  // different order than shown, which is why only the per-tool counts from
  // `groupToolSteps` are rendered, never a status for an individual call. Such a
  // result is flagged as ambiguous so counts can span runs of tool activity.
  const unfinished = parts.filter(
    (part) => part.kind === "tool" && part.name === event.name && isToolUnfinished(part.status),
  ).length;
  const ambiguous = !isToolUnfinished(event.status) && unfinished > 1;
  if (event.status !== "started") {
    const index = parts.findIndex(
      (part) => part.kind === "tool" && part.name === event.name && isToolUnfinished(part.status),
    );
    const match = parts[index];
    if (match !== undefined && match.kind === "tool") {
      return {
        parts: parts.map((part, position) =>
          position === index ? { ...match, status: event.status, detail: event.detail } : part,
        ),
        appended: false,
        ambiguous,
      };
    }
  }
  return {
    parts: [
      ...parts,
      { kind: "tool", id: event.id, name: event.name, status: event.status, detail: event.detail },
    ],
    appended: true,
    ambiguous,
  };
}

function updateTurn(
  turns: readonly Turn[],
  turnId: number,
  update: (turn: Turn) => Turn,
): readonly Turn[] {
  return turns.map((turn) => (turn.id === turnId ? update(turn) : turn));
}

export function turnsReducer(turns: readonly Turn[], action: TurnAction): readonly Turn[] {
  switch (action.type) {
    case "start":
      return action.replaceLast ? [...turns.slice(0, -1), action.turn] : [...turns, action.turn];
    case "reset":
      return [];
    case "hydrate":
      return [...action.turns];
    case "state":
      return updateTurn(turns, action.turnId, (turn) => ({ ...turn, state: action.state }));
    case "localError":
      return updateTurn(turns, action.turnId, (turn) => ({ ...turn, localError: action.error }));
    case "text":
      return updateTurn(turns, action.turnId, (turn) => {
        const last = turn.parts.at(-1);
        if (turn.segmentOpen && last?.kind === "text") {
          return {
            ...turn,
            parts: [...turn.parts.slice(0, -1), { ...last, text: last.text + action.text }],
          };
        }
        return {
          ...turn,
          segmentOpen: true,
          parts: [
            ...turn.parts,
            { kind: "text", id: `text-${turn.parts.length}`, text: action.text },
          ],
        };
      });
    case "event":
      return updateTurn(turns, action.turnId, (turn) => {
        const { event } = action;
        switch (event.type) {
          case "tool": {
            // Only a new step sits between text blocks. Progress or a result for an
            // earlier step must not split the text that is still being written, or
            // "EUR 1" + "000." would render as two blocks.
            const { parts, appended, ambiguous } = applyToolEvent(turn.parts, event);
            return {
              ...turn,
              parts,
              segmentOpen: turn.segmentOpen && !appended,
              ambiguousTools:
                ambiguous && !turn.ambiguousTools.includes(event.name)
                  ? [...turn.ambiguousTools, event.name]
                  : turn.ambiguousTools,
            };
          }
          case "evidence":
            return { ...turn, evidence: [...turn.evidence, event] };
          case "completion":
            return { ...turn, completion: event };
          case "error":
            return { ...turn, streamError: event };
        }
      });
  }
}

export function answerText(turn: Turn): string {
  return turn.parts
    .filter((part): part is TextSegment => part.kind === "text")
    .map((part) => part.text.trim())
    .filter((text) => text.length > 0)
    .join("\n\n");
}

type KnownToolName = keyof typeof enAsk.tools.names;

function isKnownToolName(name: string): name is KnownToolName {
  return Object.hasOwn(enAsk.tools.names, name);
}

/** Readable label for a snake_case tool identifier; other names are kept as sent.
 *
 * Allowlisted Penge tools have translated labels; any other snake_case name is humanised.
 */
export function toolLabel(name: string): string {
  if (isKnownToolName(name)) {
    return i18n.t(`ask:tools.names.${name}`);
  }
  if (!/^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(name)) {
    return name;
  }
  const words = name.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
