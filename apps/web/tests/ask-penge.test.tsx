/** Component tests for the Ask Penge chat surface.
 * @vitest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { AskPengePage } from "../src/ask-penge/AskPengePage";
import { AskPengeLivePage } from "../src/ask-penge/AskPengeLivePage";
import {
  ASK_STREAM_PROTOCOL_VERSION,
  askStreamEventSchema,
  createAskStreamValidator,
} from "../src/ask-penge/contract";
import type { AskRequest, AskStreamEvent, AskTransport } from "../src/ask-penge/contract";
import type { FetchLike } from "../src/ask-penge/liveClient";
import { i18n } from "../src/i18n";

function envelope(sequence: number): {
  version: typeof ASK_STREAM_PROTOCOL_VERSION;
  sessionId: string;
  sequence: number;
} {
  return {
    version: ASK_STREAM_PROTOCOL_VERSION,
    sessionId: "synthetic-test-session",
    sequence,
  };
}

function textEvent(sequence: number, delta: string): AskStreamEvent {
  return {
    ...envelope(sequence),
    type: "text",
    id: `text-${sequence}`,
    stream: "answer",
    delta,
    source: "assistant",
  };
}

function toolEvent(
  sequence: number,
  name: string,
  status: "started" | "running" | "complete" | "failed",
): Extract<AskStreamEvent, { type: "tool" }> {
  return {
    ...envelope(sequence),
    type: "tool",
    id: `tool-${sequence}`,
    name,
    status,
    detail: `Synthetic ${status} detail.`,
  };
}

function completionEvent(
  sequence: number,
  overrides: Partial<Extract<AskStreamEvent, { type: "completion" }>> = {},
): AskStreamEvent {
  return {
    ...envelope(sequence),
    type: "completion",
    id: `completion-${sequence}`,
    summary: "Synthetic answer complete.",
    coverage: "full",
    freshness: "fresh",
    finishReason: "completed",
    assumptions: [],
    ...overrides,
  };
}

function createTransport(events: ReadonlyArray<AskStreamEvent>): AskTransport {
  return {
    start() {
      let index = 0;
      const listeners = new Set<(event: unknown) => void>();

      const emitNext = (): void => {
        const event = events[index];
        if (event === undefined) {
          return;
        }

        index += 1;
        for (const listener of listeners) {
          listener(event);
        }
        if (index < events.length) {
          setTimeout(emitNext, 25);
        }
      };

      return {
        stop: async () => {
          index = events.length;
        },
        close: () => {
          index = events.length;
        },
        subscribe: (callback) => {
          listeners.add(callback);
          setTimeout(emitNext, 0);
          return () => {
            listeners.delete(callback);
          };
        },
      };
    },
  };
}

function createImmediateTransport(events: ReadonlyArray<AskStreamEvent>): AskTransport {
  return {
    start() {
      let active = true;
      return {
        stop: async () => {
          active = false;
        },
        close: () => {
          active = false;
        },
        subscribe: (callback) => {
          if (active) {
            for (const event of events) {
              if (!active) {
                break;
              }
              callback(event);
            }
          }
          return () => {
            active = false;
          };
        },
      };
    },
  };
}

/** A transport that never emits, so the session stays streaming until stopped. */
function createIdleTransport(onStart?: (request: AskRequest) => void): AskTransport {
  return {
    start(request) {
      onStart?.(request);
      return {
        stop: async () => undefined,
        close: () => undefined,
        subscribe: () => () => undefined,
      };
    },
  };
}

const QUESTION = "Synthetic question";
const READY_NOTICE = "Conversations are saved for your account and used as context for follow-ups.";

function composer(): HTMLElement {
  return screen.getByRole("textbox", { name: "Ask Penge" });
}

async function askQuestion(
  user: ReturnType<typeof userEvent.setup>,
  question = QUESTION,
): Promise<void> {
  await user.type(composer(), question);
  await user.click(screen.getByRole("button", { name: "Send" }));
}

function askQuestionSync(question = QUESTION): void {
  fireEvent.change(composer(), { target: { value: question } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
}

async function startInjectedStream(): Promise<void> {
  await askQuestion(userEvent.setup());
}

describe("AskPengePage", () => {
  it("renders starter questions and the chat without model or account branding", async () => {
    const assertChatOnly = (): void => {
      expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
        "Ask Penge",
      ]);
      expect(screen.queryByRole("list")).not.toBeInTheDocument();
      expect(document.body).not.toHaveTextContent(
        /copilot|fusion|hydrafusion|github|linked as|signed in locally|EUR \+ DKK/i,
      );
    };
    const { rerender } = render(
      <AskPengePage authState="not-linked" modelAvailable transport={createIdleTransport()} />,
    );

    assertChatOnly();
    expect(screen.getByText("Sign in to start asking.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sign in" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sign out" })).not.toBeInTheDocument();

    const onLinkGitHub = vi.fn();
    const onUnlinkGitHub = vi.fn();
    rerender(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createIdleTransport()}
        onLinkGitHub={onLinkGitHub}
        onUnlinkGitHub={onUnlinkGitHub}
      />,
    );

    assertChatOnly();
    expect(screen.getByText(READY_NOTICE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sign in" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(onUnlinkGitHub).toHaveBeenCalledOnce();
    expect(onLinkGitHub).not.toHaveBeenCalled();
  });

  it.each([
    ["Ask Penge is not set up here.", { serviceState: "not-configured" }, null],
    ["Connecting…", { serviceState: "loading", authState: "not-linked" }, null],
    [
      "Ask Penge could not be reached.",
      { serviceState: "error", authState: "not-linked" },
      "Retry",
    ],
    [
      "Synthetic status failure.",
      { serviceState: "error", serviceError: "Synthetic status failure." },
      "Retry",
    ],
    [
      "Ask Penge is turned off on the server.",
      { featureEnabled: false, authState: "not-linked" },
      null,
    ],
    [
      "Sign-in is not set up on the server.",
      { authState: "not-configured", modelAvailable: false },
      null,
    ],
    ["Sign in to start asking.", { authState: "not-linked", modelAvailable: false }, "Sign in"],
    ["Your sign-in expired.", { authState: "expired" }, "Sign in again"],
    [
      "Sign in with gh auth login, then retry.",
      { authMode: "local", authState: "not-linked" },
      "Retry",
    ],
    [
      "Your sign-in expired. Sign in with gh auth login, then retry.",
      { authMode: "local", authState: "expired" },
      "Retry",
    ],
    ["Ask Penge is unavailable right now.", { modelAvailable: false }, "Retry"],
    [READY_NOTICE, {}, null],
  ] as const)("shows %j under the composer", async (notice, overrides, action) => {
    const onLinkGitHub = vi.fn();
    const onRetryStatus = vi.fn();
    render(
      <AskPengePage
        transport={createIdleTransport()}
        authState="linked"
        modelAvailable
        featureEnabled
        serviceState="ready"
        onLinkGitHub={onLinkGitHub}
        onRetryStatus={onRetryStatus}
        {...overrides}
      />,
    );

    const status = screen.getByText(notice);
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(within(status).queryByRole("button")).not.toBeInTheDocument();
    const line = status.parentElement as HTMLElement;
    expect(line).toBe(composer().closest("form")?.lastElementChild);
    if (action === null) {
      expect(within(line).queryByRole("button")).not.toBeInTheDocument();
      return;
    }
    await userEvent.click(within(line).getByRole("button", { name: action }));
    const [expected, other] =
      action === "Retry" ? [onRetryStatus, onLinkGitHub] : [onLinkGitHub, onRetryStatus];
    expect(expected).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
  });

  it("does not restore linked status from a stale refresh after unlinking", async () => {
    let resolveStaleStatus!: (response: Response) => void;
    const staleStatus = new Promise<Response>((resolve) => {
      resolveStaleStatus = resolve;
    });
    let statusCalls = 0;
    const linkedStatus = {
      github: { state: "linked" as const, login: "synthetic-user" },
      model: { id: "hydrafusion" as const, available: true },
      featureEnabled: true,
    };
    const notLinkedStatus = {
      github: { state: "not-linked" as const, login: null },
      model: { id: "hydrafusion" as const, available: true },
      featureEnabled: true,
    };
    const fetchFn: FetchLike = vi.fn(async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      if (url.pathname.endsWith("/v1/auth/status")) {
        statusCalls += 1;
        if (statusCalls === 1) {
          return Response.json(linkedStatus);
        }
        if (statusCalls === 2) {
          return staleStatus;
        }
        return Response.json(notLinkedStatus);
      }
      if (url.pathname.endsWith("/v1/auth/github") && method === "DELETE") {
        return Response.json({ status: "unlinked" });
      }
      if (url.pathname.endsWith("/v1/chat") && method === "POST") {
        const event = {
          version: ASK_STREAM_PROTOCOL_VERSION,
          sessionId: "synthetic-live-session",
          id: "expired",
          sequence: 0,
          type: "error",
          code: "auth_expired",
          message: "Synthetic expired authorization.",
          retryable: false,
        };
        return new Response(`data: ${JSON.stringify(event)}\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      throw new Error(`Unexpected synthetic request: ${method} ${url.pathname}`);
    });

    render(<AskPengeLivePage configuredBaseUrl="/chat" fetchFn={fetchFn} />);
    await screen.findByText(READY_NOTICE);
    await askQuestion(userEvent.setup());
    await screen.findByText("Sign-in expired");
    await waitFor(() => expect(statusCalls).toBe(2));

    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByRole("button", { name: "Sign in" });
    await act(async () => {
      resolveStaleStatus(Response.json(linkedStatus));
      await staleStatus;
    });

    expect(screen.queryByRole("button", { name: "Sign out" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByText("Sign in to start asking.")).toBeInTheDocument();
  });

  it("shows the question as its own turn, clears the composer and streams the answer", () => {
    vi.useFakeTimers();
    try {
      render(
        <AskPengePage
          authState="linked"
          modelAvailable
          transport={createImmediateTransport([
            {
              ...toolEvent(0, "Synthetic Penge report lookup", "started"),
              startedAt: "2026-10-04T08:00:00.000Z",
            },
            textEvent(1, "The synthetic household balance looks stable."),
            {
              ...envelope(2),
              type: "evidence",
              id: "evidence-1",
              title: "Net worth snapshot",
              source: "Synthetic Penge net-worth report",
              coverage: "full",
              freshness: "fresh",
              currency: "mixed",
              summary: "Synthetic DKK 1.42M and EUR 194k, refreshed 18 minutes ago.",
            },
          ])}
        />,
      );

      askQuestionSync("How stable is the synthetic balance?");
      const transcript = screen.getByRole("list", { name: "Conversation transcript" });
      expect(composer()).toHaveValue("");
      expect(within(transcript).getByText("How stable is the synthetic balance?")).toBeVisible();
      expect(screen.getByText("Penge is working…")).toBeVisible();
      expect(screen.getByText("Synthetic Penge report lookup")).toBeVisible();
      expect(screen.getByRole("log", { name: "Answer updates" })).toHaveTextContent(/^$/);

      act(() => vi.advanceTimersByTime(120));
      expect(screen.getByRole("log", { name: "Answer updates" })).toHaveTextContent(
        "synthetic household balance",
      );
      expect(within(transcript).getByText(/looks stable/)).toBeVisible();

      expect(screen.queryByText(/Synthetic DKK 1\.42M/)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /1 source/ }));
      expect(screen.getByText(/Synthetic DKK 1\.42M and EUR 194k/i)).toBeInTheDocument();
      expect(screen.getByText("full")).toBeInTheDocument();
      expect(screen.getByText("fresh")).toBeInTheDocument();
      expect(screen.getByText("mixed")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      expect(screen.getByText(/Answer cancelled/i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps text before and after a tool call in separate blocks and merges tool progress", async () => {
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createImmediateTransport([
          textEvent(0, "First part."),
          toolEvent(1, "get_source_coverage", "started"),
          toolEvent(2, "get_source_coverage", "complete"),
          textEvent(3, "Second part."),
          completionEvent(4),
        ])}
      />,
    );

    await startInjectedStream();
    const transcript = within(screen.getByRole("list", { name: "Conversation transcript" }));
    const first = await transcript.findByText("First part.");
    const second = await transcript.findByText("Second part.");
    expect(first).not.toBe(second);
    expect(first.closest("li")).toBe(second.closest("li"));
    expect(first.parentElement).not.toBe(second.parentElement);

    // The started and complete events are one step, shown under a readable label.
    const toolToggle = screen.getByRole("button", { name: "Used 1 evidence tool" });
    expect(
      first.compareDocumentPosition(toolToggle) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      toolToggle.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await userEvent.click(toolToggle);
    expect(screen.getByText("Get source coverage")).toBeVisible();
    expect(screen.getByText("complete")).toBeVisible();
    expect(screen.queryByText("started")).not.toBeInTheDocument();
  });

  it("announces every text segment when several flushes land in one render", async () => {
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createImmediateTransport([
          textEvent(0, "First part."),
          toolEvent(1, "query_net_worth", "started"),
          textEvent(2, "Second part."),
          toolEvent(3, "query_cashflow", "started"),
          textEvent(4, "Third part."),
          completionEvent(5),
        ])}
      />,
    );

    await startInjectedStream();

    const log = screen.getByRole("log", { name: "Answer updates" });
    expect(log).toHaveTextContent("First part.Second part.Third part.");
    expect(log.childElementCount).toBe(1);
  });

  it("shows concurrent calls of one tool as counts instead of per-call statuses", async () => {
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createImmediateTransport([
          toolEvent(0, "query_cashflow", "started"),
          toolEvent(1, "query_cashflow", "started"),
          // The second call may be the one that failed; the protocol cannot say.
          toolEvent(2, "query_cashflow", "failed"),
          toolEvent(3, "query_cashflow", "complete"),
          completionEvent(4),
        ])}
      />,
    );

    await startInjectedStream();
    await userEvent.click(await screen.findByRole("button", { name: /Used 2 evidence tools/ }));

    expect(screen.getByText("Query cashflow ×2")).toBeVisible();
    expect(screen.getByText("2 calls: 1 complete, 1 failed")).toBeVisible();
    expect(screen.getByText("partly failed")).toBeVisible();
    expect(screen.getByRole("button", { name: /Used 2 evidence tools/ })).toHaveTextContent(
      "1 failed",
    );
    expect(screen.queryByText("complete")).not.toBeInTheDocument();
  });

  it("does not split an amount when a running tool reports its result mid-sentence", async () => {
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createImmediateTransport([
          toolEvent(0, "query_cashflow", "started"),
          textEvent(1, "Cash: EUR 1"),
          toolEvent(2, "query_cashflow", "complete"),
          textEvent(3, "000."),
          completionEvent(4),
        ])}
      />,
    );
    const user = userEvent.setup();

    await askQuestion(user);
    const transcript = within(screen.getByRole("list", { name: "Conversation transcript" }));
    expect(await transcript.findByText("Cash: EUR 1000.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy answer" }));
    expect(await navigator.clipboard.readText()).toBe("Cash: EUR 1000.");
  });

  it("does not pin a failure on one block when narration separates concurrent calls", async () => {
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createImmediateTransport([
          toolEvent(0, "query_cashflow", "started"),
          textEvent(1, "Checking the second account."),
          toolEvent(2, "query_cashflow", "started"),
          toolEvent(3, "query_cashflow", "failed"),
          toolEvent(4, "query_cashflow", "complete"),
          completionEvent(5),
        ])}
      />,
    );
    const user = userEvent.setup();

    await askQuestion(user);
    const toggles = await screen.findAllByRole("button", { name: /Used 1 evidence tool/ });
    expect(toggles).toHaveLength(2);
    for (const toggle of toggles) {
      expect(toggle).toHaveTextContent("results unclear");
      expect(toggle).not.toHaveTextContent("failed");
      await user.click(toggle);
    }
    expect(
      screen.getAllByText(
        "2 calls in this answer: 1 complete, 1 failed. Results cannot be matched to individual calls.",
      ),
    ).toHaveLength(2);
  });

  it("copies the answer without the question or tool steps", async () => {
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createImmediateTransport([
          textEvent(0, "First part."),
          toolEvent(1, "query_net_worth", "complete"),
          textEvent(2, "Second part."),
          completionEvent(3),
        ])}
      />,
    );
    const user = userEvent.setup();

    await askQuestion(user);
    await user.click(await screen.findByRole("button", { name: "Copy answer" }));

    expect(await navigator.clipboard.readText()).toBe("First part.\n\nSecond part.");
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  it("sends with Enter, keeps Shift+Enter as a newline and ignores IME composition", async () => {
    const requests: string[] = [];
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createIdleTransport((request) => requests.push(request.question))}
      />,
    );
    const user = userEvent.setup();

    await user.type(composer(), "Line one");
    fireEvent.keyDown(composer(), { key: "Enter", shiftKey: true });
    fireEvent.keyDown(composer(), { key: "Enter", isComposing: true });
    expect(requests).toEqual([]);

    fireEvent.keyDown(composer(), { key: "Enter" });
    expect(requests).toEqual(["Line one"]);
    expect(composer()).toHaveValue("");
  });

  it("keeps keyboard focus in the composer when Send and Stop swap", async () => {
    render(<AskPengePage authState="linked" modelAvailable transport={createIdleTransport()} />);
    const user = userEvent.setup();

    await user.type(composer(), QUESTION);
    await user.tab();
    expect(screen.getByRole("button", { name: "Send" })).toHaveFocus();
    await user.keyboard("{Enter}");

    const stop = await screen.findByRole("button", { name: "Stop" });
    expect(stop).toHaveFocus();
    await user.keyboard("{Enter}");

    expect(await screen.findByText(/Answer cancelled/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(composer()).toHaveFocus();
  });

  it("moves keyboard focus to the composer after Retry starts a new turn", async () => {
    const { unmount } = render(
      <AskPengePage authState="linked" modelAvailable transport={createIdleTransport()} />,
    );
    const user = userEvent.setup();
    await askQuestion(user);
    await user.click(screen.getByRole("button", { name: "Stop" }));
    const retryWhileIdle = await screen.findByRole("button", { name: "Retry" });
    act(() => retryWhileIdle.focus());
    await user.keyboard("{Enter}");
    // The retried answer keeps streaming, so the enabled Stop button takes focus.
    expect(await screen.findByRole("button", { name: "Stop" })).toHaveFocus();
    unmount();

    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createImmediateTransport([textEvent(0, "Done."), completionEvent(1)])}
      />,
    );
    await askQuestion(user);
    const retry = await screen.findByRole("button", { name: "Retry" });
    act(() => retry.focus());
    await user.keyboard("{Enter}");
    // The retried answer completes at once, so Send is disabled and the message box takes focus.
    await screen.findByRole("button", { name: "Retry" });
    expect(composer()).toHaveFocus();
  });

  it("does not let a completed stop clean up a retried session", async () => {
    let resolveFirstStop: (() => void) | undefined;
    const firstUnsubscribe = vi.fn();
    const secondUnsubscribe = vi.fn();
    const firstClose = vi.fn();
    const secondClose = vi.fn();
    let starts = 0;
    const transport: AskTransport = {
      start() {
        starts += 1;
        const isFirst = starts === 1;
        return {
          stop: isFirst
            ? () =>
                new Promise<void>((resolve) => {
                  resolveFirstStop = resolve;
                })
            : async () => undefined,
          close: isFirst ? firstClose : secondClose,
          subscribe: () => (isFirst ? firstUnsubscribe : secondUnsubscribe),
        };
      },
    };
    render(<AskPengePage authState="linked" modelAvailable transport={transport} />);
    const user = userEvent.setup();

    await askQuestion(user);
    await user.click(screen.getByRole("button", { name: "Stop" }));
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(starts).toBe(2);

    await act(async () => {
      resolveFirstStop?.();
      await Promise.resolve();
    });

    expect(firstClose).toHaveBeenCalledOnce();
    expect(firstUnsubscribe).toHaveBeenCalledOnce();
    expect(secondClose).not.toHaveBeenCalled();
    expect(secondUnsubscribe).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
    expect(screen.getAllByText(QUESTION)).toHaveLength(1);
  });

  it("ignores a stale stop failure after a newer attempt starts", async () => {
    let rejectFirstStop: ((error: Error) => void) | undefined;
    let starts = 0;
    const transport: AskTransport = {
      start() {
        starts += 1;
        const isFirst = starts === 1;
        return {
          stop: isFirst
            ? () =>
                new Promise<void>((_resolve, reject) => {
                  rejectFirstStop = reject;
                })
            : async () => undefined,
          close: () => undefined,
          subscribe: () => () => undefined,
        };
      },
    };
    render(<AskPengePage authState="linked" modelAvailable transport={transport} />);
    const user = userEvent.setup();

    await askQuestion(user);
    await user.click(screen.getByRole("button", { name: "Stop" }));
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await act(async () => {
      rejectFirstStop?.(new Error("synthetic stop failure"));
      await Promise.resolve();
    });
    expect(screen.queryByText(/could not confirm cancellation/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
  });

  it("reports an unconfirmed stop without mislabeling the stream and allows reconnecting", async () => {
    let starts = 0;
    const transport: AskTransport = {
      start() {
        starts += 1;
        return {
          stop: async () => {
            throw new Error("synthetic stop failure");
          },
          close: () => undefined,
          subscribe: () => () => undefined,
        };
      },
    };
    render(<AskPengePage authState="linked" modelAvailable transport={transport} />);
    const user = userEvent.setup();

    await askQuestion(user);
    await user.click(screen.getByRole("button", { name: "Stop" }));

    expect(await screen.findByText("Cancellation could not be confirmed")).toBeInTheDocument();
    expect(screen.getByText(/server could not confirm cancellation/i)).toBeInTheDocument();
    expect(screen.queryByText("Unsupported answer stream")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(starts).toBe(2);
    expect(screen.queryByText("Cancellation could not be confirmed")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
  });

  it.each([
    ["hydrafusion_unavailable", "Retry"],
    ["session_interrupted", "Reconnect"],
  ] as const)("reuses the submitted question after %s", async (code, recoveryAction) => {
    const requests: string[] = [];
    const transport: AskTransport = {
      start(request) {
        requests.push(request.question);
        const firstAttempt = requests.length === 1;
        return {
          stop: async () => undefined,
          close: () => undefined,
          subscribe: (callback) => {
            if (firstAttempt) {
              callback({
                ...envelope(0),
                type: "error",
                id: `error-${code}`,
                code,
                message: `Synthetic ${code} recovery.`,
                retryable: code === "session_interrupted",
              });
            }
            return () => undefined;
          },
        };
      },
    };
    render(<AskPengePage authState="linked" modelAvailable transport={transport} />);
    const user = userEvent.setup();

    await askQuestion(user, "Synthetic submitted question");
    await user.type(composer(), "A different draft");
    await user.click(screen.getByRole("button", { name: recoveryAction }));

    expect(requests).toEqual(["Synthetic submitted question", "Synthetic submitted question"]);
    expect(composer()).toHaveValue("A different draft");
    expect(screen.getAllByText("Synthetic submitted question")).toHaveLength(1);
  });

  it("blocks keyboard submissions while a session is streaming", async () => {
    const requests: string[] = [];
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createIdleTransport((request) => requests.push(request.question))}
      />,
    );
    const user = userEvent.setup();

    await askQuestion(user);
    await user.type(composer(), "Second question");
    fireEvent.keyDown(composer(), { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(composer(), { key: "Enter", metaKey: true });
    fireEvent.keyDown(composer(), { key: "Enter" });

    expect(requests).toEqual([QUESTION]);
    expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send" })).not.toBeInTheDocument();
    expect(screen.getByText("Penge is working…")).toBeInTheDocument();
  });

  it("starts a fresh transcript with New chat and stops the active session", async () => {
    const stop = vi.fn(async () => undefined);
    let starts = 0;
    const transport: AskTransport = {
      start() {
        starts += 1;
        return { stop, close: () => undefined, subscribe: () => () => undefined };
      },
    };
    render(<AskPengePage authState="linked" modelAvailable transport={transport} />);
    const user = userEvent.setup();

    expect(screen.queryByRole("button", { name: "New chat" })).not.toBeInTheDocument();
    await askQuestion(user);
    await user.click(screen.getByRole("button", { name: "New chat" }));

    expect(stop).toHaveBeenCalledOnce();
    expect(screen.queryByRole("list", { name: "Conversation transcript" })).not.toBeInTheDocument();
    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "New chat" })).not.toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(composer()).toHaveFocus();

    await askQuestion(user, "Another question");
    expect(starts).toBe(2);
  });

  it("keeps earlier turns above a new question", async () => {
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createImmediateTransport([
          textEvent(0, "Synthetic answer."),
          completionEvent(1),
        ])}
      />,
    );
    const user = userEvent.setup();

    await askQuestion(user, "First question");
    await within(screen.getByRole("list", { name: "Conversation transcript" })).findByText(
      "Synthetic answer.",
    );
    await askQuestion(user, "Second question");

    const transcript = screen.getByRole("list", { name: "Conversation transcript" });
    expect(
      within(transcript)
        .getAllByText(/question$/)
        .map((node) => node.textContent),
    ).toEqual(["First question", "Second question"]);
    // Only the latest answer can be retried.
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
  });

  it("latches protocol failure so later events cannot modify the answer", async () => {
    const transport: AskTransport = {
      start() {
        return {
          stop: async () => undefined,
          close: () => undefined,
          subscribe: (callback) => {
            callback(textEvent(1, "Out of order."));
            callback(textEvent(0, "Must not render."));
            callback(completionEvent(1, { summary: "Synthetic completion after failure." }));
            return () => undefined;
          },
        };
      },
    };
    render(<AskPengePage authState="linked" modelAvailable transport={transport} />);

    await startInjectedStream();
    expect(await screen.findByText("Unsupported answer stream")).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(screen.queryByText(/Must not render/)).not.toBeInTheDocument();
    expect(screen.queryByText("Synthetic completion after failure.")).not.toBeInTheDocument();
  });

  it("does not present a rejected completion as successful", async () => {
    const transport: AskTransport = {
      start() {
        return {
          stop: async () => undefined,
          close: () => undefined,
          subscribe: (callback) => {
            callback(textEvent(0, "Validated partial answer."));
            callback(
              completionEvent(1, {
                summary: "Synthetic answer complete.",
                assumptions: ["Synthetic completion assumption."],
              }),
            );
            callback(textEvent(2, "Invalid extra text."));
            return () => undefined;
          },
        };
      },
    };
    render(<AskPengePage authState="linked" modelAvailable transport={transport} />);

    await startInjectedStream();
    expect(screen.getByText("Unsupported answer stream")).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Conversation transcript" })).toHaveTextContent(
      "Validated partial answer.",
    );
    expect(screen.getByText("Answer incomplete")).toBeInTheDocument();
    expect(screen.queryByText("Synthetic answer complete.")).not.toBeInTheDocument();
    expect(screen.queryByText("Synthetic completion assumption.")).not.toBeInTheDocument();
    expect(screen.queryByText("Answer ready")).not.toBeInTheDocument();
    expect(screen.queryByText("Invalid extra text.")).not.toBeInTheDocument();
  });

  it("requests an authoritative status refresh when authorization expires", async () => {
    const onAuthExpired = vi.fn();
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        onAuthExpired={onAuthExpired}
        transport={createImmediateTransport([
          {
            ...envelope(0),
            type: "error",
            id: "expired",
            code: "auth_expired",
            message: "Synthetic expired authorization.",
            retryable: false,
          },
        ])}
      />,
    );

    await startInjectedStream();
    expect(await screen.findByText("Sign-in expired")).toBeInTheDocument();
    expect(onAuthExpired).toHaveBeenCalledOnce();
  });

  it("summarises sources and flags the ones that need attention", async () => {
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createImmediateTransport([
          {
            ...envelope(0),
            type: "evidence",
            id: "fresh-full",
            title: "Fresh full source",
            source: "Synthetic Penge source",
            coverage: "full",
            freshness: "fresh",
            currency: "EUR",
            summary: "Synthetic fresh evidence.",
          },
          {
            ...envelope(1),
            type: "evidence",
            id: "stale-full",
            title: "Stale full source",
            source: "Synthetic Penge source",
            coverage: "full",
            freshness: "stale",
            currency: "DKK",
            summary: "Synthetic stale evidence.",
          },
          completionEvent(2),
        ])}
      />,
    );
    const user = userEvent.setup();

    await askQuestion(user);
    const toggle = screen.getByRole("button", { name: /2 sources/ });
    expect(toggle).toHaveAccessibleName(/1 needs attention/);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Fresh full source")).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const sources = screen.getByRole("list", { name: "Answer sources" });
    expect(within(sources).getByText("Fresh full source")).toBeInTheDocument();
    expect(within(sources).getByText("Stale full source")).toBeInTheDocument();
    expect(within(sources).getByText("stale")).toBeInTheDocument();
  });

  it("reports sources that are all fresh with full coverage", async () => {
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createImmediateTransport([
          {
            ...envelope(0),
            type: "evidence",
            id: "only-source",
            title: "Only source",
            source: "Synthetic Penge source",
            coverage: "full",
            freshness: "fresh",
            currency: "EUR",
            summary: "Synthetic fresh evidence.",
          },
          completionEvent(1),
        ])}
      />,
    );

    await startInjectedStream();
    expect(screen.getByRole("button", { name: /1 source/ })).toHaveAccessibleName(
      /all fresh, full coverage/,
    );
    expect(screen.queryByText(/needs? attention/)).not.toBeInTheDocument();
  });

  it("surfaces exact-model failures without inventing a complete answer", async () => {
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createTransport([
          {
            ...envelope(0),
            type: "error",
            id: "error-1",
            code: "hydrafusion_unavailable",
            message: "Synthetic model-unavailable detail.",
            retryable: false,
          },
        ])}
      />,
    );

    await startInjectedStream();
    await waitFor(() =>
      expect(screen.getByText("Ask Penge is unavailable right now")).toBeInTheDocument(),
    );
    expect(screen.getByText("Synthetic model-unavailable detail.")).toBeInTheDocument();
    expect(screen.getByRole("log", { name: "Answer updates" })).toHaveTextContent(/^$/);
  });

  it("rejects unknown protocol versions and extra event fields", () => {
    expect(() =>
      askStreamEventSchema.parse({
        ...envelope(0),
        version: "2.0",
        type: "text",
        id: "bad",
        stream: "answer",
        delta: "Synthetic",
        source: "assistant",
      }),
    ).toThrow();

    expect(() =>
      askStreamEventSchema.parse({
        ...envelope(0),
        type: "text",
        id: "bad-extra-field",
        stream: "answer",
        delta: "Synthetic answer",
        source: "assistant",
        rawToolJson: { secret: true },
      }),
    ).toThrow();
  });

  it("stops and unsubscribes when a malformed runtime event crosses the adapter", async () => {
    let stopped = false;
    let unsubscribed = false;
    const transport: AskTransport = {
      start() {
        return {
          stop: async () => {
            stopped = true;
          },
          close: () => {
            stopped = true;
          },
          subscribe: (callback) => {
            callback({ type: "text", version: "2.0" });
            return () => {
              unsubscribed = true;
            };
          },
        };
      },
    };
    render(<AskPengePage authState="linked" modelAvailable transport={transport} />);

    await startInjectedStream();
    expect(await screen.findByText("Unsupported answer stream")).toBeInTheDocument();
    await waitFor(() => expect(unsubscribed).toBe(true));
    expect(stopped).toBe(true);
  });

  it("renders typed assumptions and limits next to a finished answer", async () => {
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createImmediateTransport([
          textEvent(0, "Synthetic answer."),
          completionEvent(1, {
            coverage: "partial",
            assumptions: ["Synthetic timestamps are treated as current."],
          }),
        ])}
      />,
    );

    await startInjectedStream();
    const assumptions = await screen.findByRole("region", { name: "Assumptions and limits" });
    expect(
      within(assumptions).getByText(/Synthetic timestamps are treated as current/),
    ).toBeVisible();
  });

  it("offers reconnect after an interrupted injected session", async () => {
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createTransport([
          {
            ...envelope(0),
            type: "error",
            id: "error-disconnected",
            code: "session_interrupted",
            message: "The bounded session disconnected.",
            retryable: true,
          },
        ])}
      />,
    );

    await startInjectedStream();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Reconnect" })).toBeInTheDocument(),
    );
    expect(
      screen.getByText(/connection interrupted\. reconnect to try again\./i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/no transcript was persisted/i)).not.toBeInTheDocument();
    expect(screen.getByText("Answer interrupted")).toBeInTheDocument();
    expect(screen.queryByText("Answer ready")).not.toBeInTheDocument();
  });

  it("only enables Reconnect while the backend and linked account are ready", async () => {
    const transport = createImmediateTransport([
      {
        ...envelope(0),
        type: "error",
        id: "interrupted",
        code: "session_interrupted",
        message: "Synthetic connection interruption.",
        retryable: true,
      },
    ]);
    const start = vi.spyOn(transport, "start");
    const props = { transport, authState: "linked" as const, modelAvailable: true };
    const { rerender } = render(<AskPengePage {...props} />);
    await startInjectedStream();
    const reconnect = screen.getByRole("button", { name: "Reconnect" });
    expect(reconnect).toBeEnabled();

    rerender(<AskPengePage {...props} serviceState="loading" />);
    expect(reconnect).toBeDisabled();
    rerender(<AskPengePage {...props} authState="expired" />);
    expect(reconnect).toBeDisabled();
    fireEvent.click(reconnect);
    expect(start).toHaveBeenCalledOnce();

    rerender(<AskPengePage {...props} />);
    expect(reconnect).toBeEnabled();
    await userEvent.click(reconnect);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["auth_expired", "Sign-in expired"],
    ["rate_limit", "Chat limit reached"],
    ["data_missing", "Required source data is missing"],
    ["missing_fx", "EUR/DKK FX evidence is missing"],
    ["tool_timeout", "Evidence lookup timed out"],
  ] as const)("renders the %s recovery state", async (code, title) => {
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createImmediateTransport([
          {
            ...envelope(0),
            type: "error",
            id: `error-${code}`,
            code,
            message: `Synthetic ${code} recovery message.`,
            retryable: true,
          },
        ])}
      />,
    );

    await startInjectedStream();
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getByText(`Synthetic ${code} recovery message.`)).toBeInTheDocument();
  });

  it("flushes buffered text and releases the timer on protocol errors", () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
    try {
      const transport: AskTransport = {
        start() {
          return {
            stop: async () => undefined,
            close: () => undefined,
            subscribe: (callback) => {
              callback(textEvent(0, "Validated partial."));
              callback({ type: "text", version: "2.0" });
              return () => undefined;
            },
          };
        },
      };
      render(<AskPengePage authState="linked" modelAvailable transport={transport} />);
      askQuestionSync();
      expect(screen.getByText("Unsupported answer stream")).toBeInTheDocument();
      expect(screen.getByRole("list", { name: "Conversation transcript" })).toHaveTextContent(
        "Validated partial.",
      );
      const bufferTimerIndex = setTimeoutSpy.mock.calls.findIndex(([, delay]) => delay === 120);
      expect(bufferTimerIndex).toBeGreaterThanOrEqual(0);
      const bufferTimer = setTimeoutSpy.mock.results[bufferTimerIndex]?.value;
      expect(bufferTimer).toBeDefined();
      expect(clearTimeoutSpy).toHaveBeenCalledWith(bufferTimer);
    } finally {
      setTimeoutSpy.mockRestore();
      clearTimeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("presents cancelled completions with non-success severity", async () => {
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createImmediateTransport([
          completionEvent(0, {
            summary: "Synthetic answer stopped early.",
            coverage: "partial",
            finishReason: "cancelled",
          }),
        ])}
      />,
    );

    await startInjectedStream();
    const summary = await screen.findByText("Synthetic answer stopped early.");
    expect(summary).toHaveAttribute("data-severity", "warning");
    expect(screen.getByText("Answer stopped")).toBeInTheDocument();
    expect(screen.queryByText("Answer ready")).not.toBeInTheDocument();
  });

  it.each([
    ["partial", "fresh", "warning", "Answer needs review"],
    ["full", "stale", "warning", "Answer needs review"],
    ["full", "fresh", "success", "Answer ready"],
  ] as const)(
    "styles a %s/%s completed answer according to its evidence quality",
    async (coverage, freshness, severity, statusLabel) => {
      render(
        <AskPengePage
          authState="linked"
          modelAvailable
          transport={createImmediateTransport([
            completionEvent(0, { summary: "Synthetic completed answer.", coverage, freshness }),
          ])}
        />,
      );

      await startInjectedStream();
      expect(await screen.findByText("Synthetic completed answer.")).toHaveAttribute(
        "data-severity",
        severity,
      );
      expect(screen.getByText(statusLabel)).toBeInTheDocument();
    },
  );

  it("buffers answer announcements and flushes them when cancelled", async () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
    try {
      const { unmount } = render(
        <AskPengePage
          authState="linked"
          modelAvailable
          transport={createImmediateTransport([textEvent(0, "Buffered "), textEvent(1, "answer.")])}
        />,
      );
      askQuestionSync();
      const bufferTimerIndex = setTimeoutSpy.mock.calls.findIndex(([, delay]) => delay === 120);
      expect(bufferTimerIndex).toBeGreaterThanOrEqual(0);
      const bufferTimer = setTimeoutSpy.mock.results[bufferTimerIndex]?.value;
      expect(bufferTimer).toBeDefined();
      expect(screen.getByRole("log", { name: "Answer updates" })).toHaveTextContent(/^$/);
      act(() => vi.advanceTimersByTime(119));
      expect(screen.getByRole("log", { name: "Answer updates" })).toHaveTextContent(/^$/);

      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      expect(screen.getByRole("log", { name: "Answer updates" })).toHaveTextContent(
        "Buffered answer.",
      );
      expect(clearTimeoutSpy).toHaveBeenCalledWith(bufferTimer);
      unmount();

      const pending = render(
        <AskPengePage
          authState="linked"
          modelAvailable
          transport={createImmediateTransport([textEvent(0, "Unmount flush.")])}
        />,
      );
      setTimeoutSpy.mockClear();
      clearTimeoutSpy.mockClear();
      askQuestionSync();
      const pendingTimerIndex = setTimeoutSpy.mock.calls.findIndex(([, delay]) => delay === 120);
      expect(pendingTimerIndex).toBeGreaterThanOrEqual(0);
      const pendingTimer = setTimeoutSpy.mock.results[pendingTimerIndex]?.value;
      expect(pendingTimer).toBeDefined();
      pending.unmount();
      expect(clearTimeoutSpy).toHaveBeenCalledWith(pendingTimer);
    } finally {
      setTimeoutSpy.mockRestore();
      clearTimeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("announces only each new timed chunk while the transcript accumulates", () => {
    vi.useFakeTimers();
    try {
      let emit: (event: AskStreamEvent) => void = () => undefined;
      const transport: AskTransport = {
        start: () => ({
          stop: async () => undefined,
          close: () => undefined,
          subscribe: (listener) => {
            emit = listener;
            return () => undefined;
          },
        }),
      };
      render(<AskPengePage authState="linked" modelAvailable transport={transport} />);
      const log = screen.getByRole("log", { name: "Answer updates" });
      expect(log).toHaveTextContent(/^$/);
      expect(log).toHaveAttribute("aria-live", "polite");
      expect(log).toHaveAttribute("aria-relevant", "additions");
      askQuestionSync();
      const transcript = screen.getByRole("list", { name: "Conversation transcript" });
      expect(transcript).not.toHaveAttribute("aria-live");

      const flush = (sequence: number, delta: string): void => {
        act(() => {
          emit(textEvent(sequence, delta));
          vi.advanceTimersByTime(120);
        });
      };
      flush(0, "First paragraph.");
      const firstAddition = log.firstChild;
      expect(log).toHaveTextContent(/^First paragraph\.$/);

      flush(1, " Second paragraph.");
      expect(screen.getByRole("log", { name: "Answer updates" })).toBe(log);
      expect(log).toHaveTextContent(/^Second paragraph\.$/);
      expect(log.firstChild).not.toBe(firstAddition);
      expect(transcript).toHaveTextContent("First paragraph. Second paragraph.");

      const secondAddition = log.firstChild;
      flush(2, " Second paragraph.");
      expect(log.firstChild).not.toBe(secondAddition);
      expect(log).toHaveTextContent(/^Second paragraph\.$/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("announces each answer outcome in a persistent status region", async () => {
    let emit: (event: AskStreamEvent) => void = () => undefined;
    const transport: AskTransport = {
      start: () => ({
        stop: async () => undefined,
        close: () => undefined,
        subscribe: (listener) => {
          emit = listener;
          return () => undefined;
        },
      }),
    };
    render(<AskPengePage authState="linked" modelAvailable transport={transport} />);
    const status = screen.getByRole("status", { name: "Answer status" });
    expect(status).toHaveTextContent(/^$/);
    const user = userEvent.setup();

    await askQuestion(user);
    expect(status).toHaveTextContent(/^$/);
    act(() =>
      emit(completionEvent(0, { coverage: "partial", summary: "Two sources are partial." })),
    );
    expect(status).toHaveTextContent(/^Answer needs review\. Two sources are partial\.$/);

    // An identical outcome for the next question replaces the node, so it is announced again.
    const first = status.firstChild;
    await askQuestion(user, "Another question");
    expect(status).toHaveTextContent(/^$/);
    act(() =>
      emit(completionEvent(0, { coverage: "partial", summary: "Two sources are partial." })),
    );
    expect(status.firstChild).not.toBe(first);
    expect(status).toHaveTextContent(/^Answer needs review\. Two sources are partial\.$/);

    await askQuestion(user, "Third question");
    act(() =>
      emit({
        ...envelope(0),
        type: "error",
        id: "error-0",
        code: "rate_limit",
        message: "Synthetic limit.",
        retryable: true,
      }),
    );
    expect(status).toHaveTextContent(/^Answer incomplete\. Chat limit reached\.$/);
  });

  it("flushes buffered text before terminal completion", async () => {
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={createImmediateTransport([textEvent(0, "Terminal answer."), completionEvent(1)])}
      />,
    );

    await startInjectedStream();
    expect(screen.getByRole("log", { name: "Answer updates" })).toHaveTextContent(
      "Terminal answer.",
    );
    expect(screen.getByRole("list", { name: "Conversation transcript" })).toHaveTextContent(
      "Terminal answer.",
    );
  });

  it("fails closed without starting transport or simulating GitHub linkage", () => {
    const start = vi.fn((_request: AskRequest) =>
      createIdleTransport().start({ question: "x", language: "en" }),
    );
    const transport: AskTransport = { start };

    render(<AskPengePage transport={transport} />);

    expect(start).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(screen.getByText("Sign-in is not set up on the server.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Sign (in|out)/ })).not.toBeInTheDocument();
    expect(screen.queryByText("EUR + DKK evidence")).not.toBeInTheDocument();
    expect(screen.queryByText(/DKK 1\.42M/)).not.toBeInTheDocument();
  });

  it("keeps Send disabled for an empty draft and while asking is unavailable", async () => {
    const { rerender } = render(
      <AskPengePage authState="linked" modelAvailable transport={createIdleTransport()} />,
    );
    const user = userEvent.setup();

    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await user.type(composer(), "   ");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    await user.type(composer(), "Synthetic question");
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();

    rerender(<AskPengePage authState="linked" transport={createIdleTransport()} />);
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(composer()).toHaveValue("   Synthetic question");
  });

  it("never sends a browser-selected member identity", async () => {
    let request: AskRequest | undefined;
    const transport: AskTransport = {
      start(nextRequest) {
        request = nextRequest;
        return createTransport([]).start(nextRequest);
      },
    };
    render(<AskPengePage authState="linked" modelAvailable transport={transport} />);

    await askQuestion(userEvent.setup(), "  Which balances need review?  ");

    expect(request).toEqual({ question: "Which balances need review?", language: "en" });
    expect(request).not.toHaveProperty("memberId");
  });

  it("shows the chat in German and asks for German answers", async () => {
    await i18n.changeLanguage("de");
    let request: AskRequest | undefined;
    const events = createImmediateTransport([
      toolEvent(0, "query_cashflow", "started"),
      toolEvent(1, "query_cashflow", "started"),
      toolEvent(2, "query_cashflow", "failed"),
      toolEvent(3, "query_cashflow", "complete"),
      completionEvent(4),
    ]);
    const transport: AskTransport = {
      start(nextRequest) {
        request = nextRequest;
        return events.start(nextRequest);
      },
    };
    render(<AskPengePage authState="linked" modelAvailable transport={transport} />);

    expect(
      screen.getByText(
        "Gespräche werden für dein Konto gespeichert und als Kontext für Rückfragen genutzt.",
      ),
    ).toBeInTheDocument();
    const user = userEvent.setup();
    await user.type(screen.getByRole("textbox", { name: "Frag Penge" }), QUESTION);
    await user.click(screen.getByRole("button", { name: "Senden" }));

    expect(request).toEqual({ question: QUESTION, language: "de" });
    await user.click(await screen.findByRole("button", { name: /2 Belegabfragen ausgeführt/ }));
    expect(screen.getByText("Einnahmen und Ausgaben abfragen ×2")).toBeVisible();
    expect(screen.getByText("2 Aufrufe: 1 fertig, 1 fehlgeschlagen")).toBeVisible();
    expect(screen.getByText("teilweise fehlgeschlagen")).toBeVisible();
  });

  it("shows clickable starter questions on an empty chat and submits the chosen question", async () => {
    let started: AskRequest | null = null;
    const events = createImmediateTransport([
      textEvent(0, "Net worth answer."),
      completionEvent(1),
    ]);
    const transport: AskTransport = {
      start(request) {
        started = request;
        return events.start(request);
      },
    };
    const user = userEvent.setup();
    render(<AskPengePage authState="linked" modelAvailable transport={transport} />);

    const group = screen.getByRole("group", { name: "Suggested questions" });
    const buttons = within(group).getAllByRole("button");
    expect(buttons).toHaveLength(6);

    await user.click(within(group).getByRole("button", { name: /Net worth this year/i }));
    expect(started).toEqual({
      question:
        "How has our household net worth changed this year in EUR and DKK, and which accounts drove the change?",
      language: "en",
    });
    expect(screen.queryByRole("group", { name: "Suggested questions" })).not.toBeInTheDocument();
    const transcript = screen.getByRole("list", { name: "Conversation transcript" });
    expect(await within(transcript).findByText("Net worth answer.")).toBeInTheDocument();
  });

  it("disables starter questions while asking is unavailable", () => {
    render(<AskPengePage authState="not-linked" modelAvailable={false} />);
    const group = screen.getByRole("group", { name: "Suggested questions" });
    for (const button of within(group).getAllByRole("button")) {
      expect(button).toBeDisabled();
    }
  });

  it("loads saved conversations from History and sends conversationId on follow-ups", async () => {
    const convId = "11111111-1111-4111-8111-111111111111";
    const requests: AskRequest[] = [];
    const events = createImmediateTransport([
      textEvent(0, "Follow-up answer."),
      completionEvent(1),
    ]);
    const transport: AskTransport = {
      start(request) {
        requests.push(request);
        return events.start(request);
      },
    };
    const onListConversations = vi.fn().mockResolvedValue([
      {
        id: convId,
        actorId: "local-owner",
        title: "FIRE age-60 check",
        createdAt: "2026-12-30T10:00:00.000Z",
        updatedAt: "2026-12-30T10:05:00.000Z",
        messageCount: 2,
      },
    ]);
    const onLoadConversation = vi.fn().mockResolvedValue({
      id: convId,
      actorId: "local-owner",
      title: "FIRE age-60 check",
      createdAt: "2026-12-30T10:00:00.000Z",
      updatedAt: "2026-12-30T10:05:00.000Z",
      messages: [
        {
          id: "m1",
          conversationId: convId,
          actorId: "local-owner",
          sequence: 0,
          role: "user" as const,
          content: "Can we retire at 60?",
          status: "complete" as const,
          tools: [],
          evidence: [],
          assumptions: [],
          createdAt: "2026-12-30T10:00:00.000Z",
        },
        {
          id: "m2",
          conversationId: convId,
          actorId: "local-owner",
          sequence: 1,
          role: "assistant" as const,
          content: "Yes, with a liquid bridge.",
          status: "complete" as const,
          tools: [],
          evidence: [],
          assumptions: [],
          createdAt: "2026-12-30T10:05:00.000Z",
        },
      ],
    });
    const onDeleteConversation = vi.fn().mockResolvedValue(undefined);

    const user = userEvent.setup();
    render(
      <AskPengePage
        authState="linked"
        modelAvailable
        transport={transport}
        onListConversations={onListConversations}
        onLoadConversation={onLoadConversation}
        onDeleteConversation={onDeleteConversation}
      />,
    );

    await user.click(screen.getByRole("button", { name: "History" }));
    expect(await screen.findByText("FIRE age-60 check")).toBeInTheDocument();
    await user.click(screen.getByText("FIRE age-60 check"));

    const transcript = await screen.findByRole("list", { name: "Conversation transcript" });
    expect(within(transcript).getByText("Can we retire at 60?")).toBeInTheDocument();
    expect(within(transcript).getByText("Yes, with a liquid bridge.")).toBeInTheDocument();

    await askQuestion(user, "What about the emergency fund?");
    expect(requests[0]).toEqual({
      question: "What about the emergency fund?",
      language: "en",
      conversationId: convId,
    });
  });

  it("rejects gaps, cross-session events, and events after a terminal event", () => {
    const text = {
      ...envelope(0),
      type: "text" as const,
      id: "text-ordered",
      stream: "answer" as const,
      delta: "Synthetic answer",
      source: "assistant" as const,
    };
    const gap = createAskStreamValidator();
    expect(gap(text)).toEqual(text);
    expect(() => gap({ ...text, id: "gap", sequence: 2 })).toThrow(/sequence 1/i);

    const crossSession = createAskStreamValidator();
    crossSession(text);
    expect(() =>
      crossSession({ ...text, id: "cross-session", sequence: 1, sessionId: "other-session" }),
    ).toThrow(/different session/i);

    const terminal = createAskStreamValidator();
    terminal({
      ...envelope(0),
      type: "completion",
      id: "complete",
      summary: "Done",
      coverage: "full",
      freshness: "fresh",
      finishReason: "completed",
      assumptions: [],
    });
    expect(() => terminal({ ...text, sequence: 1 })).toThrow(/after the stream terminated/i);
  });
});
