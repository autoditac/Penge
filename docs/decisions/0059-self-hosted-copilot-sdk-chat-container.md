# 0059 — Self-hosted Copilot SDK chat container and public repository sanitization

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** @autoditac
- **Tags:** chat, mcp, web, infra, security

## Context and Problem Statement

[ADR-0058](0058-local-copilot-sdk-financial-analysis.md) enabled single-owner
financial analysis via `@github/copilot-sdk@1.0.16` and the read-only
`@penge/mcp` server on a local workstation (`PENGE_CHAT_RUNTIME_MODE=local`).
Running Penge on a self-hosted home server requires the same Ask Penge workbench
(`/ask` + `/ask/api/*`) to run as a managed Podman Quadlet (`penge-chat`) behind
the existing host TLS and `oauth2-proxy` authentication gate, while keeping the
unresolved multi-user `isolated` OAuth seam
([ADR-0054](0054-private-ask-chat-deployment.md)) fail-closed.

In addition, because `autoditac/Penge` is a public repository, tracked manifests,
Containerfiles, documentation, and test fixtures must not disclose the
operator's private FQDN, private LAN addresses, hardware labels, live Enable
Banking application UUID, Nordnet account numbers, street address, or household
first names.

## Decision Drivers

- Package `@penge/chat` + `@penge/mcp` into an attested, digest-pinned GHCR
  container image (`ghcr.io/autoditac/penge/chat`) published on every merge to
  `main` alongside `web` and `api`
  ([ADR-0044](0044-continuous-image-publishing-and-host-auto-deploy.md)).
- Keep the container non-root, read-only (`ReadOnly=true`, `DropCapability=all`,
  `NoNewPrivileges=true`), loopback-published (`127.0.0.1:8002:3000`), and
  authenticated via mounted `0400` Podman secrets (`PENGE_DB_URL_FILE` and
  `PENGE_CHAT_GITHUB_TOKEN_FILE`).
- Enforce CSRF / cross-origin protection on `POST /v1/chat` and
  `POST /v1/chat/stop` against the operator's configured HTTPS
  `PENGE_CHAT_PUBLIC_APP_ORIGIN` when proxied through host nginx.
- Keep `VITE_PENGE_API_URL=same-origin` and `VITE_PENGE_CHAT_BASE_URL=/ask/api/`
  in `apps/web/Containerfile` so published images contain zero operator-specific
  hostnames while continuing to work behind any authenticated reverse proxy.
- Redact all private deployment and personal identifiers from tracked files and
  enforce their absence in CI using SHA-256 token digests.

## Considered Options

1. **Publish `ghcr.io/autoditac/penge/chat` in single-owner `local` mode behind
   host `oauth2-proxy` + nginx, make `web` same-origin by default, and enforce
   SHA-256 sanitization guards** — chosen.
2. **Resolve and activate the multi-user `isolated` GitHub OAuth stack for a
   single-owner server** — rejected as unnecessary operational overhead for a
   single-owner deployment where `oauth2-proxy` already gates the host edge and
   a dedicated Copilot token secret authenticates the SDK.
3. **Bake operator hostnames and deployment identifiers into Containerfiles and
   tracked Quadlets** — rejected because public repositories must separate
   generic deployment templates (`penge.example.test`) from host-local
   `/etc/penge/*.env` and `/etc/nginx/conf.d/` files.

## Decision

We chose **Option 1**.

### 1. Container image (`apps/chat/Containerfile` and CI/release matrices)

- `apps/chat/Containerfile` builds `@penge/mcp` and `@penge/chat` from the
  committed `pnpm-lock.yaml` (`--frozen-lockfile`) alongside the locked Python
  3.12 calculator environment (`uv sync --frozen --no-default-groups --group sim`
  into `/opt/penge-venv` with `PENGE_PYTHON=/opt/penge-venv/bin/python3`) on
  digest-pinned `bookworm-slim` base images, prunes development dependencies,
  runs as non-root `node` (`uid=1000`), and launches
  `node apps/chat/dist/src/main.js` so both TypeScript SQL tools and
  Python-backed tax/planning tools (`compute_tax_year`, `run_scenario`,
  `answer_planning_question`) work inside the container.
- `@penge/chat` resolves compiled `apps/mcp/dist/index.js` automatically when
  `apps/mcp/src/index.ts` is absent in production images and forwards
  `PENGE_PYTHON` into the spawned MCP environment.
- `.github/workflows/ci.yml` and `.github/workflows/release.yml` build, smoke-test
  (including invoking Python-backed MCP tools), attest, and publish
  `[web, api, chat]` to `ghcr.io/autoditac/penge/<app>`.

### 2. Self-hosted Quadlet and nginx boundary (`deploy/host/`)

- `deploy/host/penge-chat.container` runs `ghcr.io/autoditac/penge/chat:main`
  with `AutoUpdate=registry`, `PublishPort=127.0.0.1:8002:3000`, `ReadOnly=true`,
  `NoNewPrivileges=true`, `DropCapability=all`, `Tmpfs=/tmp:rw,nosuid,nodev,size=128m`,
  `Tmpfs=/run/secrets:rw,nosuid,nodev,noexec,mode=0755,size=1m` (providing the
  `/run/secrets` mountpoint inside Podman's read-only `/run` tmpfs),
  read-only `/var/lib/penge/chat/{vault,sim,tax}` mounts into
  `/data/{vault,sim,tax}` (`PENGE_CHAT_MCP_VAULT_ROOT=/data/vault`,
  `PENGE_CHAT_MCP_SIM_INPUTS_DIR=/data/sim`,
  `PENGE_CHAT_MCP_TAX_INPUTS_DIR=/data/tax`), and two `0400` Podman secrets
  (`penge-chat-finance-db-url` and `penge-chat-github-token`).
- Containerized `local` mode requires an explicit
  `PENGE_CHAT_ALLOW_CONTAINER_BIND=1` opt-in before allowing `0.0.0.0` inside
  the container network namespace; host exposure remains restricted to
  `127.0.0.1:8002` by Podman port publishing.
- When `PENGE_CHAT_PUBLIC_APP_ORIGIN` is set to an external HTTPS origin in
  `/etc/penge/penge-chat.env`, `@penge/chat` requires that exact `Origin` on
  `POST /v1/chat` and `POST /v1/chat/stop` and rejects missing or mismatched
  `Origin` headers with `403 origin_rejected`, while read-only `GET /health`
  and `GET /v1/auth/status` remain directly queryable on loopback.
- `deploy/host/penge.nginx.conf` gates `/ask` and `/ask/api/` behind
  `/_penge_chat_auth` (`oauth2-proxy`), suppresses access and error logging on
  `/_penge_chat_auth`, `@penge_ask_sign_in`, `/ask`, `/ask/`, `/ask/api/`, and
  `/ask/api/oauth/`, redirects unauthenticated `/ask` document requests to
  `/oauth2/sign_in?rd=%2Fask` without internal `/oauth2/` logging, strips query
  strings and emits `Referrer-Policy: no-referrer` on authenticated `/ask`
  document responses so callback parameters cannot leak via asset `Referer`
  headers, clears mutable identity headers, disables proxy request/response
  buffering for SSE streaming, and keeps `/ask/api/oauth/` and unmapped `/ask/*`
  subpaths fail-closed with `404` while the multi-user OAuth seam in
  `penge-chat.container.in` and `penge-chat.nginx.conf.in` remains parked.

### 3. Same-origin WebUI and public sanitization guard

- `apps/web/Containerfile` defaults to `VITE_PENGE_API_URL=same-origin` and
  `VITE_PENGE_CHAT_BASE_URL=/ask/api/`.
- All tracked deployment templates live under `deploy/host/` using neutral RFC
  2606 placeholders (`penge.example.test`), while host-specific FQDNs,
  `ENABLEBANKING_APPLICATION_ID`, `PENGE_EB_REDIRECT_URL`, and
  `PENGE_CHAT_PUBLIC_APP_ORIGIN` stay in `/etc/penge/*.env` and
  `/etc/nginx/conf.d/` on the server.
- `tests/deploy/test_public_sanitization.py` and
  `apps/web/scripts/assert-production-bundle.mjs` compare candidate tokens
  against lowercase SHA-256 digests so banned private identifiers can never
  re-enter tracked files or production WebUI bundles without naming the raw
  identifiers in git.

## Consequences

### Positive

- Ask Penge runs end-to-end on a self-hosted server behind `oauth2-proxy` with
  automatic image updates, health-gated rollbacks, and digest logging.
- Published `web`, `api`, and `chat` images are completely generic and reusable
  across any self-hosted domain without rebuilding.
- Private domains, hardware labels, LAN IPs, addresses, account numbers, and
  personal names are absent from tracked files and guarded in CI.

### Negative

- Single-owner `local` mode shares one operator GitHub Copilot token across
  authenticated sessions on the self-hosted instance and stores active chat
  sessions in memory (`InMemoryChatStore`); multi-user per-actor GitHub OAuth
  remains gated behind [ADR-0054](0054-private-ask-chat-deployment.md) and
  [ADR-0055](0055-isolated-multi-user-chat-runtime.md).

### Neutral

- Existing rootless templates (`deploy/host/*.in`) and
  `deploy/host/validate-private-ask-chat.sh --seam` continue enforcing the
  parked multi-user security seam in CI.

## Links

- [ADR-0044 — Continuous image publishing and self-hosted auto-deploy](0044-continuous-image-publishing-and-host-auto-deploy.md)
- [ADR-0054 — Fail-closed deployment for private Ask Penge chat](0054-private-ask-chat-deployment.md)
- [ADR-0058 — Local Copilot SDK financial analysis over Penge MCP](0058-local-copilot-sdk-financial-analysis.md)
- [Self-hosted deploy and rollback runbook](../runbook/host-deploy.md)
- [Chat runtime runbook](../runbook/chat-runtime.md)
- Issue #410
