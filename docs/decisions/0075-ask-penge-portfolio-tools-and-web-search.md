# 0075 — Ask Penge full-portfolio MCP tools, starter questions, and bounded Copilot web lookup

- **Status:** Proposed
- **Date:** 2026-12-30
- **Deciders:** @autoditac
- **Tags:** mcp, chat, web, security

## Context and Problem Statement

Ask Penge originally shipped with a narrow set of MCP tools centered around early household planning simulations (`answer_planning_question`, `run_scenario`, `compute_tax_year`), daily net worth, cashflow, and household spending categorization (`issue-344-v1`). Meanwhile, Penge's operational database and dbt marts grew substantially to include daily instrument-level valuations (`mart_position_value_daily`), daily time-weighted returns (`mart_returns_daily`), daily ETF closing prices (`price_history`), brokerage transactions (`nordnet`, `growney`), and structured PFA pension observations including PAL-Skat, ÅOK/ÅOP, contributions, and 2045–2072 payout projections ([ADR-0073](0073-mit-pfa-json-bundle-import.md), [ADR-0074](0074-nordnet-json-bundle-import.md)).

At the same time, two product gaps limited Ask Penge's usefulness for everyday DK/DE household finance questions:

1. The WebUI still exposed a standalone **Planning** navigation tab backed entirely by static synthetic demo data (`demoDashboard`), while Ask Penge opened to a blank page with no guidance on what questions could be asked.
2. Ask Penge had no read-only MCP tools for individual positions, TWR performance, investment transactions, or PFA policy details, and could not combine household facts with current public tax/ETF/pension rules from the web (such as DK Aktiesparekonto ceilings, SKAT ABIS status, or DE Vorabpauschale base rates).

## Decision Drivers

- Keep **Penge MCP** strictly read-only and the single source of truth for household figures, with EUR and DKK shown in parallel ([ADR-0004](0004-eur-and-dkk-shown-in-parallel.md), [ADR-0005](0005-llm-access-via-mcp-only.md)).
- Expose the full live portfolio, returns, investment activity, and PFA pension dataset through bounded, schema-validated MCP tools rather than raw SQL.
- Preserve the strict multi-user security boundary of `isolated` mode ([ADR-0053](0053-hydrafusion-chat-security-boundary.md)); enable Copilot SDK built-in web lookup only in single-owner `local` mode ([ADR-0058](0058-local-copilot-sdk-financial-analysis.md), [ADR-0059](0059-self-hosted-copilot-sdk-chat-container.md)) with defense-in-depth URL and PII guards.
- Remove static mock UI (`Planning`) from primary navigation in favor of live, clickable starter questions inside Ask Penge.

## Considered Options

1. **Add four bounded read-only MCP tools (`adr-0075-v1`), enable guarded Copilot built-in web lookup in `local` mode, and replace the static `Planning` tab with Ask Penge starter questions** — chosen.
2. **Expose a generic read-only SQL tool over `analytics_marts.*` plus an external search API integration** — rejected for now because a raw SQL surface expands prompt-injection and query-cost risks beyond what typed tools need, and a separate third-party search API adds extra credentials and billing when the Copilot SDK already provides web lookup.
3. **Keep Ask Penge offline and retain the static `Planning` tab** — rejected because users cannot combine live portfolio data with current DK/DE statutory rules, and static synthetic planning numbers mislead alongside live data.

## Decision

We chose **Option 1**.

### 1. Expand the read-only MCP tool contract (`adr-0075-v1`)

We bump `MCP_TOOL_CONTRACT_VERSION` from `issue-344-v1` to `adr-0075-v1` and add four bounded, read-only PostgreSQL tools to `@penge/mcp` (raising the chat-exposed allowlist from 16 to 20 tools, plus `_meta`):

- `query_positions` — latest or as-of holdings across accounts and instruments from `analytics_marts.mart_position_value_daily`, enriched with `public.account`, `public.instrument`, latest `public.holding_snapshot`, and latest `public.price_history` (EUR, DKK, account currency, quantity, cost basis, DK tax treatment, and portfolio share; omits IBANs and raw external account numbers).
- `query_returns` — period time-weighted return (`twr_pct`), begin/end market value, net external flow, and gain/loss in EUR or DKK from `analytics_marts.mart_returns_daily` across `household`, `asset_class`, or `account` scopes, with optional bounded daily series.
- `query_investment_transactions` — bounded brokerage and pension transactions (buys, sells, dividends, interest, fees, taxes) from `public.transaction` joined with `public.account` and `public.instrument`, plus currency/kind summary aggregates and text redaction when `PENGE_MCP_REDACT_TEXT=1`.
- `query_pfa_policy` — PFA policy summaries (opening/closing balance, contributions, return, settled and unsettled PAL-Skat, ÅOK/ÅOP), monthly balance observations, contribution history, and 2045–2072 payout projections from `public.pfa_policy_summary`, `public.pfa_policy_balance_observation`, `public.pfa_policy_contribution`, and `public.pfa_payout_projection` with EUR equivalents via `public.fx_rate`. Raw policy numbers are pseudonymized into stable opaque references.

### 2. Extend `penge_chat_ro` explicit table grants

The host deployment runbook (`docs/runbook/host-deploy.md`) extends the explicit `GRANT SELECT` list for `penge_chat_ro` to include `public.entity`, `public.instrument`, `public.instrument_dk_abis_listing`, `public.price_history`, `public.pfa_policy_summary`, `public.pfa_policy_balance_observation`, `public.pfa_policy_contribution`, and `public.pfa_payout_projection`. Sensitive operational tables (`public.bank_connection`, `public.alembic_version`) remain excluded.

### 3. Enable guarded Copilot web lookup in `local` mode only

- `@penge/chat` adds `enableWebSearch` (configured via `PENGE_CHAT_ENABLE_WEB_SEARCH`, defaulting to `true` in `local` mode and rejected as a configuration error in `isolated` mode).
- When `enableWebSearch` is `true`, Copilot SDK sessions allow only the built-in web tools (`web_fetch`, `web_search`) alongside allowlisted `penge-*` MCP tools, while explicitly excluding all shell, filesystem, editor, and agent built-in tools and all custom tools.
- `onPermissionRequest` enforces a strict URL policy for `kind: "url"` requests: HTTPS only, no credentials in the URL, no `managedApprovalRequired` or `requestSandboxBypass`, no loopback/private/link-local/RFC1918/IP-literal/internal hostnames, no loopback to `publicAppOrigin`, and no IBAN or Danish CPR patterns in URL paths or queries.
- `ChatRuntime` forwards `web_fetch` / `web_search` tool calls and `assistant.server_tool_progress` (`web_search`) events to the SSE stream and audit log, tagging web sources separately (`Public web`) without inflating Penge's internal source coverage.
- The local system prompt instructs the model to ground all household numbers strictly in Penge MCP outputs, use web lookup solely for public external rules/facts without sending personal identifiers or financial figures in search queries or URLs, and cite URLs and dates.

### 4. Replace the static `Planning` tab with Ask Penge starter questions

- The synthetic `Planning` page is removed from `apps/web` navigation, `/planning` redirects to `/ask`, and **Ask Penge** moves into the four-item primary navigation on desktop and mobile.
- When a conversation has no turns yet, `AskPengePage` displays clickable starter questions (in English and German) covering net worth, portfolio holdings/returns, spending drivers, PFA pension/PAL-Skat projections, DK/DE tax rules, and idle cash.

## Consequences

### Positive

- Ask Penge can answer end-to-end household questions spanning banking, spending, ETF holdings, TWR performance, investment activity, PFA pensions, and current public DK/DE tax rules.
- Every number about household finances remains bounded, typed, auditable, and read-only through `@penge/mcp`.
- Static mock planning numbers no longer appear alongside live household dashboards.
- Multi-user `isolated` mode retains its zero-built-in-tool security boundary unchanged.

### Negative

- `penge_chat_ro` on existing deployments must receive the additional `GRANT SELECT` statements documented in `docs/runbook/host-deploy.md` before the new MCP tools can query the PFA and instrument tables.
- Enabling `web_fetch` introduces untrusted public web text into the model context in `local` mode; prompt injection cannot mutate state because all Penge MCP tools are read-only and all shell/file built-in tools remain blocked, though answer verification remains important.
- Keeping the MCP tool allowlist synchronized across `@penge/mcp`, `@penge/chat`, and `@penge/chat-feasibility` requires updating the contract version whenever tools are added.

### Neutral

- Existing planning/tax simulation tools (`compute_tax_year`, `run_scenario`, `answer_planning_question`) remain registered in `adr-0075-v1` so scripted evaluations and existing callers keep working.

## Alternatives in detail

### Option 2 — Generic read-only SQL tool plus separate web-search API

A generic `query_marts_sql` tool would answer arbitrary ad-hoc questions without adding new tool definitions, and a dedicated search API (such as Brave or Tavily) would allow server-side query logging. We did not choose this option because four typed tools already cover Penge's complete relational and mart model with strict output schemas and automatic PII omission, and Copilot's built-in web capability requires no extra external vendor or API secret.

### Option 3 — Keep Ask Penge offline and keep the static Planning tab

Keeping web lookup disabled avoids external content in model context, but leaves Ask Penge unable to verify annual DK/DE statutory thresholds (such as Aktiesparekonto ceilings or Vorabpauschale base rates) that change every year. Keeping `Planning` as static demo data adds UI clutter without live value.

## Links

- [ADR-0005 — LLM access via MCP only](0005-llm-access-via-mcp-only.md)
- [ADR-0053 — HydraFusion chat security boundary](0053-hydrafusion-chat-security-boundary.md)
- [ADR-0058 — Local Copilot SDK financial analysis](0058-local-copilot-sdk-financial-analysis.md)
- [ADR-0059 — Self-hosted Copilot SDK chat container](0059-self-hosted-copilot-sdk-chat-container.md)
- [ADR-0073 — Mit PFA JSON bundle import](0073-mit-pfa-json-bundle-import.md)
- [ADR-0074 — Nordnet JSON bundle import](0074-nordnet-json-bundle-import.md)
- `apps/mcp/src/tools/` (`queryPositions.ts`, `queryReturns.ts`, `queryInvestmentTransactions.ts`, `queryPfaPolicy.ts`)
- `apps/chat/src/` (`config.ts`, `webGuard.ts`, `sdk.ts`, `runtime.ts`)
- `apps/web/src/ask-penge/AskPengePage.tsx`
- `docs/runbook/host-deploy.md`
