/** Reducer tests for the Ask Penge turn state. */
import { describe, expect, it } from "vitest";

import { ASK_STREAM_PROTOCOL_VERSION } from "../src/ask-penge/contract";
import { i18n } from "../src/i18n";
import {
  ambiguousToolTotals,
  answerText,
  createTurn,
  groupToolSteps,
  isToolUnfinished,
  toolLabel,
  turnsReducer,
} from "../src/ask-penge/turns";
import type { StructuredStreamEvent, ToolStep, Turn, TurnAction } from "../src/ask-penge/turns";

function tool(
  sequence: number,
  name: string,
  status: "started" | "running" | "complete" | "failed",
  detail = `Synthetic ${status}.`,
): StructuredStreamEvent {
  return {
    version: ASK_STREAM_PROTOCOL_VERSION,
    sessionId: "synthetic-session",
    sequence,
    type: "tool",
    id: `tool-${sequence}`,
    name,
    status,
    detail,
  };
}

function run(actions: readonly TurnAction[], initial: readonly Turn[] = []): readonly Turn[] {
  return actions.reduce(turnsReducer, initial);
}

const start = (id: number, question = "Synthetic question"): TurnAction => ({
  type: "start",
  turn: createTurn(id, question),
  replaceLast: false,
});
const text = (turnId: number, value: string): TurnAction => ({ type: "text", turnId, text: value });
const event = (turnId: number, value: StructuredStreamEvent): TurnAction => ({
  type: "event",
  turnId,
  event: value,
});

describe("turnsReducer", () => {
  it("appends deltas to one open segment", () => {
    const [turn] = run([start(1), text(1, "Hel"), text(1, "lo")]);

    expect(turn?.parts).toEqual([{ kind: "text", id: "text-0", text: "Hello" }]);
  });

  it("closes the segment at a tool call so surrounding text stays separate", () => {
    const [turn] = run([
      start(1),
      text(1, "Before."),
      event(1, tool(1, "query_net_worth", "started")),
      text(1, "After."),
    ]);

    expect(turn?.parts.map((part) => part.kind)).toEqual(["text", "tool", "text"]);
    expect(answerText(turn as Turn)).toBe("Before.\n\nAfter.");
  });

  it("keeps writing into the open segment when an earlier tool call reports progress", () => {
    const [turn] = run([
      start(1),
      event(1, tool(1, "query_cashflow", "started")),
      text(1, "Cash: EUR 1"),
      event(1, tool(2, "query_cashflow", "running")),
      event(1, tool(3, "query_cashflow", "complete")),
      text(1, "000."),
    ]);

    expect(turn?.parts.map((part) => part.kind)).toEqual(["tool", "text"]);
    expect(answerText(turn as Turn)).toBe("Cash: EUR 1000.");
  });

  it("still splits the text when a result arrives without an earlier call", () => {
    const [turn] = run([
      start(1),
      text(1, "Before."),
      event(1, tool(1, "run_scenario", "complete")),
      text(1, "After."),
    ]);

    expect(turn?.parts.map((part) => part.kind)).toEqual(["text", "tool", "text"]);
  });

  it("pairs progress and results with the oldest unfinished call of the same tool", () => {
    const [turn] = run([
      start(1),
      event(1, tool(1, "query_cashflow", "started")),
      event(1, tool(2, "query_cashflow", "started")),
      event(1, tool(3, "query_cashflow", "complete", "First result.")),
      event(1, tool(4, "query_cashflow", "failed", "Second failed.")),
    ]);

    expect(turn?.parts).toMatchObject([
      { name: "query_cashflow", status: "complete", detail: "First result." },
      { name: "query_cashflow", status: "failed", detail: "Second failed." },
    ]);
  });

  it("does not merge a result into a different tool", () => {
    const [turn] = run([
      start(1),
      event(1, tool(1, "query_cashflow", "started")),
      event(1, tool(2, "query_net_worth", "complete")),
    ]);

    expect(turn?.parts).toHaveLength(2);
    expect(turn?.parts[0]).toMatchObject({ name: "query_cashflow", status: "started" });
  });

  it("adds a step for a result that has no earlier call", () => {
    const [turn] = run([start(1), event(1, tool(1, "run_scenario", "complete"))]);

    expect(turn?.parts).toHaveLength(1);
  });

  it("replaces the last turn on retry and resets on a new chat", () => {
    const retried = run([
      start(1, "First"),
      text(1, "Answer"),
      start(2, "Second"),
      { type: "start", turn: createTurn(3, "Second"), replaceLast: true },
    ]);

    expect(retried.map((turn) => turn.id)).toEqual([1, 3]);
    expect(turnsReducer(retried, { type: "reset" })).toEqual([]);
  });

  it("only touches the addressed turn", () => {
    const turns = run([
      start(1),
      start(2),
      text(2, "Second"),
      { type: "state", turnId: 1, state: "error" },
    ]);

    expect(turns[0]?.state).toBe("error");
    expect(turns[1]?.state).toBe("streaming");
    expect(answerText(turns[0] as Turn)).toBe("");
  });

  it("records localError as a separate field from the stream error", () => {
    const [turn] = run([
      start(1),
      { type: "localError", turnId: 1, error: { title: "Unsupported", message: "Bad stream." } },
    ]);

    expect(turn?.localError).toEqual({ title: "Unsupported", message: "Bad stream." });
    expect(turn?.streamError).toBeNull();
  });
});

describe("groupToolSteps", () => {
  const countsFor = (results: ReadonlyArray<"complete" | "failed">) => {
    const [turn] = run([
      start(1),
      event(1, tool(1, "query_cashflow", "started")),
      event(1, tool(2, "query_cashflow", "started")),
      ...results.map((status, index) => event(1, tool(3 + index, "query_cashflow", status))),
    ]);
    const [group] = groupToolSteps((turn?.parts ?? []).filter((part) => part.kind === "tool"));
    return group;
  };

  it("counts concurrent calls of one tool the same whichever call finishes first", () => {
    // The protocol has no call id, so which call failed is unknowable; only the counts are real.
    const failedFirst = countsFor(["failed", "complete"]);
    const failedLast = countsFor(["complete", "failed"]);

    expect(failedFirst).toMatchObject({ calls: 2, complete: 1, failed: 1, unfinished: 0 });
    expect(failedLast).toMatchObject({ calls: 2, complete: 1, failed: 1, unfinished: 0 });
    expect(failedFirst?.status).toBe("failed");
  });

  it("keeps unfinished calls visible and groups tools in first-call order", () => {
    const [turn] = run([
      start(1),
      event(1, tool(1, "run_scenario", "started")),
      event(1, tool(2, "query_cashflow", "started")),
      event(1, tool(3, "run_scenario", "started")),
      event(1, tool(4, "run_scenario", "complete")),
    ]);

    const groups = groupToolSteps((turn?.parts ?? []).filter((part) => part.kind === "tool"));

    expect(groups.map((group) => group.name)).toEqual(["run_scenario", "query_cashflow"]);
    expect(groups[0]).toMatchObject({ calls: 2, complete: 1, unfinished: 1, status: "started" });
    expect(groups[1]).toMatchObject({ calls: 1, unfinished: 1 });
  });
});

describe("ambiguous tool results across text", () => {
  const toolRuns = (turn: Turn) => {
    const runs: ToolStep[][] = [];
    let previous: string | undefined;
    for (const part of turn.parts) {
      if (part.kind === "tool") {
        if (previous !== "tool") {
          runs.push([]);
        }
        runs.at(-1)?.push(part);
      }
      previous = part.kind;
    }
    return runs.map((run) => groupToolSteps(run, ambiguousToolTotals(turn)));
  };

  it("reports answer-wide counts when narration separates concurrent calls of one tool", () => {
    const [turn] = run([
      start(1),
      event(1, tool(1, "query_cashflow", "started")),
      text(1, "Checking the second account."),
      event(1, tool(2, "query_cashflow", "started")),
      event(1, tool(3, "query_cashflow", "failed")),
      event(1, tool(4, "query_cashflow", "complete")),
    ]);

    expect(turn?.ambiguousTools).toEqual(["query_cashflow"]);
    const [first, second] = toolRuns(turn as Turn);
    for (const groups of [first, second]) {
      expect(groups).toHaveLength(1);
      expect(groups?.[0]).toMatchObject({
        answerWide: true,
        shown: 1,
        calls: 2,
        complete: 1,
        failed: 1,
        unfinished: 0,
      });
    }
  });

  it("keeps exact statuses for calls of one tool that never overlapped", () => {
    const [turn] = run([
      start(1),
      event(1, tool(1, "query_cashflow", "started")),
      event(1, tool(2, "query_cashflow", "complete")),
      text(1, "Checking the second account."),
      event(1, tool(3, "query_cashflow", "started")),
      event(1, tool(4, "query_cashflow", "failed")),
    ]);

    expect(turn?.ambiguousTools).toEqual([]);
    const [first, second] = toolRuns(turn as Turn);
    expect(first?.[0]).toMatchObject({ answerWide: false, calls: 1, status: "complete" });
    expect(second?.[0]).toMatchObject({ answerWide: false, calls: 1, status: "failed" });
  });
});

describe("answer helpers", () => {
  it("answerText skips tool steps and blank segments", () => {
    const [turn] = run([
      start(1),
      text(1, "  One  "),
      event(1, tool(1, "run_scenario", "complete")),
      text(1, "   "),
      event(1, tool(2, "query_cashflow", "complete")),
      text(1, "Two"),
    ]);

    expect(answerText(turn as Turn)).toBe("One\n\nTwo");
  });

  it("toolLabel humanizes identifiers and leaves other names alone", () => {
    expect(toolLabel("query_household_report")).toBe("Query household report");
    expect(toolLabel("query_household_merchants")).toBe("Aggregate merchants by category");
    expect(toolLabel("lookup")).toBe("lookup");
    expect(toolLabel("Synthetic Penge report lookup")).toBe("Synthetic Penge report lookup");
  });

  it("toolLabel translates allowlisted Penge tools and humanizes unknown identifiers", async () => {
    await i18n.changeLanguage("de");
    expect(toolLabel("query_household_report")).toBe("Haushaltsbericht abfragen");
    expect(toolLabel("query_household_merchants")).toBe("Händler nach Kategorie aggregieren");
    expect(toolLabel("synthetic_unknown_tool")).toBe("Synthetic unknown tool");
  });

  it("isToolUnfinished is true only for started and running", () => {
    expect(
      (["started", "running", "complete", "failed"] as const).map((status) =>
        isToolUnfinished(status),
      ),
    ).toEqual([true, true, false, false]);
  });
});
