import { describe, expect, it, vi } from "vitest";
import { CopilotClient, type PermissionRequest, type SessionEvent } from "@github/copilot-sdk";

import {
  ChatFeatureDisabledError,
  McpContractUnavailableError,
  ModelUnavailableError,
  SdkCleanupError,
  UserCredentialScopeError,
  assertHydraFusionAvailable,
  assertPlannedMcpContractAvailable,
  assertSdkCleanupSucceeded,
  blockedToolSources,
  buildCopilotSdkProof,
  decidePengePermission,
  deriveActorBaseDirectory,
  hydraFusionModel,
  implementedChatToolContractVersion,
  implementedPengeMcpChatTools,
  implementedPengeMcpRegisteredTools,
  plannedChatToolContractVersion,
  plannedPengeMcpChatTools,
  plannedPengeMcpRegisteredTools,
  resolveChatRuntimeConfig,
  sanitizeMcpEnvironment,
  validateSyntheticCopilotStream,
} from "../src/index.js";

const actorId = "actor_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const otherActorId = "actor_01ARZ3NDEKTSV4RRFFQ69G5FAW";
const sessionId = "session_01ARZ3NDEKTSV4RRFFQ69G5FAX";
const attribution = { actorId, sessionId };
const githubLogin = "synthetic-user-a";
const verifiedAt = "2026-10-04T08:00:00.000Z";
const ambientEnvironment = {
  PATH: "/usr/local/bin:/usr/bin:/bin",
  LANG: "C.UTF-8",
  GH_TOKEN: "ambient-gh-token-must-not-pass",
  GITHUB_TOKEN: "ambient-github-token-must-not-pass",
  COPILOT_GITHUB_TOKEN: "ambient-copilot-token-must-not-pass",
};
const mcpEnvironment = {
  PATH: "/usr/local/bin:/usr/bin:/bin",
  PENGE_DB_URL: "postgresql://synthetic:synthetic@localhost:5432/penge_synthetic",
  PENGE_DUCKDB_PATH: "/srv/penge/data/synthetic.duckdb",
  PENGE_MCP_LOG_DIR: "/var/log/penge/mcp",
  PENGE_VAULT_ROOT: "/srv/penge/data/vault",
};

function enabledRuntime() {
  return resolveChatRuntimeConfig(
    {
      PENGE_CHAT_MODEL: hydraFusionModel,
      PENGE_CHAT_ENABLE_PRODUCTION: "1",
      PENGE_CHAT_ACTOR_ID: actorId,
      PENGE_CHAT_GITHUB_LOGIN: githubLogin,
    },
    {
      actorId,
      githubLogin,
      model: hydraFusionModel,
      verifiedAt,
    },
  );
}

describe("Copilot Fusion SDK feasibility proof", () => {
  it("builds the pinned SDK empty-mode session configuration for stdio-only MCP", () => {
    const proof = buildCopilotSdkProof({
      runtime: enabledRuntime(),
      sessionId,
      tokenProvider: {
        actorId,
        githubLogin,
        acquire: async () => ({
          kind: "token",
          accessToken: "synthetic-token",
          expiresIn: 300,
        }),
      },
      storageRoot: "/var/lib/penge/copilot",
      workingDirectory: "/srv/penge",
      ambientEnvironment,
      mcpEnvironment,
    });

    expect(proof.client).toMatchObject({
      connection: { kind: "stdio" },
      mode: "empty",
      useLoggedInUser: false,
      logLevel: "error",
    });
    vi.stubEnv("COPILOT_SDK_DEFAULT_CONNECTION", "inprocess");
    try {
      expect(() => new CopilotClient(proof.client)).not.toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
    expect(proof.toolContractVersion).toBe(implementedChatToolContractVersion);
    expect(proof.registeredMcpTools).toEqual(["_meta", ...implementedPengeMcpChatTools]);
    expect(proof.chatExposedMcpTools).toEqual(implementedPengeMcpChatTools);
    expect(proof.chatExposedMcpTools).not.toContain("_meta");
    expect(proof.client.baseDirectory).toBe(`/var/lib/penge/copilot/${actorId}`);
    expect(proof.client.env).toEqual({
      PATH: "/usr/local/bin:/usr/bin:/bin",
      LANG: "C.UTF-8",
    });
    expect(proof.session).toMatchObject({
      sessionId,
      model: hydraFusionModel,
      allowedModels: [hydraFusionModel],
      streaming: true,
      enableSessionStore: false,
      enableConfigDiscovery: false,
      includedBuiltinSkills: [],
      requestCanvasRenderer: false,
      requestExtensions: false,
      mcpOAuthTokenStorage: "in-memory",
    });
    expect(proof.session.mcpServers).toEqual({
      penge: {
        type: "stdio",
        command: "pnpm",
        args: ["--filter", "@penge/mcp", "start"],
        workingDirectory: "/srv/penge",
        env: {
          ...mcpEnvironment,
          PENGE_MCP_ACTOR_ID: actorId,
          PENGE_MCP_SESSION_ID: sessionId,
        },
        tools: implementedPengeMcpChatTools,
      },
    });
    expect("url" in (proof.session.mcpServers?.penge ?? {})).toBe(false);
  });

  it("allows only named Penge MCP tools and denies every ambient source", () => {
    const proof = buildCopilotSdkProof({
      runtime: enabledRuntime(),
      sessionId,
      tokenProvider: {
        actorId,
        githubLogin,
        acquire: async () => ({
          kind: "token",
          accessToken: "synthetic-token",
          expiresIn: 300,
        }),
      },
      storageRoot: "/var/lib/penge/copilot",
      workingDirectory: "/srv/penge",
      ambientEnvironment,
      mcpEnvironment,
    });

    const availableTools = proof.session.availableTools;
    const excludedTools = proof.session.excludedTools;

    expect(availableTools).not.toBeInstanceOf(Array);
    expect(excludedTools).not.toBeInstanceOf(Array);
    if (availableTools instanceof Array || excludedTools instanceof Array) {
      throw new Error("expected SDK ToolSet instances");
    }

    expect(availableTools?.toArray()).toEqual(
      implementedPengeMcpChatTools.map((tool) => `mcp:penge-${tool}`),
    );
    expect(excludedTools?.toArray()).toEqual(blockedToolSources);
  });

  it("approves once only for read-only allowlisted Penge MCP calls", async () => {
    const allowlistedRequest = {
      kind: "mcp",
      serverName: "penge",
      toolName: "query_net_worth",
      toolTitle: "Query net worth",
      readOnly: true,
      args: { currency: "EUR" },
    } satisfies PermissionRequest;

    await expect(
      Promise.resolve(
        decidePengePermission(allowlistedRequest, { sessionId: "synthetic-session" }),
      ),
    ).resolves.toEqual({ kind: "approve-once" });

    const rejectedRequests = [
      { ...allowlistedRequest, serverName: "other" },
      { ...allowlistedRequest, toolName: "_meta" },
      { ...allowlistedRequest, readOnly: false },
      { ...allowlistedRequest, managedApprovalRequired: true },
      {
        kind: "url",
        intention: "ambient network access",
        url: "https://example.invalid",
      },
    ] satisfies PermissionRequest[];

    for (const request of rejectedRequests) {
      await expect(
        Promise.resolve(decidePengePermission(request, { sessionId: "synthetic-session" })),
      ).resolves.toMatchObject({ kind: "reject" });
    }
  });

  it("requires exactly 24 registered tools and exposes only 23 model tools", () => {
    expect(plannedChatToolContractVersion).toBe("adr-0076-v1");
    expect(plannedPengeMcpRegisteredTools).toEqual([
      "_meta",
      "query_net_worth",
      "query_cashflow",
      "query_positions",
      "query_returns",
      "query_investment_transactions",
      "query_pfa_policy",
      "query_household_report",
      "query_household_merchants",
      "run_scenario",
      "answer_planning_question",
      "search_documents",
      "list_knowledge_concepts",
      "read_knowledge_concept",
      "suggest_import_mapping",
      "compute_tax_year",
      "get_source_coverage",
      "search_household_transactions",
      "get_household_transaction_detail",
      "get_household_taxonomy_summary",
      "get_household_rule_summary",
      "get_household_merchant_summary",
      "get_merchant_reference_status",
      "search_merchant_reference",
    ]);
    expect(plannedPengeMcpChatTools).toEqual(plannedPengeMcpRegisteredTools.slice(1));
    expect(implementedPengeMcpChatTools).toHaveLength(23);
    expect(implementedPengeMcpChatTools).not.toContain("_meta");
    expect(implementedChatToolContractVersion).toBe(plannedChatToolContractVersion);
    expect(() =>
      assertPlannedMcpContractAvailable(implementedPengeMcpRegisteredTools),
    ).not.toThrow();
    expect(() => assertPlannedMcpContractAvailable(implementedPengeMcpChatTools)).toThrow(
      McpContractUnavailableError,
    );
    expect(() => assertPlannedMcpContractAvailable(plannedPengeMcpRegisteredTools)).not.toThrow();
    expect(() =>
      assertPlannedMcpContractAvailable([...plannedPengeMcpRegisteredTools].reverse()),
    ).not.toThrow();
    expect(() =>
      assertPlannedMcpContractAvailable([
        ...plannedPengeMcpRegisteredTools.slice(0, -1),
        plannedPengeMcpRegisteredTools[0]!,
      ]),
    ).toThrow(McpContractUnavailableError);
  });

  it("derives non-reusable actor SDK directories under a trusted root", () => {
    const first = deriveActorBaseDirectory("/var/lib/penge/copilot", actorId);
    const second = deriveActorBaseDirectory("/var/lib/penge/copilot", otherActorId);

    expect(first).not.toBe(second);
    expect(() => deriveActorBaseDirectory("relative/shared-root", actorId)).toThrow(
      UserCredentialScopeError,
    );
  });

  it("rejects ambient authentication variables in the MCP child environment", () => {
    expect(() =>
      sanitizeMcpEnvironment(
        {
          ...mcpEnvironment,
          GITHUB_TOKEN: "must-not-pass",
        },
        attribution,
      ),
    ).toThrow();
  });

  it("supports exactly one DB credential source and binds MCP audit attribution", () => {
    const { PENGE_DB_URL: databaseUrl, ...base } = mcpEnvironment;
    const fileEnvironment = { ...base, PENGE_DB_URL_FILE: "/run/secrets/mcp-db-url" };
    expect(sanitizeMcpEnvironment(fileEnvironment, attribution)).toEqual({
      ...fileEnvironment,
      PENGE_MCP_ACTOR_ID: actorId,
      PENGE_MCP_SESSION_ID: sessionId,
    });
    expect(
      sanitizeMcpEnvironment(
        {
          ...mcpEnvironment,
          PENGE_MCP_ACTOR_ID: actorId,
          PENGE_MCP_SESSION_ID: sessionId,
        },
        attribution,
      ).PENGE_DB_URL,
    ).toBe(databaseUrl);
    for (const invalid of [
      base,
      { ...fileEnvironment, PENGE_DB_URL: databaseUrl },
      { ...base, PENGE_DB_URL_FILE: "" },
      { ...mcpEnvironment, PENGE_MCP_ACTOR_ID: "actor_invalid" },
      { ...mcpEnvironment, PENGE_MCP_SESSION_ID: "session_invalid" },
      { ...mcpEnvironment, PENGE_MCP_ACTOR_ID: otherActorId },
      { ...mcpEnvironment, PENGE_MCP_SESSION_ID: "session_01ARZ3NDEKTSV4RRFFQ69G5FAY" },
      { ...fileEnvironment, COPILOT_GITHUB_TOKEN: "must-not-pass" },
    ]) {
      expect(() => sanitizeMcpEnvironment(invalid, attribution)).toThrow();
    }

    const proof = buildCopilotSdkProof({
      runtime: enabledRuntime(),
      sessionId,
      tokenProvider: {
        actorId,
        githubLogin,
        acquire: async () => ({ kind: "token", accessToken: "synthetic-token", expiresIn: 300 }),
      },
      storageRoot: "/var/lib/penge/copilot",
      workingDirectory: "/srv/penge",
      ambientEnvironment,
      mcpEnvironment: fileEnvironment,
    });
    const mcpServer = proof.session.mcpServers?.penge;
    if (mcpServer === undefined || !("env" in mcpServer)) {
      throw new Error("expected a local MCP server environment");
    }
    expect(mcpServer.env).toEqual(sanitizeMcpEnvironment(fileEnvironment, attribution));
    expect(mcpServer.env).not.toHaveProperty("PENGE_DB_URL");
  });

  it("requires exact model configuration and the production gate", () => {
    expect(() =>
      resolveChatRuntimeConfig(
        {
          PENGE_CHAT_MODEL: "gpt-5.4",
          PENGE_CHAT_ENABLE_PRODUCTION: "1",
          PENGE_CHAT_ACTOR_ID: actorId,
          PENGE_CHAT_GITHUB_LOGIN: githubLogin,
        },
        {
          actorId,
          githubLogin,
          model: hydraFusionModel,
          verifiedAt,
        },
      ),
    ).toThrow(ModelUnavailableError);

    expect(() =>
      resolveChatRuntimeConfig(
        {
          PENGE_CHAT_MODEL: hydraFusionModel,
          PENGE_CHAT_FALLBACK_MODEL: "gpt-5.4",
          PENGE_CHAT_ENABLE_PRODUCTION: "1",
          PENGE_CHAT_ACTOR_ID: actorId,
          PENGE_CHAT_GITHUB_LOGIN: githubLogin,
        },
        {
          actorId,
          githubLogin,
          model: hydraFusionModel,
          verifiedAt,
        },
      ),
    ).toThrow(ModelUnavailableError);

    expect(() =>
      resolveChatRuntimeConfig(
        {
          PENGE_CHAT_MODEL: hydraFusionModel,
          PENGE_CHAT_ACTOR_ID: actorId,
          PENGE_CHAT_GITHUB_LOGIN: githubLogin,
        },
        {
          actorId,
          githubLogin,
          model: hydraFusionModel,
          verifiedAt,
        },
      ),
    ).toThrow(ChatFeatureDisabledError);
  });

  it("rejects another actor using the first actor's entitlement verification", () => {
    const resolveForAnotherActor = () =>
      resolveChatRuntimeConfig(
        {
          PENGE_CHAT_MODEL: hydraFusionModel,
          PENGE_CHAT_ENABLE_PRODUCTION: "1",
          PENGE_CHAT_ACTOR_ID: otherActorId,
          PENGE_CHAT_GITHUB_LOGIN: "synthetic-user-b",
        },
        {
          actorId,
          githubLogin,
          model: hydraFusionModel,
          verifiedAt,
        },
      );
    expect(resolveForAnotherActor).toThrow(UserCredentialScopeError);
    expect(resolveForAnotherActor).toThrow(
      "Copilot Fusion entitlement verification must match the current actor and linked GitHub identity",
    );
  });

  it("rejects an entitlement verification for a different linked GitHub identity", () => {
    expect(() =>
      resolveChatRuntimeConfig(
        {
          PENGE_CHAT_MODEL: hydraFusionModel,
          PENGE_CHAT_ENABLE_PRODUCTION: "1",
          PENGE_CHAT_ACTOR_ID: actorId,
          PENGE_CHAT_GITHUB_LOGIN: "synthetic-user-b",
        },
        {
          actorId,
          githubLogin,
          model: hydraFusionModel,
          verifiedAt,
        },
      ),
    ).toThrow(UserCredentialScopeError);
  });

  it("returns a typed unavailable-model error from user-scoped model metadata", () => {
    expect(() => assertHydraFusionAvailable([{ id: "gpt-5.4" }])).toThrow(ModelUnavailableError);
    expect(() => assertHydraFusionAvailable([{ id: hydraFusionModel }])).not.toThrow();
    expect(() =>
      assertHydraFusionAvailable([
        { id: hydraFusionModel, policy: { state: "enabled", terms: "" } },
      ]),
    ).not.toThrow();
    for (const state of ["disabled", "unconfigured"] as const) {
      expect(() =>
        assertHydraFusionAvailable([{ id: hydraFusionModel, policy: { state, terms: "" } }]),
      ).toThrow(ModelUnavailableError);
    }
    expect(() =>
      assertHydraFusionAvailable([{ id: hydraFusionModel }, { id: hydraFusionModel }]),
    ).toThrow(ModelUnavailableError);
  });

  it("fails the entitlement probe when SDK cleanup returns errors", () => {
    expect(() => assertSdkCleanupSucceeded([])).not.toThrow();
    expect(() => assertSdkCleanupSucceeded([new Error("runtime did not terminate")])).toThrow(
      SdkCleanupError,
    );
  });

  it("rejects a token provider owned by another household actor", () => {
    expect(() =>
      buildCopilotSdkProof({
        runtime: enabledRuntime(),
        sessionId,
        tokenProvider: {
          actorId: otherActorId,
          githubLogin: "synthetic-user-b",
          acquire: async () => ({
            kind: "token",
            accessToken: "synthetic-token",
            expiresIn: 300,
          }),
        },
        storageRoot: "/var/lib/penge/copilot",
        workingDirectory: "/srv/penge",
        ambientEnvironment,
        mcpEnvironment,
      }),
    ).toThrow(UserCredentialScopeError);
  });

  it("validates the official streaming event names with synthetic payloads", () => {
    const sdkEvents = [
      {
        id: "00000000-0000-4000-8000-000000000001",
        parentId: null,
        timestamp: "2026-10-04T08:00:00.000Z",
        type: "assistant.message_delta",
        ephemeral: true,
        data: {
          deltaContent: "Grounded answer",
          messageId: "message-1",
        },
      },
      {
        id: "00000000-0000-4000-8000-000000000002",
        parentId: "00000000-0000-4000-8000-000000000001",
        timestamp: "2026-10-04T08:00:00.100Z",
        type: "tool.execution_start",
        data: {
          toolName: "penge-query_net_worth",
          toolCallId: "call-1",
          arguments: { currency: "EUR" },
          mcpServerName: "penge",
          mcpToolName: "query_net_worth",
        },
      },
      {
        id: "00000000-0000-4000-8000-000000000003",
        parentId: "00000000-0000-4000-8000-000000000002",
        timestamp: "2026-10-04T08:00:00.200Z",
        type: "session.idle",
        ephemeral: true,
        data: {},
      },
    ] satisfies SessionEvent[];
    const parsed = validateSyntheticCopilotStream(sdkEvents);

    expect(parsed.map((event) => event.type)).toEqual([
      "assistant.message_delta",
      "tool.execution_start",
      "session.idle",
    ]);
    expect(() =>
      validateSyntheticCopilotStream([
        {
          id: "00000000-0000-4000-8000-000000000001",
          parentId: null,
          timestamp: "2026-10-04T08:00:00.000Z",
          type: "assistant.message_delta",
          ephemeral: true,
          data: { content: "wrong SDK field" },
        },
      ]),
    ).toThrow();
  });
});
