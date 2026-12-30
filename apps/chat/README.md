# Penge chat service

`@penge/chat` provides the Ask Penge Copilot SDK backend in two explicit runtime modes:

- **Default `isolated` mode (`PENGE_CHAT_RUNTIME_MODE=isolated` or unset):** the multi-user self-hosted backend from issue #346 ([ADR-0055](../../docs/decisions/0055-isolated-multi-user-chat-runtime.md)). It binds an immutable Google oauth2-proxy subject to a separate per-user GitHub OAuth grant, runs the Copilot SDK in `mode: "empty"` with exact model `hydrafusion`, and exposes only accepted read-only Penge MCP tools over a local stdio child.
- **Local owner mode (`PENGE_CHAT_RUNTIME_MODE=local`):** single-owner financial analysis ([ADR-0058](../../docs/decisions/0058-local-copilot-sdk-financial-analysis.md), [ADR-0059](../../docs/decisions/0059-self-hosted-copilot-sdk-chat-container.md)). It connects to the Penge PostgreSQL database via `@penge/mcp`, authenticates using a GitHub Copilot token (`PENGE_CHAT_GITHUB_TOKEN_FILE`, `COPILOT_GITHUB_TOKEN`, or local `gh auth login`), allows unrestricted model selection (`PENGE_CHAT_MODEL=auto` by default, or any Copilot-supported model ID), and disables MCP free-text masking by default (`PENGE_MCP_REDACT_TEXT=0`) while keeping every financial calculation inside deterministic read-only MCP tools with parallel EUR and DKK reporting.

## Quick start (local financial analysis)

Ask a one-shot financial question directly from the terminal:

```bash
just ask "What is our current household net worth and monthly savings rate in EUR and DKK?"
just ask --model claude-sonnet-4.6 "Summarize top merchant categories over the past 12 months"
just ask --language de "Wie hoch ist unser Nettovermögen in EUR und DKK?"
```

`--language de` asks for a German answer; `--language en` (or no flag) keeps the default English answer.

Or run the local Ask Penge HTTP/SSE backend + WebUI on loopback:

```bash
# Terminal 1: start @penge/chat in local mode on http://127.0.0.1:3000
just chat-local

# Terminal 2: start Vite WebUI on http://127.0.0.1:5173/ask (proxying /ask/api -> :3000)
just web-ui-ask-local
```

Local mode environment variables (all optional when `.env` defines `POSTGRES_*` or `DATABASE_URL` and local Copilot auth is active):

| Variable                                                | Default                | Purpose                                                                          |
| ------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------- |
| `PENGE_CHAT_RUNTIME_MODE`                               | `isolated`             | Set to `local` for unrestricted local owner mode                                 |
| `PENGE_CHAT_MODEL`                                      | `auto` (in `local`)    | `"auto"` or any Copilot SDK model ID (e.g. `claude-sonnet-4.6`, `gpt-5.4`)       |
| `PENGE_DB_URL_FILE` / `PENGE_DB_URL` / `DATABASE_URL`   | `.env`                 | Read-only finance DB connection forwarded only to `@penge/mcp`                   |
| `PENGE_CHAT_GITHUB_TOKEN_FILE` / `COPILOT_GITHUB_TOKEN` | logged-in Copilot user | Owner-only (`0400`/`0600`) secret file or explicit GitHub Copilot token          |
| `PENGE_MCP_REDACT_TEXT`                                 | `0` (in `local`)       | Set to `1` to re-enable heuristic free-text masking locally                      |
| `PENGE_CHAT_HTTP_HOST` / `PENGE_CHAT_HTTP_PORT`         | `127.0.0.1` / `3000`   | Loopback HTTP listener (`0.0.0.0` only with `PENGE_CHAT_ALLOW_CONTAINER_BIND=1`) |

## Isolated multi-user mode (`PENGE_CHAT_RUNTIME_MODE=isolated`)

Production in `isolated` mode is deliberately disabled unless `PENGE_CHAT_ENABLE_PRODUCTION=1`.
Each actor's Copilot Fusion availability (exact model ID `hydrafusion`) requires an actor-authenticated SDK session and a fresh session-scoped model list containing exactly one matching model with an explicitly enabled policy.
Missing, disabled, unconfigured, or ambiguous policy fails closed; no fallback is configured.

## Trust boundaries

- Development TCP accepts only `127.0.0.1`, `localhost`, or `::1`; production requires the mutually exclusive Unix socket transport.
- The socket directory must be service-owned with mode `2750`, and the socket uses mode `0660`; any pre-existing path blocks startup.
- The reverse proxy must overwrite `X-Penge-Auth-Issuer`, `X-Penge-Auth-Subject`, and `X-Penge-Proxy-Secret`.
- State-changing requests require the configured application origin; chat and stop bodies require `application/json`.
- `X-Penge-Auth-Subject` is the immutable Google subject, not email or display name.
- The browser never supplies an actor or household-member ID.
- GitHub access and refresh tokens, OAuth state, and the PKCE verifier are encrypted with versioned AES-256-GCM envelopes.
- Per-actor PostgreSQL advisory locks serialize refresh and link changes across service processes.
- OAuth callback state deletion commits before exchange while the actor lock remains held, so failed callbacks cannot reuse one-time state.
- Unlink removes pending OAuth states and completes after any in-flight callback, then cancels active streams with a terminal event.
- Database waits are bounded, idle pool failures trigger controlled shutdown, and readiness probes share chat concurrency limits.
- Copilot session files are bounded process memory, persistent SDK workspaces are disabled, and teardown retains no prompt or transcript.
- Isolated sessions carry no system message unless the request selects `language: "de"`; then the SDK `append` mode adds only the fixed German answer instruction, keeping SDK-managed safety sections, and caller text never enters it.
- Audit and request logs use fixed identifiers only; model-controlled argument names, values, and request paths are not retained.
- The `penge_chat_oauth` database role is checked at startup against the dedicated chat database and may access only the three chat tables.
- The finance MCP child receives only `PENGE_DB_URL_FILE`; database credentials are never rematerialized into its environment.
- MCP audit attribution uses derived `actor_<ULID>` and `session_<ULID>` pseudonyms, never trusted identity claims or internal IDs.

## Mounted secrets

Secret contents are never accepted directly from environment variables.
Podman mounts each secret as an owner-only (`0600`) regular file and supplies these paths:

| Variable                               | File contents                                                    |
| -------------------------------------- | ---------------------------------------------------------------- |
| `PENGE_CHAT_IDENTITY_PEPPER_FILE`      | At least 32 random characters used for actor/state HMAC          |
| `PENGE_CHAT_PROXY_SHARED_SECRET_FILE`  | At least 32 random characters also injected by the trusted proxy |
| `PENGE_CHAT_GITHUB_CLIENT_SECRET_FILE` | GitHub OAuth client secret                                       |
| `PENGE_CHAT_TOKEN_KEYRING_FILE`        | Versioned JSON keyring shown below                               |
| `PENGE_CHAT_DATABASE_URL_FILE`         | Dedicated OAuth database URL                                     |
| `PENGE_DB_URL_FILE`                    | Finance MCP database URL passed by file path to the child        |

```json
{
  "currentKeyId": "2026-10-v2",
  "keys": {
    "2026-09-v1": "<base64 32-byte retained key>",
    "2026-10-v2": "<base64 32-byte current key>"
  }
}
```

Rotate by adding the new key, changing `currentKeyId`, restarting, and retaining old keys until every stored envelope has been refreshed or re-encrypted.

## Non-secret configuration

Required values include `PENGE_CHAT_MODEL=hydrafusion`, proxy issuer, GitHub client ID, MCP working/log/vault paths, Copilot base directory, and `PENGE_CHAT_MCP_TOOL_CONTRACT_VERSION=adr-0076-v1`.
In `local` mode (`PENGE_CHAT_RUNTIME_MODE=local`), Copilot built-in public web lookup (`web_fetch`, `web_search` with HTTPS/SSRF/PII URL guards per ADR-0075 and `onPreToolUse` PII hooks + isolated `tax-law-researcher` subagent per ADR-0076) is enabled by default and can be disabled with `PENGE_CHAT_ENABLE_WEB_SEARCH=0`; enabling web search or `PENGE_CHAT_TRUST_LOCAL_PROXY_USER=1` in `isolated` mode is rejected at startup.
Optional `PENGE_CHAT_DATABASE_URL` / `PENGE_CHAT_DATABASE_URL_FILE` enables indefinite per-user PostgreSQL conversation persistence in `local` mode (`GET/PATCH/DELETE /v1/conversations`), and `PENGE_CHAT_MCP_KNOWLEDGE_DIR` exposes a read-only Open Knowledge Format (OKF) directory via `list_knowledge_concepts` and `read_knowledge_concept`.
`PENGE_CHAT_PUBLIC_API_BASE` is the trailing-slash external HTTPS API base and may contain a proxy prefix such as `https://host/ask/api/`.
`PENGE_CHAT_PUBLIC_APP_ORIGIN` contains only the external browser origin used to redirect to `/ask`.
Both are intentionally separate from the loopback-only `PENGE_CHAT_HTTP_HOST`.
For the proposed production socket transport, set `PENGE_CHAT_HTTP_SOCKET_PATH` to an absolute normalized path ending in `chat.sock` and leave `PENGE_CHAT_HTTP_HOST` and `PENGE_CHAT_HTTP_PORT` unset.
The socket parent and its ancestors must not be symlinks or replaceable by untrusted users.
Only the trusted service identity may write the socket directory, including throughout shutdown; nginx and untrusted processes must not share that UID.
Do not delete an existing path automatically; verify the service is stopped and follow the reviewed operator recovery procedure.

## Browser API

All routes except `/health` require the trusted proxy headers.

| Method   | Route                    | Result                                                                                                                   |
| -------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `GET`    | `/v1/auth/status`        | `{github:{state,login},model:{id:"hydrafusion",available},featureEnabled}`                                               |
| `GET`    | `/oauth/github/start`    | Redirect to GitHub OAuth with one-time state and S256 PKCE                                                               |
| `GET`    | `/oauth/github/callback` | Consume state and redirect to `<PENGE_CHAT_PUBLIC_APP_ORIGIN>/ask?github=linked`                                         |
| `DELETE` | `/v1/auth/github`        | Delete the actor's OAuth link and invalidate cached model availability                                                   |
| `POST`   | `/v1/chat`               | Ask Penge `1.0` SSE; response header `X-Penge-Chat-Session-Id` identifies the immediately registered actor-owned session |
| `POST`   | `/v1/chat/stop`          | Stop only the authenticated actor's session                                                                              |

`POST /v1/chat` accepts exactly `{"question": string, "language"?: "en" | "de"}`.
`question` is trimmed and must contain 1 to 8,000 characters.
`language` is optional: absent or `"en"` keeps the default English session configuration, and `"de"` appends a fixed, server-owned instruction to answer in German.
The German instruction keeps account names, merchant names, Danish and German product and tax terms, currency codes, and every figure from Penge MCP tool output unchanged; only the prose and the number style follow German conventions.
Any other `language` value or any extra field returns `400 invalid_request` before a session starts.
Server-generated texts such as completion summaries, evidence summaries, and error messages stay English.

The schema-only chat migration has its own Alembic configuration at `apps/chat/alembic.ini`.
Database and role creation, grants, backup, and restore remain deployment-owned; the global finance Alembic chain never creates chat tables or alters chat-role privileges.

See [ADR-0055](../../docs/decisions/0055-isolated-multi-user-chat-runtime.md), [ADR-0058](../../docs/decisions/0058-local-copilot-sdk-financial-analysis.md), and the [chat runtime runbook](../../docs/runbook/chat-runtime.md).
