import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { loadConfig } from "../src/config.js";

const directories: string[] = [];

function secret(directory: string, name: string, content: string): string {
  const path = join(directory, name);
  writeFileSync(path, content, { mode: 0o600 });
  return path;
}

function validEnv(): NodeJS.ProcessEnv {
  const directory = mkdtempSync(join(tmpdir(), "penge-chat-config-"));
  directories.push(directory);
  return {
    PENGE_CHAT_MODEL: "hydrafusion",
    PENGE_CHAT_PUBLIC_API_BASE: "https://penge.example.test/ask/api/",
    PENGE_CHAT_PUBLIC_APP_ORIGIN: "https://penge.example.test",
    PENGE_CHAT_TRUSTED_PROXY_ISSUER: "https://accounts.google.com",
    PENGE_CHAT_IDENTITY_PEPPER_FILE: secret(directory, "identity", "i".repeat(32)),
    PENGE_CHAT_PROXY_SHARED_SECRET_FILE: secret(directory, "proxy", "p".repeat(32)),
    PENGE_CHAT_TOKEN_KEYRING_FILE: secret(
      directory,
      "keyring",
      JSON.stringify({
        currentKeyId: "v2",
        keys: {
          v1: Buffer.alloc(32, 1).toString("base64"),
          v2: Buffer.alloc(32, 2).toString("base64"),
        },
      }),
    ),
    PENGE_CHAT_GITHUB_CLIENT_ID: "client",
    PENGE_CHAT_GITHUB_CLIENT_SECRET_FILE: secret(directory, "github", "g".repeat(32)),
    PENGE_CHAT_MCP_WORKING_DIRECTORY: "/srv/penge",
    PENGE_DB_URL_FILE: secret(directory, "mcp-database-url", "postgresql://mcp@127.0.0.1/penge"),
    PENGE_CHAT_MCP_DUCKDB_PATH: "/srv/penge/data/analytics.duckdb",
    PENGE_CHAT_MCP_VAULT_ROOT: "/srv/penge/data/vault",
    PENGE_CHAT_MCP_LOG_DIR: "/srv/penge/logs/mcp",
    PENGE_CHAT_DATABASE_URL_FILE: secret(
      directory,
      "chat-database-url",
      "postgresql://penge_chat_oauth@127.0.0.1/penge_chat",
    ),
    PENGE_CHAT_COPILOT_BASE_DIRECTORY: "/run/penge-chat/copilot",
  };
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("chat config", () => {
  it("accepts loopback listener with an external HTTPS browser origin and rotated keys", () => {
    const config = loadConfig(validEnv());
    expect(config.httpHost).toBe("127.0.0.1");
    expect(config.publicApiBase).toBe("https://penge.example.test/ask/api/");
    expect(config.publicAppOrigin).toBe("https://penge.example.test");
    expect(config.mcpDatabaseUrlFile).toContain("mcp-database-url");
    expect(config.databaseUrl).toContain("/penge_chat");
    expect(Object.keys(config.tokenEncryptionKeyring.keys)).toEqual(["v1", "v2"]);
  });

  it("fails closed for malformed feature flags and fallback models", () => {
    expect(() => loadConfig({ ...validEnv(), PENGE_CHAT_ENABLE_PRODUCTION: "yes" })).toThrow(
      /must be 0, 1, or unset/,
    );
    expect(() => loadConfig({ ...validEnv(), PENGE_CHAT_FALLBACK_MODEL: "gpt-5.4" })).toThrow(
      /must be unset/,
    );
  });

  it("uses a Unix socket only when TCP listener variables are absent", () => {
    const env = validEnv();
    const socket = "/run/penge-chat/transport/chat.sock";
    expect(loadConfig({ ...env, PENGE_CHAT_HTTP_SOCKET_PATH: socket }).httpSocketPath).toBe(socket);
    expect(() => loadConfig({ ...env, PENGE_CHAT_ENABLE_PRODUCTION: "1" })).toThrow(
      /production requires the Unix socket/,
    );
    expect(() =>
      loadConfig({ ...env, PENGE_CHAT_HTTP_SOCKET_PATH: socket, PENGE_CHAT_HTTP_PORT: "3000" }),
    ).toThrow(/mutually exclusive/);
    for (const path of ["relative/chat.sock", "/run/../chat.sock", "/run/other.sock"]) {
      expect(() => loadConfig({ ...env, PENGE_CHAT_HTTP_SOCKET_PATH: path })).toThrow(
        /absolute normalized chat.sock/,
      );
    }
  });

  it("rejects insecure public origins and permissive secret files", () => {
    expect(() =>
      loadConfig({ ...validEnv(), PENGE_CHAT_PUBLIC_API_BASE: "http://penge.example.test/" }),
    ).toThrow(/HTTPS/);
    expect(() =>
      loadConfig({ ...validEnv(), PENGE_CHAT_PUBLIC_API_BASE: "https://penge.example.test/api" }),
    ).toThrow(/end with a slash/);
    const env = validEnv();
    chmodSync(env.PENGE_CHAT_IDENTITY_PEPPER_FILE!, 0o644);
    expect(() => loadConfig(env)).toThrow(/group- or world-accessible/);
  });

  it("supports unrestricted local mode over loopback TCP with .env Postgres variables", () => {
    const config = loadConfig({
      PENGE_CHAT_RUNTIME_MODE: "local",
      POSTGRES_USER: "penge",
      POSTGRES_PASSWORD: "synthetic-password",
      POSTGRES_DB: "penge",
      POSTGRES_HOST: "127.0.0.1",
      POSTGRES_PORT: "5432",
    });
    expect(config.runtimeMode).toBe("local");
    expect(config.productionEnabled).toBe(true);
    expect(config.httpSocketPath).toBeUndefined();
    expect(config.httpHost).toBe("127.0.0.1");
    expect(config.httpPort).toBe(3000);
    expect(config.model).toBe("auto");
    expect(config.mcpRedactText).toBe(false);
    expect(config.mcpDatabaseUrl).toBe(
      "postgresql://penge:synthetic-password@127.0.0.1:5432/penge",
    );
    expect(config.mcpDatabaseUrlFile).toBeUndefined();
    expect(config.mcpWorkingDirectory.endsWith("/apps/chat")).toBe(false);
    expect(config.mcpCommand).toMatch(/tsx$/);
    expect(config.mcpArgs[0]).toMatch(/apps\/mcp\/src\/index\.ts$/);
  });

  it("normalizes SQLAlchemy DATABASE_URL and accepts custom Copilot models in local mode", () => {
    const config = loadConfig({
      PENGE_CHAT_RUNTIME_MODE: "local",
      DATABASE_URL: "postgresql+psycopg://penge:secret@127.0.0.1:5432/penge",
      PENGE_CHAT_MODEL: "claude-sonnet-4.6",
      PENGE_MCP_REDACT_TEXT: "1",
      GH_TOKEN: "gho_synthetic_local_token",
    });
    expect(config.runtimeMode).toBe("local");
    expect(config.model).toBe("claude-sonnet-4.6");
    expect(config.mcpRedactText).toBe(true);
    expect(config.localGitHubToken).toBe("gho_synthetic_local_token");
    expect(config.mcpDatabaseUrl).toBe("postgresql://penge:secret@127.0.0.1:5432/penge");
  });

  it("rejects invalid runtime modes and missing local finance database configuration", () => {
    expect(() => loadConfig({ ...validEnv(), PENGE_CHAT_RUNTIME_MODE: "cloud" })).toThrow(
      /must be isolated, local, or unset/,
    );
    expect(() => loadConfig({ PENGE_CHAT_RUNTIME_MODE: "local" })).toThrow(
      /local mode requires PENGE_DB_URL/,
    );
  });
});
