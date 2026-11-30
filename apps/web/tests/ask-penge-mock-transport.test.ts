import { afterEach, describe, expect, it, vi } from "vitest";

import { createAskStreamValidator } from "../src/ask-penge/contract";
import {
  RAPID_ANSWER_CHUNK_COUNT,
  RAPID_ANSWER_INTERVAL_MS,
  createMockAskTransport,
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
    }).start({ question: "Synthetic cadence check" });
    session.subscribe((event) => received.push(event));

    vi.advanceTimersByTime(0);
    expect(received).toHaveLength(1);
    vi.advanceTimersByTime(120);
    expect(received).toHaveLength(1 + Math.floor(120 / RAPID_ANSWER_INTERVAL_MS));
    session.close();
  });
});
