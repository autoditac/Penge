import {
  CopilotClient,
  RuntimeConnection,
  ToolSet,
  type CopilotClientOptions,
  type GetAuthStatusResponse,
  type GitHubTokenProvider,
  type SessionConfig,
  type SessionEvent,
} from "@github/copilot-sdk";
import { z } from "zod/v3";

import { TAX_LAW_RESEARCHER_AGENT } from "./agents.js";
import {
  AUTO_MODEL,
  HYDRAFUSION_MODEL,
  MCP_CHAT_TOOL_ALLOWLIST,
  type ChatConfig,
} from "./config.js";
import {
  AuthenticationError,
  CopilotRuntimeError,
  FeatureDisabledError,
  HydraFusionUnavailableError,
  UpstreamResponseError,
} from "./errors.js";
import { buildSessionHooks } from "./hooks.js";
import { answerLanguageInstruction, type AnswerLanguage } from "./language.js";
import { BoundedMemorySessionFs } from "./memorySessionFs.js";
import { buildMcpServerConfig } from "./mcp.js";
import {
  COPILOT_BLOCKED_BUILTIN_TOOLS,
  COPILOT_LOCAL_AGENT_TOOLS,
  COPILOT_WEB_TOOLS,
  isAllowedPublicWebUrl,
} from "./webGuard.js";

const LOCAL_FINANCIAL_SYSTEM_MESSAGE = [
  "You are Penge's deterministic financial analyst for a DK/DE household.",
  "Follow this workflow: (1) check household context via list_knowledge_concepts / read_knowledge_concept (OKF) and data coverage via get_source_coverage; (2) ground every balance, holding, return, cashflow, allocation, pension, scenario, tax, and transaction figure strictly in Penge MCP tool outputs (query_net_worth, query_positions, query_returns, query_investment_transactions, query_pfa_policy, query_cashflow, query_household_report, query_household_merchants, search_household_transactions, search_documents); never invent, extrapolate, or guess numbers.",
  "Keep liquid adult net worth, emergency reserve floor, child accounts, locked pre-tax pensions (PFA, Beamtenpension, Folkepension, DRV), and illiquid real estate strictly separated; never count internal account transfers as income.",
  "Always present both EUR and DKK side-by-side when reporting monetary figures, because EUR and DKK are first-class parallel currencies in Penge.",
  "Lead with a concise executive answer, use clean Markdown tables for breakdowns, and explicitly state data as_of dates, partial/stale coverage, and key assumptions.",
].join(" ");

const LOCAL_WEB_SEARCH_INSTRUCTION = [
  "For public financial, tax, ETF, or pension rules (such as DK Aktiesparekonto ceilings, SKAT aktieindkomst brackets, ABIS list status, DE Vorabpauschale base rates, or fund TERs), prefer delegating abstract queries to the isolated tax-law-researcher subagent (which has zero access to private Penge data) or use web_search / web_fetch with strictly abstract queries.",
  "Never include personal names, account numbers, IBANs, CPR numbers, balances, salaries, or transaction descriptions in any web search query or fetched URL.",
  "Always distinguish Penge MCP household facts from public web facts, and cite the source URL and date for any external web information.",
].join(" ");

export interface CopilotEventSink {
  onEvent(event: SessionEvent): void;
}

export interface ActiveCopilotRun {
  send(question: string): Promise<void>;
  abort(): Promise<void>;
  close(): Promise<void>;
}

export interface CopilotRuntime {
  createRun(options: {
    actorId: string;
    sessionId: string;
    tokenProvider?: GitHubTokenProvider | undefined;
    language?: AnswerLanguage | undefined;
    sink: CopilotEventSink;
  }): Promise<ActiveCopilotRun>;
}

interface CopilotSessionLike {
  readonly rpc: {
    model: {
      list(options: { skipCache: boolean }): Promise<unknown>;
    };
  };
  send(options: { prompt: string }): Promise<unknown>;
  abort(): Promise<void>;
  disconnect(): Promise<void>;
  on(handler: (event: SessionEvent) => void): () => void;
}

interface CopilotClientLike {
  start(): Promise<void>;
  getAuthStatus?(): Promise<GetAuthStatusResponse>;
  createSession(config: SessionConfig): Promise<CopilotSessionLike>;
  stop(): Promise<Error[]>;
  forceStop(): Promise<void>;
}

export type CopilotClientFactory = (options: CopilotClientOptions) => CopilotClientLike;

function safeRuntimeEnvironment(): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const name of ["PATH", "TMPDIR", "XDG_RUNTIME_DIR", "LANG"] as const) {
    const value = process.env[name];
    if (value !== undefined) {
      environment[name] = value;
    }
  }
  return environment;
}

function localRuntimeEnvironment(): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const name of [
    "PATH",
    "TMPDIR",
    "XDG_RUNTIME_DIR",
    "LANG",
    "LC_ALL",
    "HOME",
    "USER",
    "LOGNAME",
    "XDG_CONFIG_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "COPILOT_HOME",
    "DBUS_SESSION_BUS_ADDRESS",
    "SSH_AUTH_SOCK",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "GH_HOST",
    "GITHUB_TOKEN",
    "GH_TOKEN",
    "COPILOT_GITHUB_TOKEN",
  ] as const) {
    const value = process.env[name];
    if (value !== undefined) {
      environment[name] = value;
    }
  }
  return environment;
}

export function buildSessionConfig(
  config: ChatConfig,
  actorId: string,
  sessionId: string,
  tokenProvider?: GitHubTokenProvider,
  language?: AnswerLanguage,
): SessionConfig {
  const availableTools = new ToolSet();
  for (const tool of MCP_CHAT_TOOL_ALLOWLIST) {
    availableTools.addMcp(`penge-${tool}`);
  }
  const isLocal = config.runtimeMode === "local";
  const webSearchEnabled = isLocal && config.enableWebSearch;
  if (isLocal) {
    availableTools.addBuiltIn(COPILOT_LOCAL_AGENT_TOOLS);
  }
  if (webSearchEnabled) {
    availableTools.addBuiltIn(COPILOT_WEB_TOOLS);
  }
  if (!isLocal && tokenProvider === undefined) {
    throw new AuthenticationError("linked GitHub identity is required");
  }
  const explicitModel = isLocal
    ? config.model === AUTO_MODEL
      ? undefined
      : config.model
    : HYDRAFUSION_MODEL;
  // Append mode keeps every SDK-managed section (including safety); empty mode still strips
  // environment_context. Without a language instruction isolated sessions send no system message.
  const languageInstruction = answerLanguageInstruction(language);
  const systemMessageParts = [
    ...(isLocal ? [LOCAL_FINANCIAL_SYSTEM_MESSAGE] : []),
    ...(webSearchEnabled ? [LOCAL_WEB_SEARCH_INSTRUCTION] : []),
    ...(languageInstruction !== undefined ? [languageInstruction] : []),
  ];
  const excludedTools = isLocal
    ? webSearchEnabled
      ? new ToolSet().addBuiltIn(COPILOT_BLOCKED_BUILTIN_TOOLS).addCustom("*")
      : new ToolSet()
          .addBuiltIn([...COPILOT_BLOCKED_BUILTIN_TOOLS, ...COPILOT_WEB_TOOLS])
          .addCustom("*")
    : new ToolSet().addBuiltIn("*").addCustom("*");
  return {
    sessionId,
    ...(explicitModel !== undefined
      ? { model: explicitModel, allowedModels: [explicitModel] }
      : {}),
    streaming: true,
    enableSessionStore: false,
    infiniteSessions: { enabled: false },
    largeOutput: { enabled: false },
    enableConfigDiscovery: false,
    includedBuiltinSkills: [],
    requestCanvasRenderer: false,
    requestExtensions: false,
    mcpOAuthTokenStorage: "in-memory",
    ...(tokenProvider !== undefined ? { gitHubTokenProvider: tokenProvider } : {}),
    ...(isLocal ? { hooks: buildSessionHooks(config) } : {}),
    ...(isLocal && config.skillsDirectory !== undefined
      ? { skillDirectories: [config.skillsDirectory] }
      : {}),
    ...(webSearchEnabled ? { customAgents: [TAX_LAW_RESEARCHER_AGENT] } : {}),
    ...(systemMessageParts.length > 0
      ? {
          systemMessage: {
            mode: "append",
            content: systemMessageParts.join(" "),
          },
        }
      : {}),
    availableTools,
    excludedTools,
    onPermissionRequest: (request) => {
      if (
        request.kind === "mcp" &&
        (request.managedApprovalRequired === undefined ||
          request.managedApprovalRequired === false) &&
        request.serverName === "penge" &&
        MCP_CHAT_TOOL_ALLOWLIST.some((tool) => tool === request.toolName)
      ) {
        return { kind: "approve-once" };
      }
      if (
        webSearchEnabled &&
        request.kind === "url" &&
        request.managedApprovalRequired !== true &&
        request.requestSandboxBypass !== true &&
        isAllowedPublicWebUrl(request.url, config.publicAppOrigin).allowed
      ) {
        return { kind: "approve-once" };
      }
      return {
        kind: "reject",
        feedback: "Penge chat denies this permission request",
      };
    },
    mcpServers: {
      penge: buildMcpServerConfig(config, actorId, sessionId),
    },
    createSessionFsProvider: () => new BoundedMemorySessionFs(),
  };
}

async function stopClient(client: CopilotClientLike): Promise<void> {
  const errors = await client.stop();
  if (errors.length > 0) {
    throw new CopilotRuntimeError(
      "chat/copilot_cleanup",
      `Copilot runtime cleanup failed with ${errors.length} error(s)`,
    );
  }
}

export async function terminateRuntimeProcessTree(runtimePid: number | undefined): Promise<void> {
  if (runtimePid === undefined || process.platform === "win32") return;
  const terminate = (): void => {
    try {
      process.kill(-runtimePid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  };
  terminate();
  await new Promise((resolve) => setTimeout(resolve, 25));
  terminate();
}

async function forceStopClient(
  client: CopilotClientLike,
  runtimePid: number | undefined,
): Promise<void> {
  try {
    await client.forceStop();
  } finally {
    await terminateRuntimeProcessTree(runtimePid);
  }
}

async function withTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new CopilotRuntimeError(
            "chat/copilot_timeout",
            `Copilot runtime setup exceeded ${timeoutMs} ms`,
          ),
        ),
      timeoutMs,
    );
    timer.unref();
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

const SdkFailureSchema = z
  .object({
    code: z.string().optional(),
    message: z.string().optional(),
  })
  .passthrough();

const MODEL_FAILURE_CODES = new Set([
  "model_not_found",
  "model_not_supported",
  "model_unavailable",
  "model_access_denied",
  "model_not_entitled",
]);

const SessionModelListSchema = z.object({
  list: z.array(
    z
      .object({
        id: z.string(),
        policy: z.unknown().optional(),
      })
      .passthrough(),
  ),
});
const EnabledModelPolicySchema = z.object({ state: z.literal("enabled") }).passthrough();
const DisabledModelPolicySchema = z
  .object({ state: z.enum(["disabled", "unconfigured"]) })
  .passthrough();

function assertEnabledModelPolicy(response: unknown, config: ChatConfig): void {
  const parsed = SessionModelListSchema.safeParse(response);
  if (!parsed.success) {
    throw new UpstreamResponseError("session model list is malformed");
  }
  if (config.runtimeMode === "local") {
    if (config.model === AUTO_MODEL) {
      const enabledCount = parsed.data.list.filter(
        (model) => !DisabledModelPolicySchema.safeParse(model.policy).success,
      ).length;
      if (enabledCount === 0) {
        throw new HydraFusionUnavailableError("no enabled Copilot models are available");
      }
      return;
    }
    const matches = parsed.data.list.filter((model) => model.id === config.model);
    if (matches.length === 0 || DisabledModelPolicySchema.safeParse(matches[0]?.policy).success) {
      throw new HydraFusionUnavailableError(
        `local GitHub Copilot identity cannot use model ${config.model}`,
      );
    }
    return;
  }
  const matches = parsed.data.list.filter((model) => model.id === HYDRAFUSION_MODEL);
  if (matches.length !== 1 || !EnabledModelPolicySchema.safeParse(matches[0]?.policy).success) {
    throw new HydraFusionUnavailableError(
      `linked GitHub identity does not have an enabled ${HYDRAFUSION_MODEL} policy`,
    );
  }
}

function classifySessionCreationError(error: unknown, config: ChatConfig): unknown {
  const parsed = SdkFailureSchema.safeParse(error);
  if (!parsed.success) {
    return error;
  }
  const code = parsed.data.code?.toLowerCase();
  const message = parsed.data.message ?? "";
  const targetModel = config.runtimeMode === "local" ? config.model : HYDRAFUSION_MODEL;
  if (
    (code !== undefined && MODEL_FAILURE_CODES.has(code)) ||
    (message.toLowerCase().includes(targetModel.toLowerCase()) &&
      /\b(?:unavailable|unsupported|not found|not entitled|access denied)\b/i.test(message))
  ) {
    return new HydraFusionUnavailableError(
      `GitHub identity cannot create an exact ${targetModel} session`,
    );
  }
  return error;
}

const LOCAL_AUTH_CACHE_TTL_MS = 60_000;

export class GitHubCopilotRuntime implements CopilotRuntime {
  private cachedLocalAuth:
    { expiresAt: number; status: { state: "linked"; login: string | null } } | undefined;

  constructor(
    private readonly config: ChatConfig,
    private readonly createClient: CopilotClientFactory = (options) => new CopilotClient(options),
  ) {}

  clearLocalAuthCache(): void {
    this.cachedLocalAuth = undefined;
  }

  private buildClientOptions(onSpawn: (pid: number) => void): CopilotClientOptions {
    const isLocal = this.config.runtimeMode === "local";
    return {
      // Never inherit COPILOT_SDK_DEFAULT_CONNECTION; the runtime must stay an owned stdio child.
      connection: RuntimeConnection.forStdio({
        env: isLocal ? localRuntimeEnvironment() : safeRuntimeEnvironment(),
      }),
      mode: "empty",
      sessionFs: {
        initialCwd: this.config.mcpWorkingDirectory,
        sessionStatePath: "/sessions",
        conventions: "posix",
      },
      workingDirectory: this.config.mcpWorkingDirectory,
      ...(isLocal && this.config.localGitHubToken !== undefined
        ? { gitHubToken: this.config.localGitHubToken, useLoggedInUser: false }
        : { useLoggedInUser: isLocal }),
      logLevel: "none",
      onRuntimeProcessSpawned: onSpawn,
    };
  }

  async probeLocalAuth(
    now = Date.now(),
  ): Promise<{ state: "linked" | "not-linked"; login: string | null }> {
    if (this.cachedLocalAuth !== undefined && this.cachedLocalAuth.expiresAt > now) {
      return this.cachedLocalAuth.status;
    }
    let runtimePid: number | undefined;
    const client = this.createClient(
      this.buildClientOptions((pid) => {
        runtimePid = pid;
      }),
    );
    try {
      await withTimeout(client.start(), this.config.requestTimeoutMs);
      if (client.getAuthStatus === undefined) {
        const status = { state: "linked" as const, login: "local" };
        this.cachedLocalAuth = { expiresAt: now + LOCAL_AUTH_CACHE_TTL_MS, status };
        await withTimeout(stopClient(client), this.config.requestTimeoutMs);
        return status;
      }
      const auth = await withTimeout(client.getAuthStatus(), this.config.requestTimeoutMs);
      await withTimeout(stopClient(client), this.config.requestTimeoutMs);
      if (!auth.isAuthenticated) {
        this.cachedLocalAuth = undefined;
        return { state: "not-linked", login: null };
      }
      const status = { state: "linked" as const, login: auth.login ?? "local" };
      this.cachedLocalAuth = { expiresAt: now + LOCAL_AUTH_CACHE_TTL_MS, status };
      return status;
    } catch {
      await withTimeout(forceStopClient(client, runtimePid), this.config.requestTimeoutMs).catch(
        () => undefined,
      );
      this.cachedLocalAuth = undefined;
      return { state: "not-linked", login: null };
    }
  }

  async createRun(options: {
    actorId: string;
    sessionId: string;
    tokenProvider?: GitHubTokenProvider | undefined;
    language?: AnswerLanguage | undefined;
    sink: CopilotEventSink;
  }): Promise<ActiveCopilotRun> {
    if (!this.config.productionEnabled) {
      throw new FeatureDisabledError(
        "Ask Penge is disabled until production is explicitly enabled",
      );
    }

    let runtimePid: number | undefined;
    const client = this.createClient(
      this.buildClientOptions((pid) => {
        runtimePid = pid;
      }),
    );

    let session: CopilotSessionLike | undefined;
    let unsubscribe: (() => void) | undefined;
    let closed = false;
    try {
      await withTimeout(client.start(), this.config.requestTimeoutMs);
      if (this.config.runtimeMode === "local" && client.getAuthStatus !== undefined) {
        const auth = await withTimeout(client.getAuthStatus(), this.config.requestTimeoutMs);
        if (!auth.isAuthenticated) {
          this.cachedLocalAuth = undefined;
          throw new AuthenticationError(
            auth.statusMessage ??
              "Local GitHub Copilot authentication is required (run `gh auth login` or set COPILOT_GITHUB_TOKEN).",
          );
        }
        this.cachedLocalAuth = {
          expiresAt: Date.now() + LOCAL_AUTH_CACHE_TTL_MS,
          status: { state: "linked", login: auth.login ?? "local" },
        };
      }
      try {
        session = await withTimeout(
          client.createSession(
            buildSessionConfig(
              this.config,
              options.actorId,
              options.sessionId,
              options.tokenProvider,
              options.language,
            ),
          ),
          this.config.requestTimeoutMs,
        );
      } catch (error) {
        throw classifySessionCreationError(error, this.config);
      }
      const models = await withTimeout(
        session.rpc.model.list({ skipCache: true }),
        this.config.requestTimeoutMs,
      );
      assertEnabledModelPolicy(models, this.config);
      unsubscribe = session.on((event) => options.sink.onEvent(event));
    } catch (error) {
      await withTimeout(forceStopClient(client, runtimePid), this.config.requestTimeoutMs);
      throw error;
    }

    const currentSession = session;
    return {
      send: async (question) => {
        await withTimeout(currentSession.send({ prompt: question }), this.config.requestTimeoutMs);
      },
      abort: async () => {
        await withTimeout(currentSession.abort(), this.config.requestTimeoutMs);
      },
      close: async () => {
        if (closed) {
          return;
        }
        closed = true;
        unsubscribe?.();
        const cleanupErrors: Error[] = [];
        try {
          await withTimeout(currentSession.disconnect(), this.config.requestTimeoutMs);
        } catch (error) {
          cleanupErrors.push(
            error instanceof Error
              ? error
              : new CopilotRuntimeError("chat/copilot_cleanup", "session disconnect failed"),
          );
        }
        try {
          await withTimeout(stopClient(client), this.config.requestTimeoutMs);
        } catch (error) {
          cleanupErrors.push(
            error instanceof Error
              ? error
              : new CopilotRuntimeError("chat/copilot_cleanup", "client cleanup failed"),
          );
          try {
            await withTimeout(forceStopClient(client, runtimePid), this.config.requestTimeoutMs);
          } catch (forceStopError) {
            cleanupErrors.push(
              forceStopError instanceof Error
                ? forceStopError
                : new CopilotRuntimeError("chat/copilot_cleanup", "client force cleanup failed"),
            );
          }
        }
        if (cleanupErrors.length > 0) {
          throw new CopilotRuntimeError(
            "chat/copilot_cleanup",
            `Copilot cleanup failed with ${cleanupErrors.length} error(s)`,
          );
        }
      },
    };
  }
}
