import { randomUUID } from "node:crypto";
import type { SessionEvent } from "@github/copilot-sdk";
import { describe, expect, it, vi } from "vitest";

import { TAX_LAW_RESEARCHER_AGENT } from "../src/agents.js";
import { loadConfig } from "../src/config.js";
import { buildSessionHooks, inspectWebInputForPii } from "../src/hooks.js";
import { LocalCopilotAuthFlow, LocalTokenService } from "../src/oauth.js";
import { buildContextualPrompt, ChatRuntime } from "../src/runtime.js";
import { buildSessionConfig, type CopilotRuntime } from "../src/sdk.js";
import { startChatServer } from "../src/server.js";
import { InMemoryChatStore } from "../src/store.js";
import { syntheticConfig } from "./helpers.js";

function localConfig(overrides: NodeJS.ProcessEnv = {}) {
  return {
    ...loadConfig({
      PENGE_CHAT_RUNTIME_MODE: "local",
      PENGE_DB_URL: "postgresql://penge:synthetic@127.0.0.1:5432/penge",
      PENGE_CHAT_PUBLIC_APP_ORIGIN: "https://penge.example.test",
      PENGE_CHAT_TRUST_LOCAL_PROXY_USER: "1",
      ...overrides,
    }),
    httpPort: 0,
  };
}

describe("PII hook, domain skills, and isolated web subagent", () => {
  it("blocks IBANs, CPRs, emails, and 8+ digit numbers in web queries while allowing public ISINs", async () => {
    expect(inspectWebInputForPii("DK Aktiesparekonto ceiling 2026 IE00BJ5JNY98 TER")).toEqual({
      sensitive: false,
    });
    expect(inspectWebInputForPii("DE44500105175407324931 balance").sensitive).toBe(true);
    expect(inspectWebInputForPii("lookup 010290-1234 tax").sensitive).toBe(true);
    expect(inspectWebInputForPii("owner@example.test holdings").sensitive).toBe(true);
    expect(inspectWebInputForPii("policy 12345678 payout").sensitive).toBe(true);

    const hooks = buildSessionHooks(localConfig());
    const pre = hooks.onPreToolUse!;
    expect(
      await pre(
        {
          sessionId: "s1",
          workingDirectory: "/srv/penge",
          timestamp: new Date(),
          toolName: "web_search",
          toolArgs: { query: "DK aktieindkomst threshold 2026" },
        },
        { sessionId: "s1" },
      ),
    ).toEqual({ permissionDecision: "allow" });

    expect(
      await pre(
        {
          sessionId: "s1",
          workingDirectory: "/srv/penge",
          timestamp: new Date(),
          toolName: "web_search",
          toolArgs: { query: "policy 98765432 tax rate" },
        },
        { sessionId: "s1" },
      ),
    ).toMatchObject({ permissionDecision: "deny" });

    expect(
      await pre(
        {
          sessionId: "s1",
          workingDirectory: "/srv/penge",
          timestamp: new Date(),
          toolName: "web_fetch",
          toolArgs: { url: "https://penge.example.test/api/net-worth" },
        },
        { sessionId: "s1" },
      ),
    ).toMatchObject({ permissionDecision: "deny" });
  });

  it("attaches domain skills, hooks, and isolated tax-law-researcher only in local mode", () => {
    const localSession = buildSessionConfig(localConfig(), "local-owner", "session-local");
    expect(localSession.hooks?.onPreToolUse).toBeTypeOf("function");
    expect(localSession.skillDirectories?.[0]).toMatch(/apps\/chat\/skills$/);
    expect(localSession.customAgents).toEqual([TAX_LAW_RESEARCHER_AGENT]);
    expect(TAX_LAW_RESEARCHER_AGENT.tools).toEqual(["web_search", "web_fetch"]);

    const isolatedSession = buildSessionConfig(
      syntheticConfig(),
      "actor-1",
      "session-iso",
      async () => ({ kind: "token", accessToken: "synthetic", expiresIn: 7_200 }),
    );
    expect(isolatedSession.hooks).toBeUndefined();
    expect(isolatedSession.skillDirectories).toBeUndefined();
    expect(isolatedSession.customAgents).toBeUndefined();
  });
});

describe("per-user persistent chat history and multi-turn context", () => {
  it("isolates conversations per proxy-authenticated user and carries context across turns", async () => {
    const receivedPrompts: string[] = [];
    const copilot: CopilotRuntime = {
      createRun: async ({ sink }) => ({
        send: async (prompt) => {
          receivedPrompts.push(prompt);
          const base = {
            id: randomUUID(),
            parentId: null,
            timestamp: new Date().toISOString(),
          };
          sink.onEvent({
            ...base,
            type: "assistant.message_delta",
            ephemeral: true,
            data: { messageId: "m1", deltaContent: `Reply #${receivedPrompts.length}` },
          } as SessionEvent);
          sink.onEvent({
            ...base,
            type: "session.idle",
            ephemeral: true,
            data: { aborted: false },
          });
        },
        abort: async () => undefined,
        close: async () => undefined,
      }),
    };

    const config = localConfig();
    const store = new InMemoryChatStore();
    const runtime = new ChatRuntime(config, copilot, new LocalTokenService(), store);
    const oauth = new LocalCopilotAuthFlow(config, async () => ({
      state: "linked",
      login: "synthetic-owner",
    }));
    const server = await startChatServer(config, { runtime, oauth });

    try {
      const aliceHeaders = {
        origin: "https://penge.example.test",
        "content-type": "application/json",
        "x-penge-local-user": "alice@example.test",
      };
      const bobHeaders = {
        origin: "https://penge.example.test",
        "content-type": "application/json",
        "x-penge-local-user": "bob@example.test",
      };

      const firstRes = await fetch(`${server.origin}/v1/chat`, {
        method: "POST",
        headers: aliceHeaders,
        body: JSON.stringify({ question: "What is our net worth?" }),
      });
      expect(firstRes.status).toBe(200);
      const conversationId = firstRes.headers.get("x-penge-chat-conversation-id");
      expect(conversationId).toBeTruthy();
      await firstRes.text();

      await vi.waitFor(async () => {
        const listRes = await fetch(`${server.origin}/v1/conversations`, {
          headers: { "x-penge-local-user": "alice@example.test" },
        });
        const body = (await listRes.json()) as { conversations: Array<{ messageCount: number }> };
        expect(body.conversations[0]?.messageCount).toBe(2);
      });

      // Follow-up in the same conversation passes prior history as context.
      const secondRes = await fetch(`${server.origin}/v1/chat`, {
        method: "POST",
        headers: aliceHeaders,
        body: JSON.stringify({
          question: "And how much of that is liquid cash?",
          conversationId,
        }),
      });
      expect(secondRes.status).toBe(200);
      await secondRes.text();

      expect(receivedPrompts[0]).toBe("What is our net worth?");
      expect(receivedPrompts[1]).toContain("<conversation_history>");
      expect(receivedPrompts[1]).toContain("User: What is our net worth?");
      expect(receivedPrompts[1]).toContain("Assistant: Reply #1");
      expect(receivedPrompts[1]).toContain("And how much of that is liquid cash?");

      // Bob cannot see or read Alice's conversations.
      const bobList = (await (
        await fetch(`${server.origin}/v1/conversations`, {
          headers: { "x-penge-local-user": "bob@example.test" },
        })
      ).json()) as { conversations: unknown[] };
      expect(bobList.conversations).toEqual([]);

      const bobGet = await fetch(`${server.origin}/v1/conversations/${conversationId}`, {
        headers: { "x-penge-local-user": "bob@example.test" },
      });
      expect(bobGet.status).toBe(404);

      // Alice can rename and delete her conversation.
      const renameRes = await fetch(`${server.origin}/v1/conversations/${conversationId}`, {
        method: "PATCH",
        headers: aliceHeaders,
        body: JSON.stringify({ title: "Net worth & liquidity" }),
      });
      expect(renameRes.status).toBe(200);
      expect(
        ((await renameRes.json()) as { conversation: { title: string } }).conversation.title,
      ).toBe("Net worth & liquidity");

      const delRes = await fetch(`${server.origin}/v1/conversations/${conversationId}`, {
        method: "DELETE",
        headers: {
          origin: "https://penge.example.test",
          "x-penge-local-user": "alice@example.test",
        },
      });
      expect(delRes.status).toBe(200);

      const afterDelete = await fetch(`${server.origin}/v1/conversations/${conversationId}`, {
        headers: { "x-penge-local-user": "alice@example.test" },
      });
      expect(afterDelete.status).toBe(404);
      expect(bobHeaders).toBeDefined();
    } finally {
      await server.close();
    }
  });

  it("returns the raw question unchanged when history is empty", () => {
    expect(buildContextualPrompt([], "Simple question")).toBe("Simple question");
  });
});
