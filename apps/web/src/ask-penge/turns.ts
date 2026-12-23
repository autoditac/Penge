/** Turn-based transcript state for Ask Penge.
 *
 * A turn is one question and the ordered answer to it. Text segments and tool
 * steps keep their stream order so a model that writes, calls a tool and keeps
 * writing is rendered as separate blocks rather than one concatenated run.
 */

import type {
  AskStreamCompletionEvent,
  AskStreamErrorEvent,
  AskStreamEvent,
  AskStreamEvidenceEvent,
  AskStreamToolEvent,
} from "./contract";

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
};

export type StructuredStreamEvent = Exclude<AskStreamEvent, { type: "text" }>;

export type TurnAction =
  | { readonly type: "start"; readonly turn: Turn; readonly replaceLast: boolean }
  | { readonly type: "text"; readonly turnId: number; readonly text: string }
  | { readonly type: "event"; readonly turnId: number; readonly event: StructuredStreamEvent }
  | { readonly type: "state"; readonly turnId: number; readonly state: StreamState }
  | { readonly type: "localError"; readonly turnId: number; readonly error: LocalError }
  | { readonly type: "reset" };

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
  };
}

export function isToolUnfinished(status: ToolStatus): boolean {
  return status === "started" || status === "running";
}

/** All calls of one tool within a run of tool activity, counted but not told apart. */
export type ToolGroup = {
  readonly id: string;
  readonly name: string;
  readonly calls: number;
  readonly complete: number;
  readonly failed: number;
  readonly unfinished: number;
  /** Status of the first call that has not finished, else `failed` if any failed, else `complete`. */
  readonly status: ToolStatus;
  readonly detail: string;
};

/** Groups steps by tool name in first-call order; the counts do not depend on result order. */
export function groupToolSteps(steps: readonly ToolStep[]): readonly ToolGroup[] {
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
    const unfinished = calls.filter((step) => isToolUnfinished(step.status));
    const failed = calls.filter((step) => step.status === "failed").length;
    return {
      id: first.id,
      name: first.name,
      calls: calls.length,
      complete: calls.filter((step) => step.status === "complete").length,
      failed,
      unfinished: unfinished.length,
      status: unfinished[0]?.status ?? (failed > 0 ? "failed" : "complete"),
      detail: first.detail,
    };
  });
}

function applyToolEvent(
  parts: readonly TurnPart[],
  event: AskStreamToolEvent,
): readonly TurnPart[] {
  // A new call always opens a step. Protocol 1.0 carries no tool-call id, so a
  // result cannot be tied to one specific call: it settles the oldest unfinished
  // step of the same tool. Concurrent calls of one tool may therefore finish in a
  // different order than shown, which is why only the per-tool counts from
  // `groupToolSteps` are rendered, never a status for an individual call.
  if (event.status !== "started") {
    const index = parts.findIndex(
      (part) => part.kind === "tool" && part.name === event.name && isToolUnfinished(part.status),
    );
    const match = parts[index];
    if (match !== undefined && match.kind === "tool") {
      return parts.map((part, position) =>
        position === index ? { ...match, status: event.status, detail: event.detail } : part,
      );
    }
  }
  return [
    ...parts,
    { kind: "tool", id: event.id, name: event.name, status: event.status, detail: event.detail },
  ];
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
          case "tool":
            return { ...turn, segmentOpen: false, parts: applyToolEvent(turn.parts, event) };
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

/** Readable label for a snake_case tool identifier; other names are kept as sent. */
export function toolLabel(name: string): string {
  if (!/^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(name)) {
    return name;
  }
  const words = name.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
