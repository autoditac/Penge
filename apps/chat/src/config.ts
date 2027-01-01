import { z } from "zod/v3";
import { existsSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ChatConfigError } from "./errors.js";

function findRepoRoot(startDir: string): string {
  let current = resolve(startDir);
  while (true) {
    if (existsSync(join(current, "pnpm-workspace.yaml"))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return resolve(fileURLToPath(new URL("../../..", import.meta.url)));
    }
    current = parent;
  }
}

const REPO_ROOT = findRepoRoot(dirname(fileURLToPath(import.meta.url)));

export const HYDRAFUSION_MODEL = "hydrafusion" as const;
export const AUTO_MODEL = "auto" as const;
export const MCP_TOOL_CONTRACT_VERSION = "adr-0076-v1" as const;
export const RuntimeModeSchema = z.enum(["isolated", "local"]);
export type RuntimeMode = z.infer<typeof RuntimeModeSchema>;

export const MCP_CHAT_TOOL_ALLOWLIST = [
  "query_net_worth",
  "query_cashflow",
  "query_positions",
  "query_returns",
  "query_investment_transactions",
  "query_pfa_policy",
  "query_household_report",
  "query_household_merchants",
  "search_household_transactions",
  "get_household_transaction_detail",
  "get_household_taxonomy_summary",
  "get_household_rule_summary",
  "get_household_merchant_summary",
  "get_merchant_reference_status",
  "search_merchant_reference",
  "get_source_coverage",
  "compute_tax_year",
  "run_scenario",
  "answer_planning_question",
  "search_documents",
  "list_knowledge_concepts",
  "read_knowledge_concept",
  "suggest_import_mapping",
] as const;

export const MCP_REGISTRATION_ALLOWLIST = ["_meta", ...MCP_CHAT_TOOL_ALLOWLIST] as const;

export const MCP_SOURCE_ALLOWLIST = [
  "gls",
  "ebank",
  "lunar",
  "enable_banking",
  "nordnet",
  "pfa",
  "growney",
  "ecb_fx",
  "manual_facts",
  "household_classification",
  "paypal",
  "nsi_merchant_reference",
] as const;

export const OAUTH_TABLE_ALLOWLIST = [
  "chat_oauth_state",
  "chat_oauth_link",
  "chat_audit_event",
  "chat_conversation",
  "chat_message",
] as const;

export function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return normalized === "127.0.0.1" || normalized === "localhost" || normalized === "::1";
}

export function isContainerWildcardHost(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return normalized === "0.0.0.0" || normalized === "::";
}

const Base64KeySchema = z
  .string()
  .transform((value) => Buffer.from(value, "base64"))
  .refine((value) => value.length === 32, "must decode to exactly 32 bytes");

const KeyringFileSchema = z
  .object({
    currentKeyId: z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/),
    keys: z.record(z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/), Base64KeySchema),
  })
  .strict()
  .refine((value) => value.keys[value.currentKeyId] !== undefined, {
    message: "currentKeyId must exist in keys",
  });

export const ChatConfigSchema = z
  .object({
    runtimeMode: RuntimeModeSchema.default("isolated"),
    allowContainerBind: z.boolean().default(false),
    httpHost: z.string().min(1),
    httpPort: z.number().int().positive().max(65535),
    httpSocketPath: z
      .string()
      .refine(
        (path) =>
          isAbsolute(path) &&
          normalize(path) === path &&
          basename(path) === "chat.sock" &&
          Buffer.byteLength(path) <= 100,
        "must be an absolute normalized chat.sock path of at most 100 bytes",
      )
      .optional(),
    publicApiBase: z.string().url(),
    publicAppOrigin: z.string().url(),
    trustedProxyIssuer: z.string().min(1),
    identityPepper: z.string().min(32),
    proxySharedSecret: z.string().min(32),
    tokenEncryptionKeyring: KeyringFileSchema,
    githubClientId: z.string().min(1),
    githubClientSecret: z.string().min(1),
    githubOAuthAuthorizeUrl: z.string().url(),
    githubOAuthTokenUrl: z.string().url(),
    githubApiUrl: z.string().url(),
    localGitHubToken: z.string().min(1).optional(),
    model: z.string().trim().min(1).max(128),
    fallbackModel: z.undefined(),
    productionEnabled: z.boolean(),
    enableWebSearch: z.boolean().default(false),
    trustLocalProxyUser: z.boolean().default(false),
    mcpToolContractVersion: z.literal(MCP_TOOL_CONTRACT_VERSION),
    mcpCommand: z.string().min(1),
    mcpArgs: z.array(z.string().min(1)).min(1),
    mcpWorkingDirectory: z.string().min(1),
    mcpDatabaseUrlFile: z.string().min(1).optional(),
    mcpDatabaseUrl: z.string().url().optional(),
    mcpRedactText: z.boolean().default(true),
    mcpDuckdbPath: z.string().min(1),
    mcpVaultRoot: z.string().min(1),
    mcpKnowledgeDir: z.string().min(1).optional(),
    skillsDirectory: z.string().min(1).optional(),
    mcpSimInputsDir: z.string().min(1).optional(),
    mcpTaxInputsDir: z.string().min(1).optional(),
    mcpLogDir: z.string().min(1),
    databaseUrl: z.string().url(),
    chatHistoryDatabaseUrl: z.string().url().optional(),
    databaseRole: z.literal("penge_chat_oauth"),
    copilotBaseDirectory: z.string().min(1),
    requestTimeoutMs: z
      .number()
      .int()
      .positive()
      .max(10 * 60_000),
    idleTimeoutMs: z
      .number()
      .int()
      .positive()
      .max(60 * 60_000),
    httpRequestTimeoutMs: z.number().int().positive().max(60_000),
    maxConcurrentSessions: z.number().int().positive().max(16),
    maxConcurrentSessionsPerActor: z.number().int().positive().max(4),
  })
  .superRefine((config, context) => {
    const allowedContainerWildcard =
      config.runtimeMode === "local" &&
      config.allowContainerBind &&
      isContainerWildcardHost(config.httpHost);
    if (!isLoopbackHost(config.httpHost) && !allowedContainerWildcard) {
      context.addIssue({
        code: "custom",
        path: ["httpHost"],
        message: "must be a loopback host",
      });
    }
    if (config.runtimeMode === "isolated") {
      if (config.allowContainerBind) {
        context.addIssue({
          code: "custom",
          path: ["allowContainerBind"],
          message: "container wildcard bind is forbidden in isolated mode",
        });
      }
      if (config.model !== HYDRAFUSION_MODEL) {
        context.addIssue({
          code: "custom",
          path: ["model"],
          message: `must be exactly ${HYDRAFUSION_MODEL} in isolated mode`,
        });
      }
      if (config.productionEnabled && config.httpSocketPath === undefined) {
        context.addIssue({
          code: "custom",
          path: ["httpSocketPath"],
          message: "production requires the Unix socket transport",
        });
      }
      if (config.mcpDatabaseUrlFile === undefined || config.mcpDatabaseUrl !== undefined) {
        context.addIssue({
          code: "custom",
          path: ["mcpDatabaseUrlFile"],
          message: "isolated mode requires PENGE_DB_URL_FILE",
        });
      }
      if (!config.mcpRedactText) {
        context.addIssue({
          code: "custom",
          path: ["mcpRedactText"],
          message: "isolated mode requires MCP text redaction",
        });
      }
      if (config.enableWebSearch) {
        context.addIssue({
          code: "custom",
          path: ["enableWebSearch"],
          message: "web search is forbidden in isolated mode",
        });
      }
      if (config.trustLocalProxyUser) {
        context.addIssue({
          code: "custom",
          path: ["trustLocalProxyUser"],
          message: "local proxy user trust is forbidden in isolated mode",
        });
      }
    }
    if ((config.mcpDatabaseUrlFile === undefined) === (config.mcpDatabaseUrl === undefined)) {
      context.addIssue({
        code: "custom",
        path: ["mcpDatabaseUrl"],
        message: "configure either mcpDatabaseUrlFile or mcpDatabaseUrl, not both",
      });
    }
    for (const [path, value] of [
      ["publicApiBase", config.publicApiBase],
      ["publicAppOrigin", config.publicAppOrigin],
    ] as const) {
      const publicUrl = new URL(value);
      if (publicUrl.protocol !== "https:" && !isLoopbackHost(publicUrl.hostname)) {
        context.addIssue({
          code: "custom",
          path: [path],
          message: "must use HTTPS unless it is a loopback development origin",
        });
      }
    }
    const appUrl = new URL(config.publicAppOrigin);
    if (appUrl.pathname !== "/" || appUrl.search !== "" || appUrl.hash !== "") {
      context.addIssue({
        code: "custom",
        path: ["publicAppOrigin"],
        message: "must contain only the external app origin",
      });
    }
    if (!config.publicApiBase.endsWith("/")) {
      context.addIssue({
        code: "custom",
        path: ["publicApiBase"],
        message: "must end with a slash so proxy prefixes are preserved",
      });
    }
    if (config.maxConcurrentSessionsPerActor > config.maxConcurrentSessions) {
      context.addIssue({
        code: "custom",
        path: ["maxConcurrentSessionsPerActor"],
        message: "must not exceed maxConcurrentSessions",
      });
    }
  });

export type ChatConfig = z.infer<typeof ChatConfigSchema>;

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim() === "") {
    throw new ChatConfigError(`missing required environment variable: ${name}`);
  }
  return value;
}

function validateSecretPath(path: string, label: string): string {
  const stat = statSync(path);
  const processUid = process.getuid?.();
  if (!stat.isFile() || stat.size < 1 || stat.size > 65_536) {
    throw new ChatConfigError(`${label} must be a non-empty regular file under 64 KiB`);
  }
  if ((stat.mode & 0o077) !== 0) {
    throw new ChatConfigError(`${label} must not be group- or world-accessible`);
  }
  if (processUid !== undefined && stat.uid !== processUid) {
    throw new ChatConfigError(`${label} must be owned by the chat process user`);
  }
  return path;
}

function secretFilePath(env: NodeJS.ProcessEnv, name: string): string {
  const path = required(env, `${name}_FILE`);
  return validateSecretPath(path, `${name}_FILE`);
}

function secretFile(env: NodeJS.ProcessEnv, name: string): string {
  return readFileSync(secretFilePath(env, name), "utf8").trim();
}

function optionalFlag(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = env[name];
  if (value === undefined || value === "0") {
    return false;
  }
  if (value === "1") {
    return true;
  }
  throw new ChatConfigError(`${name} must be 0, 1, or unset`);
}

function keyringFile(env: NodeJS.ProcessEnv): unknown {
  try {
    return JSON.parse(secretFile(env, "PENGE_CHAT_TOKEN_KEYRING")) as unknown;
  } catch (error) {
    if (error instanceof ChatConfigError) {
      throw error;
    }
    throw new ChatConfigError("PENGE_CHAT_TOKEN_KEYRING_FILE must contain valid JSON");
  }
}

function integer(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const value = env[name];
  if (value === undefined) {
    return fallback;
  }
  if (!/^\d+$/.test(value)) {
    throw new ChatConfigError(`${name} must be an integer`);
  }
  return Number(value);
}

function parseRuntimeMode(env: NodeJS.ProcessEnv): RuntimeMode {
  const raw = env.PENGE_CHAT_RUNTIME_MODE;
  if (raw === undefined || raw === "isolated") {
    return "isolated";
  }
  if (raw === "local") {
    return "local";
  }
  throw new ChatConfigError("PENGE_CHAT_RUNTIME_MODE must be isolated, local, or unset");
}

function normalizePostgresUrl(raw: string): string {
  return raw.replace(/^postgres(?:ql)?\+psycopg:\/\//i, "postgresql://");
}

function resolveLocalFinanceDatabase(env: NodeJS.ProcessEnv): {
  mcpDatabaseUrlFile?: string;
  mcpDatabaseUrl?: string;
} {
  const filePath = env.PENGE_DB_URL_FILE?.trim() ?? "";
  const directUrl = env.PENGE_DB_URL?.trim() ?? "";
  if (filePath !== "" && directUrl !== "") {
    throw new ChatConfigError("Set either PENGE_DB_URL or PENGE_DB_URL_FILE, not both");
  }
  if (filePath !== "") {
    return { mcpDatabaseUrlFile: validateSecretPath(filePath, "PENGE_DB_URL_FILE") };
  }
  if (directUrl !== "") {
    return { mcpDatabaseUrl: normalizePostgresUrl(directUrl) };
  }
  const databaseUrl = env.DATABASE_URL?.trim() ?? "";
  if (databaseUrl !== "") {
    return { mcpDatabaseUrl: normalizePostgresUrl(databaseUrl) };
  }
  const pgUser = env.POSTGRES_USER?.trim() ?? "";
  const pgDb = env.POSTGRES_DB?.trim() ?? "";
  if (pgUser !== "" && env.POSTGRES_PASSWORD !== undefined && pgDb !== "") {
    const pgHost = env.POSTGRES_HOST?.trim() || "127.0.0.1";
    const pgPort = integer(env, "POSTGRES_PORT", 5432);
    return {
      mcpDatabaseUrl: `postgresql://${encodeURIComponent(pgUser)}:${encodeURIComponent(env.POSTGRES_PASSWORD)}@${pgHost}:${pgPort}/${encodeURIComponent(pgDb)}`,
    };
  }
  throw new ChatConfigError(
    "local mode requires PENGE_DB_URL, DATABASE_URL, PENGE_DB_URL_FILE, or POSTGRES_USER/POSTGRES_PASSWORD/POSTGRES_DB",
  );
}

function resolveLocalRedactFlag(env: NodeJS.ProcessEnv): boolean {
  const raw = env.PENGE_MCP_REDACT_TEXT;
  if (raw === undefined || raw === "" || raw === "0") {
    return false;
  }
  if (raw === "1") {
    return true;
  }
  throw new ChatConfigError("PENGE_MCP_REDACT_TEXT must be 0, 1, or unset");
}

function resolveLocalGitHubToken(env: NodeJS.ProcessEnv): string | undefined {
  const tokenFile = env.PENGE_CHAT_GITHUB_TOKEN_FILE?.trim() ?? "";
  const directToken = env.PENGE_CHAT_GITHUB_TOKEN?.trim() ?? "";
  if (tokenFile !== "" && directToken !== "") {
    throw new ChatConfigError(
      "Set either PENGE_CHAT_GITHUB_TOKEN or PENGE_CHAT_GITHUB_TOKEN_FILE, not both",
    );
  }
  if (tokenFile !== "") {
    const content = readFileSync(
      validateSecretPath(tokenFile, "PENGE_CHAT_GITHUB_TOKEN_FILE"),
      "utf8",
    ).trim();
    if (content === "") {
      throw new ChatConfigError("PENGE_CHAT_GITHUB_TOKEN_FILE must not be empty");
    }
    return content;
  }
  for (const key of [
    "PENGE_CHAT_GITHUB_TOKEN",
    "COPILOT_GITHUB_TOKEN",
    "GH_TOKEN",
    "GITHUB_TOKEN",
  ] as const) {
    const candidate = env[key]?.trim();
    if (candidate !== undefined && candidate !== "") {
      return candidate;
    }
  }
  return undefined;
}

function parseValidatedConfig(raw: unknown): ChatConfig {
  const parsed = ChatConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "config"}: ${issue.message}`)
      .join("; ");
    throw new ChatConfigError(`invalid chat config: ${detail}`);
  }
  return parsed.data;
}

function resolveLocalMcpLaunch(env: NodeJS.ProcessEnv): {
  mcpCommand: string;
  mcpArgs: string[];
} {
  if (env.PENGE_CHAT_MCP_COMMAND !== undefined || env.PENGE_CHAT_MCP_ARGS !== undefined) {
    return {
      mcpCommand: env.PENGE_CHAT_MCP_COMMAND ?? "pnpm",
      mcpArgs: (env.PENGE_CHAT_MCP_ARGS ?? "--silent,--filter,@penge/mcp,start").split(","),
    };
  }
  const localTsxBin = join(REPO_ROOT, "apps/mcp/node_modules/.bin/tsx");
  const localMcpEntry = join(REPO_ROOT, "apps/mcp/src/index.ts");
  if (existsSync(localTsxBin) && existsSync(localMcpEntry)) {
    return {
      mcpCommand: localTsxBin,
      mcpArgs: [localMcpEntry],
    };
  }
  const compiledMcpEntry = join(REPO_ROOT, "apps/mcp/dist/index.js");
  if (existsSync(compiledMcpEntry)) {
    return {
      mcpCommand: process.execPath,
      mcpArgs: [compiledMcpEntry],
    };
  }
  return {
    mcpCommand: "pnpm",
    mcpArgs: ["--silent", "--filter", "@penge/mcp", "exec", "tsx", "src/index.ts"],
  };
}

function resolveLocalSkillsDirectory(env: NodeJS.ProcessEnv): string | undefined {
  const configured = env.PENGE_CHAT_SKILLS_DIR?.trim();
  if (configured !== undefined && configured !== "") {
    return configured;
  }
  const bundled = join(REPO_ROOT, "apps/chat/skills");
  return existsSync(bundled) ? bundled : undefined;
}

function resolveOptionalChatHistoryDatabaseUrl(env: NodeJS.ProcessEnv): string | undefined {
  const filePath = env.PENGE_CHAT_DATABASE_URL_FILE?.trim() ?? "";
  const directUrl = env.PENGE_CHAT_DATABASE_URL?.trim() ?? "";
  if (filePath !== "" && directUrl !== "") {
    throw new ChatConfigError(
      "Set either PENGE_CHAT_DATABASE_URL or PENGE_CHAT_DATABASE_URL_FILE, not both",
    );
  }
  if (filePath !== "") {
    const content = readFileSync(
      validateSecretPath(filePath, "PENGE_CHAT_DATABASE_URL_FILE"),
      "utf8",
    ).trim();
    if (content === "") {
      throw new ChatConfigError("PENGE_CHAT_DATABASE_URL_FILE must not be empty");
    }
    return normalizePostgresUrl(content);
  }
  if (directUrl !== "") {
    return normalizePostgresUrl(directUrl);
  }
  return undefined;
}

function loadLocalConfig(env: NodeJS.ProcessEnv): ChatConfig {
  const mcpWorkingDirectory = env.PENGE_CHAT_MCP_WORKING_DIRECTORY?.trim() || REPO_ROOT;
  const mcpLaunch = resolveLocalMcpLaunch(env);
  const financeDb = resolveLocalFinanceDatabase(env);
  const model = env.PENGE_CHAT_MODEL?.trim() || AUTO_MODEL;
  const localGitHubToken = resolveLocalGitHubToken(env);
  const allowContainerBind = optionalFlag(env, "PENGE_CHAT_ALLOW_CONTAINER_BIND");
  const trustLocalProxyUser = optionalFlag(env, "PENGE_CHAT_TRUST_LOCAL_PROXY_USER");
  const mcpKnowledgeDir =
    env.PENGE_CHAT_MCP_KNOWLEDGE_DIR?.trim() || env.PENGE_KNOWLEDGE_DIR?.trim() || undefined;
  const skillsDirectory = resolveLocalSkillsDirectory(env);
  const chatHistoryDatabaseUrl = resolveOptionalChatHistoryDatabaseUrl(env);
  const raw = {
    runtimeMode: "local" as const,
    allowContainerBind,
    trustLocalProxyUser,
    httpHost: env.PENGE_CHAT_HTTP_HOST ?? "127.0.0.1",
    httpPort: integer(env, "PENGE_CHAT_HTTP_PORT", 3000),
    httpSocketPath: env.PENGE_CHAT_HTTP_SOCKET_PATH,
    publicApiBase: env.PENGE_CHAT_PUBLIC_API_BASE ?? "http://127.0.0.1:5173/ask/api/",
    publicAppOrigin: env.PENGE_CHAT_PUBLIC_APP_ORIGIN ?? "http://127.0.0.1:5173",
    trustedProxyIssuer: "local",
    identityPepper: "l".repeat(32),
    proxySharedSecret: "l".repeat(32),
    tokenEncryptionKeyring: {
      currentKeyId: "local",
      keys: {
        local: Buffer.alloc(32, 0).toString("base64"),
      },
    },
    githubClientId: "local",
    githubClientSecret: "local",
    githubOAuthAuthorizeUrl:
      env.PENGE_CHAT_GITHUB_AUTHORIZE_URL ?? "https://github.com/login/oauth/authorize",
    githubOAuthTokenUrl:
      env.PENGE_CHAT_GITHUB_TOKEN_URL ?? "https://github.com/login/oauth/access_token",
    githubApiUrl: env.PENGE_CHAT_GITHUB_API_URL ?? "https://api.github.com",
    ...(localGitHubToken !== undefined ? { localGitHubToken } : {}),
    model,
    fallbackModel: undefined,
    productionEnabled:
      env.PENGE_CHAT_ENABLE_PRODUCTION === undefined
        ? true
        : optionalFlag(env, "PENGE_CHAT_ENABLE_PRODUCTION"),
    enableWebSearch:
      env.PENGE_CHAT_ENABLE_WEB_SEARCH === undefined
        ? true
        : optionalFlag(env, "PENGE_CHAT_ENABLE_WEB_SEARCH"),
    mcpToolContractVersion: env.PENGE_CHAT_MCP_TOOL_CONTRACT_VERSION ?? MCP_TOOL_CONTRACT_VERSION,
    ...mcpLaunch,
    mcpWorkingDirectory,
    ...financeDb,
    mcpRedactText: resolveLocalRedactFlag(env),
    mcpDuckdbPath:
      env.PENGE_CHAT_MCP_DUCKDB_PATH ??
      env.PENGE_DUCKDB_PATH ??
      join(mcpWorkingDirectory, "data/penge.duckdb"),
    mcpVaultRoot:
      env.PENGE_CHAT_MCP_VAULT_ROOT ??
      env.PENGE_VAULT_ROOT ??
      join(mcpWorkingDirectory, "data/vault"),
    ...(mcpKnowledgeDir !== undefined ? { mcpKnowledgeDir } : {}),
    ...(skillsDirectory !== undefined ? { skillsDirectory } : {}),
    mcpSimInputsDir:
      env.PENGE_CHAT_MCP_SIM_INPUTS_DIR ??
      env.PENGE_SIM_INPUTS_DIR ??
      join(mcpWorkingDirectory, "data/sim"),
    mcpTaxInputsDir:
      env.PENGE_CHAT_MCP_TAX_INPUTS_DIR ??
      env.PENGE_TAX_INPUTS_DIR ??
      join(mcpWorkingDirectory, "data/tax"),
    mcpLogDir:
      env.PENGE_CHAT_MCP_LOG_DIR ?? env.PENGE_MCP_LOG_DIR ?? join(mcpWorkingDirectory, "logs/mcp"),
    databaseUrl:
      chatHistoryDatabaseUrl ?? financeDb.mcpDatabaseUrl ?? "postgresql://127.0.0.1:5432/penge",
    ...(chatHistoryDatabaseUrl !== undefined ? { chatHistoryDatabaseUrl } : {}),
    databaseRole: env.PENGE_CHAT_DATABASE_ROLE ?? "penge_chat_oauth",
    copilotBaseDirectory:
      env.PENGE_CHAT_COPILOT_BASE_DIRECTORY ?? join(tmpdir(), "penge-chat-local"),
    requestTimeoutMs: integer(env, "PENGE_CHAT_REQUEST_TIMEOUT_MS", 300_000),
    idleTimeoutMs: integer(env, "PENGE_CHAT_IDLE_TIMEOUT_MS", 180_000),
    httpRequestTimeoutMs: integer(env, "PENGE_CHAT_HTTP_REQUEST_TIMEOUT_MS", 15_000),
    maxConcurrentSessions: integer(env, "PENGE_CHAT_MAX_CONCURRENT_SESSIONS", 4),
    maxConcurrentSessionsPerActor: integer(env, "PENGE_CHAT_MAX_CONCURRENT_SESSIONS_PER_ACTOR", 2),
  };
  return parseValidatedConfig(raw);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ChatConfig {
  const runtimeMode = parseRuntimeMode(env);
  if (env.PENGE_CHAT_FALLBACK_MODEL !== undefined) {
    throw new ChatConfigError("PENGE_CHAT_FALLBACK_MODEL must be unset");
  }
  if (
    env.PENGE_CHAT_HTTP_SOCKET_PATH !== undefined &&
    (env.PENGE_CHAT_HTTP_HOST !== undefined || env.PENGE_CHAT_HTTP_PORT !== undefined)
  ) {
    throw new ChatConfigError("Unix socket and TCP listener configuration are mutually exclusive");
  }
  if (runtimeMode === "local") {
    return loadLocalConfig(env);
  }
  if (optionalFlag(env, "PENGE_CHAT_ALLOW_CONTAINER_BIND")) {
    throw new ChatConfigError("PENGE_CHAT_ALLOW_CONTAINER_BIND is forbidden in isolated mode");
  }
  if (optionalFlag(env, "PENGE_CHAT_ENABLE_WEB_SEARCH")) {
    throw new ChatConfigError("PENGE_CHAT_ENABLE_WEB_SEARCH is forbidden in isolated mode");
  }
  if (optionalFlag(env, "PENGE_CHAT_TRUST_LOCAL_PROXY_USER")) {
    throw new ChatConfigError("PENGE_CHAT_TRUST_LOCAL_PROXY_USER is forbidden in isolated mode");
  }

  const model = env.PENGE_CHAT_MODEL;
  if (model !== HYDRAFUSION_MODEL) {
    throw new ChatConfigError(`PENGE_CHAT_MODEL must be exactly ${HYDRAFUSION_MODEL}`);
  }

  const raw = {
    runtimeMode: "isolated" as const,
    httpHost: env.PENGE_CHAT_HTTP_HOST ?? "127.0.0.1",
    httpPort: integer(env, "PENGE_CHAT_HTTP_PORT", 3000),
    httpSocketPath: env.PENGE_CHAT_HTTP_SOCKET_PATH,
    publicApiBase: required(env, "PENGE_CHAT_PUBLIC_API_BASE"),
    publicAppOrigin: required(env, "PENGE_CHAT_PUBLIC_APP_ORIGIN"),
    trustedProxyIssuer: required(env, "PENGE_CHAT_TRUSTED_PROXY_ISSUER"),
    identityPepper: secretFile(env, "PENGE_CHAT_IDENTITY_PEPPER"),
    proxySharedSecret: secretFile(env, "PENGE_CHAT_PROXY_SHARED_SECRET"),
    tokenEncryptionKeyring: keyringFile(env),
    githubClientId: required(env, "PENGE_CHAT_GITHUB_CLIENT_ID"),
    githubClientSecret: secretFile(env, "PENGE_CHAT_GITHUB_CLIENT_SECRET"),
    githubOAuthAuthorizeUrl:
      env.PENGE_CHAT_GITHUB_AUTHORIZE_URL ?? "https://github.com/login/oauth/authorize",
    githubOAuthTokenUrl:
      env.PENGE_CHAT_GITHUB_TOKEN_URL ?? "https://github.com/login/oauth/access_token",
    githubApiUrl: env.PENGE_CHAT_GITHUB_API_URL ?? "https://api.github.com",
    model,
    fallbackModel: undefined,
    productionEnabled: optionalFlag(env, "PENGE_CHAT_ENABLE_PRODUCTION"),
    enableWebSearch: false,
    trustLocalProxyUser: false,
    mcpToolContractVersion: env.PENGE_CHAT_MCP_TOOL_CONTRACT_VERSION ?? MCP_TOOL_CONTRACT_VERSION,
    mcpCommand: env.PENGE_CHAT_MCP_COMMAND ?? "pnpm",
    mcpArgs: (env.PENGE_CHAT_MCP_ARGS ?? "--filter,@penge/mcp,start").split(","),
    mcpWorkingDirectory: required(env, "PENGE_CHAT_MCP_WORKING_DIRECTORY"),
    mcpDatabaseUrlFile: secretFilePath(env, "PENGE_DB_URL"),
    mcpRedactText: true,
    mcpDuckdbPath: required(env, "PENGE_CHAT_MCP_DUCKDB_PATH"),
    mcpVaultRoot: required(env, "PENGE_CHAT_MCP_VAULT_ROOT"),
    ...(env.PENGE_CHAT_MCP_SIM_INPUTS_DIR !== undefined
      ? { mcpSimInputsDir: env.PENGE_CHAT_MCP_SIM_INPUTS_DIR }
      : {}),
    ...(env.PENGE_CHAT_MCP_TAX_INPUTS_DIR !== undefined
      ? { mcpTaxInputsDir: env.PENGE_CHAT_MCP_TAX_INPUTS_DIR }
      : {}),
    mcpLogDir: required(env, "PENGE_CHAT_MCP_LOG_DIR"),
    databaseUrl: secretFile(env, "PENGE_CHAT_DATABASE_URL"),
    databaseRole: env.PENGE_CHAT_DATABASE_ROLE ?? "penge_chat_oauth",
    copilotBaseDirectory: required(env, "PENGE_CHAT_COPILOT_BASE_DIRECTORY"),
    requestTimeoutMs: integer(env, "PENGE_CHAT_REQUEST_TIMEOUT_MS", 120_000),
    idleTimeoutMs: integer(env, "PENGE_CHAT_IDLE_TIMEOUT_MS", 180_000),
    httpRequestTimeoutMs: integer(env, "PENGE_CHAT_HTTP_REQUEST_TIMEOUT_MS", 15_000),
    maxConcurrentSessions: integer(env, "PENGE_CHAT_MAX_CONCURRENT_SESSIONS", 2),
    maxConcurrentSessionsPerActor: integer(env, "PENGE_CHAT_MAX_CONCURRENT_SESSIONS_PER_ACTOR", 1),
  };

  return parseValidatedConfig(raw);
}
