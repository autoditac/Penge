# 0058 — Local Copilot SDK financial analysis over Penge MCP

- **Status:** Accepted
- **Date:** 2026-11-20
- **Deciders:** @autoditac
- **Tags:** mcp, chat, web, security, sim

## Context and Problem Statement

The household owner runs Penge locally against their own PostgreSQL instance and
wants to analyze their full financial dataset directly through the GitHub
Copilot SDK (`@github/copilot-sdk@1.0.16`) without the multi-user deployment
restrictions designed for shared server hosting in
[ADR-0053](0053-hydrafusion-chat-security-boundary.md) and
[ADR-0055](0055-isolated-multi-user-chat-runtime.md).

Under `isolated` mode alone, local financial analysis was blocked by four
constraints designed for multi-tenant network hosting:

1. **Exact `hydrafusion` model lock:** `isolated` mode rejects every Copilot
   model except the experimental `hydrafusion` ID.
2. **Loopback TCP vs. production deadlock:** `isolated` mode disables chat over
   loopback TCP and requires a Unix domain socket, reverse-proxy identity
   headers, a dedicated OAuth PostgreSQL database, and six mounted `0600` secret
   files.
3. **OAuth redirect ceremony for single-owner local runs:** local CLI and Vite
   workflows already have an authenticated GitHub Copilot identity (`gh auth
   login`, persisted Copilot CLI credentials, or `COPILOT_GITHUB_TOKEN`).
4. **Heuristic free-text masking and narrow 1-year search bounds:** local
   analysis of merchant descriptions, counterparties, memos, and multi-year
   transaction history requires unredacted text fields and wider pagination on
   the local machine, while still keeping deterministic calculations inside MCP
   tools ([ADR-0005](0005-llm-access-via-mcp-only.md)) and showing EUR and DKK
   in parallel ([ADR-0004](0004-eur-and-dkk-shown-in-parallel.md)).

## Decision Drivers

- Keep **all financial numbers deterministic and reproducible** by routing LLM
  analysis exclusively through the typed read-only `@penge/mcp` server over
  process-local stdio ([ADR-0005](0005-llm-access-via-mcp-only.md),
  [ADR-0023](0023-mcp-server-architecture.md)) — never raw SQL or prompt math.
- Preserve EUR and DKK as first-class parallel currencies in system guidance and
  evidence output ([ADR-0004](0004-eur-and-dkk-shown-in-parallel.md)).
- Allow unrestricted model choice (`auto` or any Copilot-supported model ID) and
  local GitHub Copilot authentication when running explicitly in local mode
  (`PENGE_CHAT_RUNTIME_MODE=local`).
- Support both terminal workflows (`just ask "..."`) and the local Ask Penge
  WebUI (`just chat-local` + `just web-ui-ask-local`) over loopback HTTP/SSE.
- Leave the default `isolated` multi-user deployment contract
  ([ADR-0054](0054-private-ask-chat-deployment.md),
  [ADR-0055](0055-isolated-multi-user-chat-runtime.md)) untouched and
  fail-closed when `PENGE_CHAT_RUNTIME_MODE` is unset or `isolated`.

## Considered Options

1. **Explicit `PENGE_CHAT_RUNTIME_MODE=local` mode in `@penge/chat`, opt-out
   local text redaction in `@penge/mcp`, CLI entrypoint, and local WebUI
   support** — chosen.
2. **Give the Copilot SDK direct read-only SQL / filesystem access** — rejected
   because LLM-authored SQL breaks numeric determinism, tax rules, and EUR/DKK
   valuation invariants ([ADR-0005](0005-llm-access-via-mcp-only.md)).
3. **Remove `isolated` mode and replace all of `apps/chat` with a local-only
   server** — rejected because multi-user isolation contracts and deployment
   verification in [ADR-0054](0054-private-ask-chat-deployment.md) and
   [ADR-0055](0055-isolated-multi-user-chat-runtime.md) remain valuable for
   hosted household deployment.

## Decision

We chose **Option 1**: introduce an explicit `local` runtime mode alongside the
default `isolated` mode across `@penge/mcp`, `@penge/chat`, and `@penge/web`.

### 1. Local Copilot SDK runtime (`PENGE_CHAT_RUNTIME_MODE=local`)

- `@penge/chat` defaults to `PENGE_CHAT_RUNTIME_MODE=isolated`, preserving every
  existing hosted security, Unix-socket, OAuth, keyring, advisory-lock, and exact
  `hydrafusion` invariant by default.
- When `PENGE_CHAT_RUNTIME_MODE=local` is set explicitly:
  - The listener binds only to loopback TCP (`127.0.0.1`, `localhost`, or `::1`,
    default `127.0.0.1:3000`); non-loopback hosts and Unix sockets are rejected
    in `local` mode.
  - Database connectivity resolves from `PENGE_DB_URL_FILE`, `PENGE_DB_URL`,
    `DATABASE_URL` (normalizing `postgresql+psycopg://` to `postgresql://`), or
    local `POSTGRES_*` variables, and is passed only to the read-only
    `@penge/mcp` stdio child — never into the Copilot SDK child environment or
    model context.
  - Authentication uses the operator's local GitHub Copilot session
    (`useLoggedInUser: true`) or an explicit token (`PENGE_CHAT_GITHUB_TOKEN`,
    `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, or `GITHUB_TOKEN`), verified via the
    SDK's `getAuthStatus()` check, with an `InMemoryChatStore` so no separate
    OAuth PostgreSQL database or secret keyring is required locally.
  - `PENGE_CHAT_MODEL` accepts `"auto"` (default, delegating model selection to
    the Copilot SDK) or any explicit model ID available to the local Copilot
    account (for example `claude-sonnet-4.6` or `gpt-5.4`).
  - The Copilot SDK still runs in `mode: "empty"` with built-in shell/filesystem
    tools excluded (`excludedTools: ["builtin:*", "custom:*"]`) and approves
    only the 16 read-only `mcp:penge-*` tools, accompanied by a financial
    analysis system message requiring `get_source_coverage` first for
    household-wide questions, side-by-side EUR and DKK reporting, and zero
    invented arithmetic.
  - When a request selects `language: "de"` (see
    [ADR-0069](0069-web-ui-translation-i18next.md) and the response language
    amendment in [ADR-0055](0055-isolated-multi-user-chat-runtime.md)), the
    same `append` system message is followed by a fixed German answer
    instruction; an absent `language` or `"en"` leaves it unchanged.

### 2. Unredacted local MCP text and wider transaction search bounds

- `@penge/mcp` keeps value-pattern free-text redaction **enabled by default**
  (`PENGE_MCP_REDACT_TEXT=1` or unset) so standalone MCP hosts and `isolated`
  deployments remain redacted.
- When `PENGE_MCP_REDACT_TEXT=0` (the default passed by `@penge/chat` in `local`
  mode unless overridden with `PENGE_MCP_REDACT_TEXT=1`), `@penge/mcp` preserves
  full merchant names, counterparties, memos, classification notes, PayPal
  item descriptions, and vault snippets while retaining UTF-16 surrogate-safe
  wire-length bounds, and widens `search_household_transactions` from 367 days /
  50 rows to up to 4,000 days (~11 years) and 200 rows per page.
- Raw provider payloads (`transaction.raw`), credentials, secret files, and
  arbitrary SQL remain structurally excluded.

### 3. CLI and Ask Penge WebUI integration

- `@penge/chat` exposes `pnpm --filter @penge/chat ask` (wrapped as
  `just ask "<question>"`), streaming tool progress and the Copilot SDK's
  grounded answer directly in the terminal (or structured JSON with `--json`).
  `--language de` requests a German answer through the same fixed instruction.
- `GET /v1/auth/status` includes `authMode: "local"` in local mode; `@penge/web`
  accepts any non-empty `model.id` when `authMode === "local"` while continuing
  to require `model.id === "hydrafusion"` when `authMode` is `"oauth"` or
  omitted.
- `apps/web/vite.config.ts` proxies `/ask/api` to loopback `@penge/chat` so
  `just chat-local` + `just web-ui-ask-local` serves the live Ask Penge
  workbench on `http://127.0.0.1:5173/ask` over a same-origin path.

## Consequences

### Positive

- Immediate local financial analysis via `@github/copilot-sdk` from both the CLI
  (`just ask`) and the WebUI (`just chat-local` + `just web-ui-ask-local`) with
  zero OAuth/proxy ceremony and full model choice.
- Every number, tax figure, FX conversion, and FIRE projection still comes
  exclusively from Penge's deterministic Python/Postgres/MCP layer.
- Unmasked local merchant/counterparty text and multi-year transaction windows
  make category, merchant, and cashflow investigations practical.
- Zero regression to `isolated` multi-user deployment security gates.

### Negative

- In `local` mode with `PENGE_MCP_REDACT_TEXT=0`, unmasked merchant names,
  counterparties, memos, and bounded transaction amounts are sent to GitHub
  Copilot's model inference endpoint under the local user's GitHub Copilot
  account terms. This mode is strictly opt-in for the local data owner.

### Neutral

- No new npm or Python dependencies are added; `@github/copilot-sdk@1.0.16` and
  `@modelcontextprotocol/sdk@1.32.2` remain pinned in `pnpm-lock.yaml`.

## Alternatives in detail

### Option 2: Direct SQL or filesystem access from Copilot SDK

Giving the Copilot SDK shell or SQL tools would let the LLM invent joins,
misapply Danish `lagerbeskatning` or German `Vorabpauschale`, or silently drop
one of EUR/DKK. Keeping `mode: "empty"` + `@penge/mcp` preserves deterministic
domain logic while removing every artificial restriction on model choice and
local text visibility.

### Option 3: Replace `isolated` mode altogether

Replacing `isolated` mode would discard the verified multi-user OAuth, advisory
lock, and Unix-socket deployment architecture built for shared household server
operation. Keeping `isolated` as the default and gating local behavior behind
`PENGE_CHAT_RUNTIME_MODE=local` cleanly serves both environments.

## Links

- [ADR-0004 — EUR and DKK shown in parallel](0004-eur-and-dkk-shown-in-parallel.md)
- [ADR-0005 — LLM access exclusively via MCP server with typed tools](0005-llm-access-via-mcp-only.md)
- [ADR-0023 — MCP server architecture](0023-mcp-server-architecture.md)
- [ADR-0053 — Secure Copilot Fusion chat service boundary](0053-hydrafusion-chat-security-boundary.md)
- [ADR-0055 — Isolated multi-user chat runtime](0055-isolated-multi-user-chat-runtime.md)
- Code paths: `apps/chat/src/{config,sdk,askCli,server}.ts`, `apps/mcp/src/redact.ts`, `apps/web/src/ask-penge/`
- Issues #341, #408
