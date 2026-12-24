import { afterEach, describe, expect, it, vi } from "vitest";

import { createAskStreamValidator } from "../src/ask-penge/contract";
import type { AskStreamEvent } from "../src/ask-penge/contract";
import {
  RAPID_ANSWER_CHUNK_COUNT,
  RAPID_ANSWER_INTERVAL_MS,
  createMockAskTransport,
  defaultAskStream,
  rapidAnswerStream,
} from "../src/ask-penge/mockTransport";

describe("rapid synthetic Ask stream", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is a valid v1 stream of numbered chunks ending in completion", () => {
    const validate = createAskStreamValidator();
    const events = rapidAnswerStream.map((event) => validate(event));

    expect(events.at(-1)?.type).toBe("completion");
    expect(events.filter((event) => event.type === "text")).toHaveLength(RAPID_ANSWER_CHUNK_COUNT);
  });

  it("emits chunks at the configured interval, faster than the 120 ms announcement buffer", () => {
    vi.useFakeTimers();
    const received: unknown[] = [];
    const session = createMockAskTransport(rapidAnswerStream, {
      intervalMs: RAPID_ANSWER_INTERVAL_MS,
    }).start({ question: "Synthetic cadence check", language: "en" });
    session.subscribe((event) => received.push(event));

    vi.advanceTimersByTime(0);
    expect(received).toHaveLength(1);
    vi.advanceTimersByTime(120);
    expect(received).toHaveLength(1 + Math.floor(120 / RAPID_ANSWER_INTERVAL_MS));
    session.close();
  });
});

describe("synthetic Ask answers follow the requested language", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function collect(language: "en" | "de"): AskStreamEvent[] {
    vi.useFakeTimers();
    const received: AskStreamEvent[] = [];
    const session = createMockAskTransport(defaultAskStream, { intervalMs: 1 }).start({
      question: "Synthetic language check",
      language,
    });
    session.subscribe((event) => received.push(event as AskStreamEvent));
    vi.advanceTimersByTime(defaultAskStream.length);
    session.close();
    return received;
  }

  it("keeps English answers unchanged", () => {
    expect(collect("en")).toEqual(defaultAskStream);
  });

  it("returns a valid German stream with the same event order", () => {
    const validate = createAskStreamValidator();
    const events = collect("de").map((event) => validate(event));

    expect(events.map((event) => event.id)).toEqual(defaultAskStream.map((event) => event.id));
    expect(events.find((event) => event.id === "text-1")).toMatchObject({
      delta: expect.stringMatching(/^Ich habe die neuesten Kontostände/),
    });
    expect(events.find((event) => event.id === "evidence-1")).toMatchObject({
      title: "Nettovermögen im Überblick",
    });
    expect(events.find((event) => event.id === "tool-1")).toMatchObject({
      name: "Synthetische Penge-Berichtsabfrage",
    });
  });
});
