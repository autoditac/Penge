import { randomUUID } from "node:crypto";
import { ToolSet, type SessionEvent } from "@github/copilot-sdk";
import { describe, expect, it, vi } from "vitest";

import { loadConfig } from "../src/config.js";
import { ChatRuntime } from "../src/runtime.js";
import { buildSessionConfig, type CopilotRuntime } from "../src/sdk.js";
import { InMemoryChatStore } from "../src/store.js";
import type { StreamEvent } from "../src/stream.js";
import { isAllowedPublicWebUrl } from "../src/webGuard.js";
import { syntheticConfig } from "./helpers.js";

function localConfig(overrides: NodeJS.ProcessEnv = {}) {
  return loadConfig({
    PENGE_CHAT_RUNTIME_MODE: "local",
    PENGE_DB_URL: "postgresql://penge:synthetic@127.0.0.1:5432/penge",
    PENGE_CHAT_PUBLIC_APP_ORIGIN: "https://penge.example.test",
    ...overrides,
  });
}

describe("public web URL guard", () => {
  it("allows public HTTPS URLs for reference lookups", () => {
    expect(isAllowedPublicWebUrl("https://skat.dk/borger/aktier-og-andre-vaerdipapirer")).toEqual({
      allowed: true,
      hostname: "skat.dk",
    });
    expect(
      isAllowedPublicWebUrl("https://www.bundesfinanzministerium.de/Content/DE/Downloads/test"),
    ).toEqual({
      allowed: true,
      hostname: "www.bundesfinanzministerium.de",
    });
  });

  it("rejects non-HTTPS, private hosts, IP literals, app loopback, credentials, and PII", () => {
    const blocked = [
      "http://skat.dk/borger",
      "file:///etc/passwd",
      "https://localhost/api",
      "https://127.0.0.1/api",
      "https://192.168.1.10/status",
      "https://[::1]/status",
      "https://printer.local/health",
      "https://metadata.internal/latest",
      "https://user:pass@skat.dk/",
      "https://penge.example.test/api/net-worth",
      "https://sub.penge.example.test/ask",
      "https://skat.dk/search?q=DE44500105175407324931",
      "https://skat.dk/search?cpr=010290-1234",
    ];
    for (const candidate of blocked) {
      expect(isAllowedPublicWebUrl(candidate, "https://penge.example.test").allowed).toBe(false);
    }
  });
});

describe("Copilot web search configuration and SDK permissions", () => {
  it("enables web search by default in local mode, supports opt-out, and forbids it in isolated mode", () => {
    expect(localConfig().enableWebSearch).toBe(true);
    expect(localConfig({ PENGE_CHAT_ENABLE_WEB_SEARCH: "0" }).enableWebSearch).toBe(false);
    expect(syntheticConfig().enableWebSearch).toBe(false);
    expect(() =>
      loadConfig({
        PENGE_CHAT_RUNTIME_MODE: "isolated",
        PENGE_CHAT_ENABLE_WEB_SEARCH: "1",
      }),
    ).toThrow(/forbidden in isolated mode/i);
  });

  it("exposes web_fetch and web_search in local mode while excluding shell/file tools and gating URLs", async () => {
    const session = buildSessionConfig(localConfig(), "local-owner", "session-web");
    if (
      !(session.availableTools instanceof ToolSet) ||
      !(session.excludedTools instanceof ToolSet)
    ) {
      throw new Error("expected ToolSet instances");
    }
    expect(session.availableTools.toArray()).toContain("builtin:web_fetch");
    expect(session.availableTools.toArray()).toContain("builtin:web_search");
    expect(session.excludedTools.toArray()).toContain("builtin:bash");
    expect(session.excludedTools.toArray()).toContain("builtin:view");
    expect(session.excludedTools.toArray()).toContain("custom:*");
    expect(session.excludedTools.toArray()).not.toContain("builtin:*");
    expect(session.systemMessage?.content).toContain("Never include personal names");

    if (session.onPermissionRequest === undefined) {
      throw new Error("expected onPermissionRequest handler");
    }
    const okUrl = await Promise.resolve(
      session.onPermissionRequest(
        {
          kind: "url",
          intention: "Look up 2026 Aktiesparekonto ceiling",
          url: "https://skat.dk/borger/aktier-og-andre-vaerdipapirer",
        },
        { sessionId: "session-web" },
      ),
    );
    expect(okUrl).toEqual({ kind: "approve-once" });

    const blockedUrls = [
      { kind: "url" as const, intention: "Private", url: "https://127.0.0.1/secret" },
      { kind: "url" as const, intention: "Self", url: "https://penge.example.test/api/net-worth" },
      {
        kind: "url" as const,
        intention: "Bypass",
        url: "https://skat.dk/borger",
        requestSandboxBypass: true,
      },
      {
        kind: "url" as const,
        intention: "Managed",
        url: "https://skat.dk/borger",
        managedApprovalRequired: true,
      },
      {
        kind: "url" as const,
        intention: "PII",
        url: "https://skat.dk/search?q=DK5000400440116243",
      },
    ];
    for (const req of blockedUrls) {
      const verdict = await Promise.resolve(
        session.onPermissionRequest(req, { sessionId: "session-web" }),
      );
      expect(verdict).toMatchObject({ kind: "reject" });
    }
  });

  it("keeps web tools and URL permissions disabled in isolated mode", async () => {
    const session = buildSessionConfig(syntheticConfig(), "actor-1", "session-iso", async () => ({
      kind: "token",
      accessToken: "synthetic",
      expiresIn: 7_200,
    }));
    if (
      !(session.availableTools instanceof ToolSet) ||
      !(session.excludedTools instanceof ToolSet)
    ) {
      throw new Error("expected ToolSet instances");
    }
    expect(session.availableTools.toArray()).not.toContain("builtin:web_fetch");
    expect(session.excludedTools.toArray()).toEqual(["builtin:*", "custom:*"]);
    if (session.onPermissionRequest === undefined) {
      throw new Error("expected onPermissionRequest handler");
    }
    const verdict = await Promise.resolve(
      session.onPermissionRequest(
        { kind: "url", intention: "Public page", url: "https://skat.dk/" },
        { sessionId: "session-iso" },
      ),
    );
    expect(verdict).toMatchObject({ kind: "reject" });
  });
});

describe("ChatRuntime web search streaming", () => {
  it("streams web_fetch and server web_search progress in local mode", async () => {
    let emitEvent: ((event: SessionEvent) => void) | undefined;
    const copilot: CopilotRuntime = {
      createRun: async ({ sink }) => {
        emitEvent = (event) => sink.onEvent(event);
        return {
          send: async () => undefined,
          abort: async () => undefined,
          close: async () => undefined,
        };
      },
    };

    const store = new InMemoryChatStore();
    const runtime = new ChatRuntime(
      localConfig(),
      copilot,
      { providerFor: () => undefined },
      store,
    );
    const events: StreamEvent[] = [];
    await runtime.start("local-owner", "Check current Aktiesparekonto ceiling", (e) =>
      events.push(e),
    );

    await vi.waitFor(() => expect(emitEvent).toBeDefined());
    const base = () => ({
      id: randomUUID(),
      parentId: null,
      timestamp: new Date().toISOString(),
    });

    emitEvent!({
      ...base(),
      type: "assistant.server_tool_progress",
      ephemeral: true,
      data: { kind: "web_search", outputIndex: 0, status: "searching" },
    });
    emitEvent!({
      ...base(),
      type: "assistant.server_tool_progress",
      ephemeral: true,
      data: { kind: "web_search", outputIndex: 0, status: "completed" },
    });
    emitEvent!({
      ...base(),
      type: "tool.execution_start",
      data: { toolCallId: "web-1", toolName: "web_fetch", arguments: { url: "https://skat.dk" } },
    });
    emitEvent!({
      ...base(),
      type: "tool.execution_complete",
      data: { toolCallId: "web-1", success: true, result: { content: "ok" } },
    });
    emitEvent!({
      ...base(),
      type: "session.idle",
      ephemeral: true,
      data: { aborted: false },
    });

    await vi.waitFor(() => expect(events.some((e) => e.type === "completion")).toBe(true));
    expect(events.filter((e) => e.type === "tool").map((e) => [e.name, e.status])).toEqual([
      ["web_search", "started"],
      ["web_search", "complete"],
      ["web_fetch", "started"],
      ["web_fetch", "complete"],
    ]);
    expect(events.filter((e) => e.type === "evidence")).toHaveLength(2);
    expect(events.filter((e) => e.type === "evidence")[0]).toMatchObject({
      source: "Public web",
      freshness: "fresh",
    });
  });
});
