# 0076 — Persistent per-user Ask Penge history, OKF knowledge MCP tools, domain skills, PII hooks, and isolated web subagent

- **Status:** Proposed
- **Date:** 2026-12-30
- **Deciders:** @autoditac
- **Tags:** mcp, chat, web, infra, security

## Context and Problem Statement

[ADR-0075](0075-ask-penge-portfolio-tools-and-web-search.md) expanded Ask Penge with portfolio, returns, investment-transaction, and PFA pension MCP tools plus bounded Copilot web lookup in single-owner `local` mode. Three important limitations remained for everyday household financial planning:

1. **Stateless one-shot conversations:** Ask Penge did not persist chat history across page reloads or carry prior conversation turns into follow-up questions, nor did `local` mode behind `oauth2-proxy` separate conversations by household user.
2. **Missing durable qualitative context:** Penge's operational database holds live balances and transactions, but qualitative household context (family structure, retirement targets, civil-servant pension rules outside PFA, emergency-fund floor, property plans) lives outside the database in a private Open Knowledge Format (OKF) Markdown bundle synced via Nextcloud/Obsidian.
3. **Domain depth and deterministic PII enforcement:** Short system prompts alone cannot guarantee consistent DK/DE cross-border tax checklists, FIRE liquidity separation, or deterministic rejection of personal identifiers in web search queries before execution.

## Decision Drivers

- Keep all personal household context strictly outside the public Git repository (mounted read-only at runtime as an OKF bundle).
- Persist Ask Penge conversations indefinitely per authenticated user with clean multi-turn context carryover and explicit user deletion, using a reversible Alembic migration and role-isolated database access.
- Maintain strict `isolated` mode multi-user boundaries ([ADR-0053](0053-hydrafusion-chat-security-boundary.md), [ADR-0055](0055-isolated-multi-user-chat-runtime.md)): per-user proxy-email mapping, domain skills, PII hooks, and web subagents activate only in `local` mode.
- Enforce PII separation deterministically in code (via Copilot SDK `onPreToolUse` hooks and an isolated web-only subagent with zero MCP access) rather than relying solely on prompt instructions.

## Considered Options

1. **Persist per-user conversations in PostgreSQL (`chat_conversation`, `chat_message`), add two read-only OKF MCP tools (`adr-0076-v1`), and enable Copilot SDK domain skills, `onPreToolUse` PII hooks, and an isolated `tax-law-researcher` subagent in `local` mode** — chosen.
2. **Store chat history only in browser `localStorage` and paste household notes into the system prompt** — rejected because browser-local storage does not sync across devices, cannot be backed up alongside Postgres, and stuffing an entire knowledge base into every prompt wastes context tokens.
3. **Mount the OKF folder directly into the Copilot runtime filesystem with built-in `view`/`glob` tools** — rejected because enabling generic filesystem tools broadens the container attack surface; two narrow, path-contained MCP tools (`list_knowledge_concepts`, `read_knowledge_concept`) enforce symlink rejection, size limits, and optional redaction cleanly.

## Decision

We chose **Option 1**.

### 1. Per-user persistent chat history and multi-turn context

- A reversible Alembic migration (`apps/chat/migrations/versions/0002_create_chat_conversations.py`) adds `chat_conversation` and `chat_message` tables to the dedicated chat database, scoped by `actor_id` with indefinite retention until explicitly deleted by the owner.
- `PostgresChatStore` (and `InMemoryChatStore` for ephemeral CLI/test runs when no chat database is configured) supports listing, loading, creating, renaming, deleting, and appending turns (`user` and `assistant` messages with tool/evidence/assumption metadata).
- In `local` mode, when `PENGE_CHAT_DATABASE_URL` or `PENGE_CHAT_DATABASE_URL_FILE` is supplied, `@penge/chat` connects to PostgreSQL for durable conversation persistence while keeping `PENGE_DB_URL` / `PENGE_DB_URL_FILE` strictly read-only (`penge_chat_ro`) for `@penge/mcp`.
- Behind host `oauth2-proxy`, `deploy/host/penge.nginx.conf` captures `$penge_auth_email` via `auth_request_set` and forwards `X-Penge-Local-User`. When `PENGE_CHAT_TRUST_LOCAL_PROXY_USER=1` is set in `local` mode, `@penge/chat` derives a stable pseudonymous per-user `actorId` (`local_<32-hex>`) from that verified email so each household member gets isolated, persistent conversations; CLI and proxy-free local dev fall back to `"local-owner"`.
- `POST /v1/chat` accepts an optional `conversationId`, loads prior messages for `(actorId, conversationId)`, injects a bounded multi-turn context window into the Copilot SDK prompt, persists both turns, and returns `X-Penge-Chat-Conversation-Id`. New endpoints `GET /v1/conversations`, `GET /v1/conversations/:id`, `PATCH /v1/conversations/:id`, and `DELETE /v1/conversations/:id` power the Ask Penge history sidebar in `apps/web`.

### 2. Read-only OKF knowledge MCP tools (`adr-0076-v1`)

We bump `MCP_TOOL_CONTRACT_VERSION` from `adr-0075-v1` to `adr-0076-v1` (22 chat tools + `_meta` = 23 registered tools) by adding two read-only tools backed by `PENGE_KNOWLEDGE_DIR` (mounted read-only at `/data/knowledge` in `deploy/host/penge-chat.container`):

- `list_knowledge_concepts` — traverses Markdown files under `PENGE_KNOWLEDGE_DIR` (ignoring hidden files and symlinks), parses OKF YAML frontmatter (`type`, `title`, `description`, `tags`, `status`, `verified`), and returns a bounded catalog for progressive disclosure.
- `read_knowledge_concept` — reads one concept by bundle-relative ID (e.g. `index`, `goals/fire-and-retirement`) after strict canonical path-containment and symlink checks, applying text redaction when `PENGE_MCP_REDACT_TEXT=1` and capping body size at 16 KiB.

When `PENGE_KNOWLEDGE_DIR` is unset or empty, both tools return a clean empty/not-found response without failing startup.

### 3. Copilot SDK domain skills, PII hooks, and isolated web subagent (`local` mode)

- **Domain Skills (`apps/chat/skills/`):** Four generic, PII-free skills loaded via `skillDirectories` (with built-in `skill` tool enabled in `local` mode):
  - `dk-de-crossborder-tax`
  - `fire-and-retirement-planning`
  - `spending-and-cashflow-audit`
  - `portfolio-and-fee-review`
- **Deterministic Hooks (`apps/chat/src/hooks.ts`):**
  - `onPreToolUse` inspects every `web_search` and `web_fetch` invocation and deterministically denies any query or URL containing IBANs, Danish CPR numbers, email addresses, long account/policy digit runs (8+ digits), or blocked non-public URLs.
  - `onPostToolUse` reminds the model to preserve `as_of` dates and parallel EUR/DKK figures when summarizing financial evidence.
- **Isolated Web Subagent (`tax-law-researcher`):** Registered via `customAgents` (with built-in `task` tool enabled in `local` mode when `enableWebSearch` is `true`) with tool access strictly restricted to `["web_search", "web_fetch"]` and zero access to `penge-*` MCP tools or the OKF bundle. The main analyst delegates abstract public statutory lookups to it without exposing private household figures.

## Consequences

### Positive

- Each household member has an indefinite, searchable conversation history with true multi-turn context across devices.
- Ask Penge combines live Penge numbers with private family goals, property plans, and non-Penge pension context stored in an Obsidian-friendly OKF bundle.
- Domain skills, `onPreToolUse` PII hooks, and the MCP-less `tax-law-researcher` subagent raise answer rigor while enforcing privacy deterministically in code.

### Negative

- Self-hosted deployments enabling persistent history in `local` mode require provisioning the chat database secret (`penge-chat-history-db-url` / `PENGE_CHAT_DATABASE_URL_FILE`), running the `apps/chat` Alembic migrations, and mounting the read-only OKF directory at `/var/lib/penge/chat/knowledge`.
- Storing conversation transcripts indefinitely in PostgreSQL means the chat database now holds sensitive financial discussions and must be included in encrypted host backups ([ADR-0025](0025-encrypted-backups.md)).

### Neutral

- `isolated` mode remains unchanged: no local proxy email mapping, no web search, no domain skills or custom subagents, and explicit opt-in via `PENGE_CHAT_ENABLE_PRODUCTION=1`.

## Alternatives in detail

### Option 2 — Browser-only history and static prompt injection

Browser `localStorage` does not synchronize across desktop and mobile and is lost on browser cleanup. Injecting an entire OKF directory into every system prompt consumes tokens even for simple balance lookups, whereas progressive disclosure via `list_knowledge_concepts` and `read_knowledge_concept` loads only relevant concepts.

### Option 3 — Generic filesystem tools for OKF access

Enabling built-in `view` or `glob` tools would expose the container filesystem rather than a single vetted directory. Dedicated MCP tools guarantee canonical containment, symlink rejection, schema validation, and audit logging.

## Links

- [ADR-0005 — LLM access via MCP only](0005-llm-access-via-mcp-only.md)
- [ADR-0053 — HydraFusion chat security boundary](0053-hydrafusion-chat-security-boundary.md)
- [ADR-0058 — Local Copilot SDK financial analysis](0058-local-copilot-sdk-financial-analysis.md)
- [ADR-0059 — Self-hosted Copilot SDK chat container](0059-self-hosted-copilot-sdk-chat-container.md)
- [ADR-0075 — Ask Penge full-portfolio MCP tools and web lookup](0075-ask-penge-portfolio-tools-and-web-search.md)
- `apps/mcp/src/tools/knowledgeTools.ts`
- `apps/chat/migrations/versions/0002_create_chat_conversations.py`
- `apps/chat/src/hooks.ts`, `apps/chat/src/sdk.ts`, `apps/chat/src/store.ts`, `apps/chat/src/server.ts`
- `apps/chat/skills/`
- `apps/web/src/ask-penge/`
