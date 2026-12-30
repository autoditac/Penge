# Chat runtime operations

The Ask Penge chat service supports two explicit runtime modes:

- **Default `isolated` mode (`PENGE_CHAT_RUNTIME_MODE=isolated` or unset):** multi-user hosted mode ([ADR-0055](../decisions/0055-isolated-multi-user-chat-runtime.md)), feature-disabled by default unless all enablement gates below pass.
- **Local owner mode (`PENGE_CHAT_RUNTIME_MODE=local`):** single-owner financial analysis ([ADR-0058](../decisions/0058-local-copilot-sdk-financial-analysis.md), [ADR-0059](../decisions/0059-self-hosted-copilot-sdk-chat-container.md)) over loopback TCP, CLI (`just ask`, `just chat-local`, `just web-ui-ask-local`), or the loopback-published `penge-chat` container behind host `oauth2-proxy` using GitHub Copilot authentication, unrestricted model selection (`PENGE_CHAT_MODEL=auto` or an explicit Copilot model ID), and the deterministic read-only `@penge/mcp` server.

## Local owner operations (`PENGE_CHAT_RUNTIME_MODE=local`)

1. Ensure local PostgreSQL is running (`just up`) and migrated/built (`just migrate-up`, `just refresh-net-worth` or dbt build).
2. Ensure local GitHub Copilot authentication is active (`gh auth status` / Copilot CLI login, `COPILOT_GITHUB_TOKEN`, or `PENGE_CHAT_GITHUB_TOKEN_FILE` inside `penge-chat.container`).
3. Run terminal analysis directly with `just ask "<question>"` (pass `--model <id>` to select a specific model, `--language de` for a German answer, `--verify-mcp` to verify the 23-tool `adr-0076-v1` MCP contract before running, or `--json` for structured output). Public web lookups (`web_fetch`, `web_search` with HTTPS/SSRF/PII URL guards per [ADR-0075](../decisions/0075-ask-penge-portfolio-tools-and-web-search.md) plus `onPreToolUse` PII hooks, domain skills, and the isolated `tax-law-researcher` subagent per [ADR-0076](../decisions/0076-ask-penge-persistent-history-okf-and-skills.md)) are enabled by default in `local` mode and can be turned off with `PENGE_CHAT_ENABLE_WEB_SEARCH=0`.
4. For browser use, start `just chat-local` (`127.0.0.1:3000`) and `just web-ui-ask-local` (`http://127.0.0.1:5173/ask`).
5. Never expose a `PENGE_CHAT_RUNTIME_MODE=local` listener directly to a LAN or WAN; non-loopback `PENGE_CHAT_HTTP_HOST` values are rejected at startup unless `PENGE_CHAT_ALLOW_CONTAINER_BIND=1` is set inside a loopback-published container (`PublishPort=127.0.0.1:8002:3000`) behind an authenticated reverse proxy ([ADR-0059](../decisions/0059-self-hosted-copilot-sdk-chat-container.md)).

## Isolated multi-user enablement gate (`PENGE_CHAT_RUNTIME_MODE=isolated`)

For each linked household actor:

1. Complete GitHub OAuth using that person's own GitHub identity.
2. Verify an exact `hydrafusion` session with that actor's token provider reports one matching model with an explicitly enabled policy through the session-scoped model list.
3. Confirm the `adr-0076-v1` MCP contract is installed.
4. Confirm the MCP accepts file-only `PENGE_DB_URL_FILE` configuration.
5. Run `just chat-check` and `just chat-migration-integration`, plus process-cleanup checks.
   The integration test needs `PENGE_CHAT_MIGRATION_TEST_ADMIN_URL` for a disposable PostgreSQL superuser; it creates uniquely suffixed databases and roles, refuses to reuse existing names, and drops only resources it created.
   The lock-contention regression uses the normal five-second database timeout and a fifteen-second test deadline, so startup privilege checks do not inherit an artificially short timeout.
6. Confirm an accepted ADR amends [ADR-0005](../decisions/0005-llm-access-via-mcp-only.md) for bounded transaction-level records reaching `hydrafusion`, or that the transaction search/detail tools are removed from the chat allowlist.
7. Set `PENGE_CHAT_ENABLE_PRODUCTION=1`.

If any step fails, keep the production gate unset or `0`.
Never substitute another model.

## Readiness and failure behavior

`GET /health` is quota-free and reports whether the feature is enabled.
Production startup connects to a process-local Penge MCP child, verifies the exact registration set (including `_meta`) and every output schema with `listTools`, and closes the probe.
The SDK exposes only the reviewed chat subset, never `_meta`.
Missing or extra MCP tools fail startup.
Each authenticated status check and chat launch verifies a fresh session-scoped model list using the linked actor token.
Missing, disabled, unconfigured, or duplicate model-policy entries fail closed.
Shutdown stops new chat and readiness admission, disconnects clients, and drains in-flight request handlers and runtime cleanup before closing the chat store.

GitHub OAuth grant rejection and a rejected user token report authentication expiry.
A token refresh rejected during a status probe or chat launch reports authentication expiry (HTTP 401 or non-retryable stream `auth_expired`), even though the SDK wraps the token-provider failure.
GitHub outages, rate limits, invalid responses, and OAuth configuration errors report an upstream failure instead; do not ask users to relink solely because of an upstream failure.

## Incident response

1. Set `PENGE_CHAT_ENABLE_PRODUCTION=0` and restart the local service.
2. Confirm no Copilot or MCP child remains after the configured timeout.
3. Inspect only redacted JSON service metadata and `chat_audit_event`.
4. Do not request, export, or reconstruct prompts or transcripts; they are intentionally unavailable.
5. Revoke the affected actor's GitHub OAuth grant if credential compromise is suspected.
6. Rotate the token keyring by adding a current key while retaining prior decryption keys.

## Reverse-proxy contract

The infrastructure from issue #342 must remove client-supplied identity headers and set:

- `X-Penge-Auth-Issuer` to the exact configured Google issuer.
- `X-Penge-Auth-Subject` to the immutable Google `sub`.
- `X-Penge-Proxy-Secret` from the same mounted secret consumed by the chat service.

For development, the proxy may reach the loopback TCP listener.
The proposed production transport uses a permissioned Unix socket in a dedicated bind-mounted directory and no published chat TCP port.
Verify host/container UID and GID mapping, nginx group access, SELinux policy, and peer-container TCP isolation before activation; `keep-id` alone is not proof.
The backend rejects every existing socket path, whether stale or live.
Only after verifying the service and every listener are stopped may an authorized operator remove an identified stale socket and retry.
MCP, Copilot runtime, database, and raw tool ports remain unexposed.

The proxy must preserve the configured trailing-slash `PENGE_CHAT_PUBLIC_API_BASE`, including any path prefix.
The browser page redirect uses the separate path-free `PENGE_CHAT_PUBLIC_APP_ORIGIN`.

## Dedicated database migration

The chat OAuth schema is not part of the finance Alembic graph.
Deployment creates the dedicated database and restricted login role, then an owner runs:

```bash
PENGE_CHAT_MIGRATION_DATABASE_URL_FILE=/run/secrets/chat-migration-db-url-v1 \
  uv run --group db --group http alembic -c apps/chat/alembic.ini upgrade head
```

Downgrade removes only chat-owned tables.
It never creates, drops, grants, or revokes cluster roles, databases, or finance privileges.
