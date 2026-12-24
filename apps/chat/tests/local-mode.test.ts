import type { CopilotClientOptions, SessionEvent } from "@github/copilot-sdk";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";

import { runAskCli, parseAskCliArgs } from "../src/askCli.js";
import { loadConfig } from "../src/config.js";
import { GERMAN_ANSWER_INSTRUCTION } from "../src/language.js";
import { buildMcpServerConfig, verifyMcpServerContract } from "../src/mcp.js";
import { LocalCopilotAuthFlow, LocalTokenService } from "../src/oauth.js";
import { ChatRuntime } from "../src/runtime.js";
import { buildSessionConfig, GitHubCopilotRuntime } from "../src/sdk.js";
import { startChatServer } from "../src/server.js";
import { InMemoryChatStore } from "../src/store.js";
import { comparableSessionConfig } from "./helpers.js";

function localConfig(overrides: NodeJS.ProcessEnv = {}) {
  return {
    ...loadConfig({
      PENGE_CHAT_RUNTIME_MODE: "local",
      PENGE_DB_URL: "postgresql://penge:synthetic@127.0.0.1:5432/penge",
      PENGE_CHAT_MCP_WORKING_DIRECTORY: "/srv/penge",
      ...overrides,
    }),
    httpPort: 0,
  };
}

describe("local Copilot SDK mode", () => {
  it("configures unrestricted model selection, unredacted local MCP env, and EUR/DKK grounding", () => {
    const autoCfg = localConfig();
    const autoSession = buildSessionConfig(autoCfg, "local-owner", "session-auto");
    expect(autoSession.model).toBeUndefined();
    expect(autoSession.allowedModels).toBeUndefined();
    expect(autoSession.gitHubTokenProvider).toBeUndefined();
    expect(autoSession.systemMessage).toEqual({
      mode: "append",
      content: expect.stringContaining("EUR and DKK"),
    });
    const pengeServer = autoSession.mcpServers?.penge;
    expect(pengeServer).toMatchObject({
      type: "stdio",
      env: expect.objectContaining({
        PENGE_DB_URL: "postgresql://penge:synthetic@127.0.0.1:5432/penge",
        PENGE_MCP_REDACT_TEXT: "0",
      }),
    });
    if (pengeServer === undefined || !("env" in pengeServer)) {
      throw new Error("expected stdio MCP server configuration");
    }
    expect(pengeServer.env).not.toHaveProperty("PENGE_DB_URL_FILE");

    const explicitCfg = localConfig({ PENGE_CHAT_MODEL: "claude-sonnet-4.6" });
    const explicitSession = buildSessionConfig(explicitCfg, "local-owner", "session-explicit");
    expect(explicitSession.model).toBe("claude-sonnet-4.6");
    expect(explicitSession.allowedModels).toEqual(["claude-sonnet-4.6"]);

    const previousPython = process.env.PENGE_PYTHON;
    process.env.PENGE_PYTHON = "/opt/penge-venv/bin/python3";
    try {
      const containerSession = buildSessionConfig(autoCfg, "local-owner", "session-container");
      const containerMcp = containerSession.mcpServers?.penge;
      if (containerMcp === undefined || !("env" in containerMcp)) {
        throw new Error("expected stdio MCP server configuration");
      }
      expect(containerMcp.env).toMatchObject({
        PENGE_PYTHON: "/opt/penge-venv/bin/python3",
      });
    } finally {
      if (previousPython === undefined) {
        delete process.env.PENGE_PYTHON;
      } else {
        process.env.PENGE_PYTHON = previousPython;
      }
    }
  });

  it("appends the German answer instruction after the local financial system message", () => {
    const cfg = localConfig();
    const baseline = buildSessionConfig(cfg, "local-owner", "session-language");
    const localSystemMessage = baseline.systemMessage?.content;
    expect(localSystemMessage).toContain("EUR and DKK");
    expect(localSystemMessage).not.toContain(GERMAN_ANSWER_INSTRUCTION);
    const english = buildSessionConfig(cfg, "local-owner", "session-language", undefined, "en");
    expect(comparableSessionConfig(english)).toEqual(comparableSessionConfig(baseline));

    const german = buildSessionConfig(cfg, "local-owner", "session-language", undefined, "de");
    expect(german.systemMessage).toEqual({
      mode: "append",
      content: `${localSystemMessage} ${GERMAN_ANSWER_INSTRUCTION}`,
    });
    const { systemMessage: _systemMessage, ...germanRest } = comparableSessionConfig(german);
    const { systemMessage: _baselineSystemMessage, ...baselineRest } =
      comparableSessionConfig(baseline);
    expect(germanRest).toEqual(baselineRest);
  });

  it("uses logged-in Copilot auth without leaking Postgres credentials into the SDK runtime env", async () => {
    const previousPassword = process.env.POSTGRES_PASSWORD;
    const previousDbUrl = process.env.PENGE_DB_URL;
    process.env.POSTGRES_PASSWORD = "super-secret-pg-password";
    process.env.PENGE_DB_URL = "postgresql://penge:super-secret-pg-password@127.0.0.1:5432/penge";
    let capturedOptions: CopilotClientOptions | undefined;

    try {
      const runtime = new GitHubCopilotRuntime(localConfig(), (options) => {
        capturedOptions = options;
        return {
          start: async () => undefined,
          getAuthStatus: async () => ({
            isAuthenticated: true,
            authType: "gh-cli",
            login: "local-dev",
          }),
          createSession: async () => ({
            rpc: {
              model: {
                list: async () => ({
                  list: [{ id: "claude-sonnet-4.6", policy: { state: "enabled" } }],
                }),
              },
            },
            send: async () => undefined,
            abort: async () => undefined,
            disconnect: async () => undefined,
            on: () => () => undefined,
          }),
          stop: async () => [],
          forceStop: async () => undefined,
        };
      });

      const authStatus = await runtime.probeLocalAuth();
      expect(authStatus).toEqual({ state: "linked", login: "local-dev" });
      expect(capturedOptions?.useLoggedInUser).toBe(true);
      expect(capturedOptions?.connection).toBeDefined();
      const connectionJson = JSON.stringify(capturedOptions?.connection);
      expect(connectionJson).not.toContain("super-secret-pg-password");

      const run = await runtime.createRun({
        actorId: "local-owner",
        sessionId: "local-session-1",
        sink: { onEvent: () => undefined },
      });
      await run.close();
    } finally {
      if (previousPassword === undefined) {
        delete process.env.POSTGRES_PASSWORD;
      } else {
        process.env.POSTGRES_PASSWORD = previousPassword;
      }
      if (previousDbUrl === undefined) {
        delete process.env.PENGE_DB_URL;
      } else {
        process.env.PENGE_DB_URL = previousDbUrl;
      }
    }
  });

  it("serves local HTTP status and SSE chat without reverse-proxy headers while rejecting cross-site origins", async () => {
    const config = {
      ...loadConfig({
        PENGE_CHAT_RUNTIME_MODE: "local",
        PENGE_CHAT_HTTP_HOST: "127.0.0.1",
        PENGE_DB_URL: "postgresql://penge:synthetic@127.0.0.1:5432/penge",
      }),
      httpPort: 0,
    };
    const store = new InMemoryChatStore();
    const copilot = new GitHubCopilotRuntime(config, () => ({
      start: async () => undefined,
      getAuthStatus: async () => ({
        isAuthenticated: true,
        authType: "user",
        login: "autoditac",
      }),
      createSession: async () => {
        let listener: ((event: SessionEvent) => void) | undefined;
        return {
          rpc: {
            model: {
              list: async () => ({
                list: [{ id: "gpt-5.4", policy: { state: "enabled" } }],
              }),
            },
          },
          send: async () => {
            listener?.({
              id: crypto.randomUUID(),
              parentId: null,
              timestamp: new Date().toISOString(),
              ephemeral: true,
              type: "assistant.message_delta",
              data: {
                messageId: "m1",
                deltaContent: "Household net worth is 100,000.00 EUR / 746,000.00 DKK.",
              },
            });
            listener?.({
              id: crypto.randomUUID(),
              parentId: null,
              timestamp: new Date().toISOString(),
              ephemeral: true,
              type: "session.idle",
              data: {},
            });
          },
          abort: async () => undefined,
          disconnect: async () => undefined,
          on: (handler) => {
            listener = handler;
            return () => {
              listener = undefined;
            };
          },
        };
      },
      stop: async () => [],
      forceStop: async () => undefined,
    }));
    const runtime = new ChatRuntime(config, copilot, new LocalTokenService(), store);
    const oauth = new LocalCopilotAuthFlow(
      config,
      () => copilot.probeLocalAuth(),
      () => copilot.clearLocalAuthCache(),
    );
    const server = await startChatServer(config, {
      runtime,
      oauth,
      logger: pino({ enabled: false }),
    });

    try {
      const statusResponse = await fetch(`${server.origin}/v1/auth/status`);
      expect(statusResponse.status).toBe(200);
      await expect(statusResponse.json()).resolves.toEqual({
        authMode: "local",
        github: { state: "linked", login: "autoditac" },
        model: { id: "auto", available: true },
        featureEnabled: true,
      });

      const rejected = await fetch(`${server.origin}/v1/chat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example",
        },
        body: JSON.stringify({ question: "Summarize cashflow" }),
      });
      expect(rejected.status).toBe(403);

      const chatResponse = await fetch(`${server.origin}/v1/chat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:5173",
        },
        body: JSON.stringify({ question: "Summarize household net worth" }),
      });
      expect(chatResponse.status).toBe(200);
      const sseBody = await chatResponse.text();
      expect(sseBody).toContain("746,000.00 DKK");
      expect(sseBody).toContain('"type":"completion"');
    } finally {
      await server.close();
      await store.close();
    }
  });

  it("runs local CLI analysis with streaming output and --json mode", async () => {
    expect(parseAskCliArgs(["--model", "gpt-5.4", "What", "is", "net", "worth?"])).toEqual({
      question: "What is net worth?",
      model: "gpt-5.4",
      json: false,
      verifyMcp: false,
    });
    expect(parseAskCliArgs(["--language", "de", "Wie", "hoch?"])).toEqual({
      question: "Wie hoch?",
      language: "de",
      json: false,
      verifyMcp: false,
    });
    expect(parseAskCliArgs(["--language=en", "Net worth?"])).toMatchObject({ language: "en" });
    expect(parseAskCliArgs(["Net worth?"])).not.toHaveProperty("language");
    expect(() => parseAskCliArgs(["--language", "fr", "Net worth?"])).toThrow(/language/);
    expect(() => parseAskCliArgs(["--language"])).toThrow(/--language requires/);

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const createCopilotRuntime = vi.fn(() => ({
      createRun: async ({ sink }: { sink: { onEvent(event: SessionEvent): void } }) => ({
        send: async () => {
          sink.onEvent({
            id: crypto.randomUUID(),
            parentId: null,
            timestamp: new Date().toISOString(),
            ephemeral: true,
            type: "assistant.message_delta",
            data: { messageId: "m1", deltaContent: "Cashflow: +1,200.00 EUR (+8,952.00 DKK)." },
          });
          sink.onEvent({
            id: crypto.randomUUID(),
            parentId: null,
            timestamp: new Date().toISOString(),
            ephemeral: true,
            type: "session.idle",
            data: {},
          });
        },
        abort: async () => undefined,
        close: async () => undefined,
      }),
    }));

    const code = await runAskCli(["--model", "gpt-5.4", "Monthly cashflow?"], {
      env: {
        PENGE_DB_URL: "postgresql://penge:synthetic@127.0.0.1:5432/penge",
      },
      stdout: {
        write: (chunk) => {
          stdoutChunks.push(chunk);
          return true;
        },
      },
      stderr: {
        write: (chunk) => {
          stderrChunks.push(chunk);
          return true;
        },
      },
      createCopilotRuntime,
    });

    expect(code).toBe(0);
    expect(stdoutChunks.join("")).toBe("Cashflow: +1,200.00 EUR (+8,952.00 DKK).\n");
    expect(stderrChunks.join("")).toContain(
      "[done] coverage=partial freshness=stale model=gpt-5.4",
    );

    const jsonStdout: string[] = [];
    const jsonCode = await runAskCli(["--json", "Monthly cashflow?"], {
      env: {
        PENGE_DB_URL: "postgresql://penge:synthetic@127.0.0.1:5432/penge",
      },
      stdout: {
        write: (chunk) => {
          jsonStdout.push(chunk);
          return true;
        },
      },
      stderr: { write: () => true },
      createCopilotRuntime,
    });
    expect(jsonCode).toBe(0);
    const parsed = JSON.parse(jsonStdout.join("")) as { model: string; answer: string };
    expect(parsed.model).toBe("auto");
    expect(parsed.answer).toContain("8,952.00 DKK");

    const createRunCalls: unknown[] = [];
    for (const argv of [["Monthly cashflow?"], ["--language", "de", "Monthly cashflow?"]]) {
      const languageCode = await runAskCli(argv, {
        env: {
          PENGE_DB_URL: "postgresql://penge:synthetic@127.0.0.1:5432/penge",
        },
        stdout: { write: () => true },
        stderr: { write: () => true },
        createCopilotRuntime: () => {
          const runtime = createCopilotRuntime();
          return {
            createRun: async (options: { sink: { onEvent(event: SessionEvent): void } }) => {
              createRunCalls.push(options);
              return runtime.createRun(options);
            },
          };
        },
      });
      expect(languageCode).toBe(0);
    }
    expect(createRunCalls).toHaveLength(2);
    expect(createRunCalls[0]).not.toHaveProperty("language");
    expect(createRunCalls[1]).toMatchObject({ language: "de" });

    const helpChunks: string[] = [];
    const helpCode = await runAskCli(["--help"], {
      stdout: {
        write: (chunk) => {
          helpChunks.push(chunk);
          return true;
        },
      },
      stderr: { write: () => true },
    });
    expect(helpCode).toBe(0);
    expect(helpChunks.join("")).toContain("Usage: just ask");

    const badArgsCode = await runAskCli([], {
      stdout: { write: () => true },
      stderr: { write: () => true },
    });
    expect(badArgsCode).toBe(2);
  });

  it("spawns @penge/mcp over stdio and verifies the read-only tool contract in local mode", async () => {
    const authOk = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0]);
    const readyForQuery = Buffer.from([0x5a, 0, 0, 0, 5, 0x49]);
    const commandComplete = Buffer.from([0x43, 0, 0, 0, 7, 0x4f, 0x4b, 0x00]);

    const pgServer = net.createServer((socket) => {
      let initialized = false;
      socket.on("data", (chunk) => {
        if (!initialized) {
          initialized = true;
          socket.write(Buffer.concat([authOk, readyForQuery]));
          return;
        }
        if (chunk[0] === 0x51) {
          socket.write(Buffer.concat([commandComplete, readyForQuery]));
        } else if (chunk[0] === 0x58) {
          socket.end();
        }
      });
    });

    await new Promise<void>((resolve) => pgServer.listen(0, "127.0.0.1", resolve));
    const port = (pgServer.address() as net.AddressInfo).port;
    const tempDir = mkdtempSync(join(tmpdir(), "penge-local-mcp-test-"));
    try {
      const cfg = loadConfig({
        PENGE_CHAT_RUNTIME_MODE: "local",
        PENGE_DB_URL: `postgresql://penge:synthetic@127.0.0.1:${port}/penge_test`,
        PENGE_MCP_LOG_DIR: join(tempDir, "logs"),
      });
      await expect(verifyMcpServerContract(cfg)).resolves.toBeUndefined();
    } finally {
      await new Promise<void>((resolve) => pgServer.close(() => resolve()));
      rmSync(tempDir, { recursive: true, force: true });
    }
  }, 15_000);

  it("supports PENGE_CHAT_GITHUB_TOKEN_FILE, container wildcard bind in local mode only, and strict external HTTPS origin checks", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "penge-local-container-test-"));
    const tokenPath = join(tempDir, "copilot-token");
    writeFileSync(tokenPath, "ghu_synthetic_token_value\n", { mode: 0o600 });

    try {
      const containerCfg = loadConfig({
        PENGE_CHAT_RUNTIME_MODE: "local",
        PENGE_CHAT_ALLOW_CONTAINER_BIND: "1",
        PENGE_CHAT_HTTP_HOST: "0.0.0.0",
        PENGE_CHAT_PUBLIC_APP_ORIGIN: "https://penge.example.test",
        PENGE_CHAT_PUBLIC_API_BASE: "https://penge.example.test/ask/api/",
        PENGE_CHAT_GITHUB_TOKEN_FILE: tokenPath,
        PENGE_DB_URL: "postgresql://penge:synthetic@127.0.0.1:5432/penge",
        PENGE_CHAT_MCP_WORKING_DIRECTORY: "/srv/penge",
        PENGE_CHAT_MCP_SIM_INPUTS_DIR: "/data/sim",
        PENGE_CHAT_MCP_TAX_INPUTS_DIR: "/data/tax",
      });
      expect(containerCfg.httpHost).toBe("0.0.0.0");
      expect(containerCfg.localGitHubToken).toBe("ghu_synthetic_token_value");
      expect(buildMcpServerConfig(containerCfg, "actor", "session").env).toMatchObject({
        PENGE_SIM_INPUTS_DIR: "/data/sim",
        PENGE_TAX_INPUTS_DIR: "/data/tax",
      });

      expect(() =>
        loadConfig({
          PENGE_CHAT_RUNTIME_MODE: "local",
          PENGE_CHAT_HTTP_HOST: "0.0.0.0",
          PENGE_DB_URL: "postgresql://penge:synthetic@127.0.0.1:5432/penge",
        }),
      ).toThrow(/must be a loopback host/);

      expect(() =>
        loadConfig({
          PENGE_CHAT_RUNTIME_MODE: "local",
          PENGE_CHAT_GITHUB_TOKEN: "ghu_inline",
          PENGE_CHAT_GITHUB_TOKEN_FILE: tokenPath,
          PENGE_DB_URL: "postgresql://penge:synthetic@127.0.0.1:5432/penge",
        }),
      ).toThrow(/not both/);

      const store = new InMemoryChatStore();
      const server = await startChatServer(
        { ...containerCfg, httpHost: "127.0.0.1", httpPort: 0 },
        {
          runtime: new ChatRuntime(
            containerCfg,
            {
              createRun: async () => ({
                send: async () => undefined,
                abort: async () => undefined,
                close: async () => undefined,
              }),
            },
            new LocalTokenService(),
            store,
          ),
          oauth: new LocalCopilotAuthFlow(
            containerCfg,
            async () => ({ state: "linked", login: "owner" }),
            () => undefined,
          ),
          logger: pino({ enabled: false }),
        },
      );
      try {
        const missingOrigin = await fetch(`${server.origin}/v1/chat/stop`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sessionId: "00000000-0000-4000-8000-000000000001" }),
        });
        expect(missingOrigin.status).toBe(403);

        const wrongOrigin = await fetch(`${server.origin}/v1/chat/stop`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://evil.example.test",
          },
          body: JSON.stringify({ sessionId: "00000000-0000-4000-8000-000000000001" }),
        });
        expect(wrongOrigin.status).toBe(403);

        const matchingOrigin = await fetch(`${server.origin}/v1/chat/stop`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://penge.example.test",
          },
          body: JSON.stringify({ sessionId: "00000000-0000-4000-8000-000000000001" }),
        });
        expect(matchingOrigin.status).toBe(404);
      } finally {
        await server.close();
        await store.close();
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
