# Architecture Decision Records (ADRs)

This directory captures the **why** behind significant decisions in Penge.

## When to write one

See the [`write-adr` skill](https://github.com/autoditac/Penge/blob/main/.github/skills/write-adr/SKILL.md). Roughly: any change that adds/replaces a service, library, or external dependency, alters the data model, changes a tax-rule interpretation, alters an integration pattern, or affects a security boundary.

## Format

We use the [MADR](https://adr.github.io/madr/) template — see [`adr-template.md`](adr-template.md).

## Index

<!-- Keep this list sorted by ADR number. -->

| #    | Title                                                                                        | Status   |
|------|----------------------------------------------------------------------------------------------|----------|
| [0001](0001-self-hosted-postgres-duckdb-stack.md) | Self-hosted Postgres + DuckDB stack over a managed lakehouse | Accepted |
| [0002](0002-custom-monorepo-over-off-the-shelf-pfm.md) | Custom monorepo over off-the-shelf PFM tools                 | Accepted |
| [0003](0003-hybrid-ingestion-psd2-and-csv-pdf.md) | Hybrid ingestion: PSD2 (GoCardless) + CSV/PDF parsers        | Superseded by [0026](0026-retire-gocardless-for-enable-banking.md) |
| [0004](0004-eur-and-dkk-shown-in-parallel.md) | EUR and DKK shown in parallel; no single base currency       | Accepted |
| [0005](0005-llm-access-via-mcp-only.md) | LLM access exclusively via MCP server with typed tools       | Proposed |
| [0006](0006-trunk-based-conventional-commits-adrs.md) | Trunk-based development with Conventional Commits and ADRs   | Accepted |
| [0007](0007-initial-relational-data-model.md) | Initial relational data model                                | Accepted |
| [0008](0008-nordnet-account-modelling.md) | Nordnet account modelling: kinds, multi-currency cash, ASK   | Accepted |
| [0026](0026-retire-gocardless-for-enable-banking.md) | Retire GoCardless; standardize on Enable Banking for PSD2 | Accepted |
| [0027](0027-liquid-depot-simulation-model.md) | Liquid depot simulation model (ASK + frie midler, Lager/Realisation) | Proposed |
| [0028](0028-sim-payout-model.md) | Decumulation payout model: annuity factor + PMT | Proposed |
| [0033](0033-reporting-first-react-webui.md) | Reporting-first React WebUI | Proposed |
| [0034](0034-application-container-images.md) | Application container images in CI and releases | Proposed |
| [0035](0035-fastapi-read-api.md) | FastAPI read API as the WebUI data layer | Proposed |
| [0036](0036-webui-frontend-stack.md) | WebUI frontend stack: React Router, TanStack Query, ECharts, zod + OpenAPI types | Proposed |
| [0037](0037-staged-import-sessions.md) | Staged import sessions for file-based connectors | Proposed |
| [0038](0038-import-mapping-suggestions-via-mcp.md) | Import mapping suggestions via the MCP server | Proposed |
| [0039](0039-returns-engine-twr-mwr.md) | Returns engine: TWR and MWR | Proposed |
| [0040](0040-in-app-enable-banking-consent-flow.md) | In-app Enable Banking consent flow | Proposed |
| [0041](0041-connections-sync-history-window-fallback.md) | Connections sync history-window fallback | Accepted |
| [0042](0042-nordnet-interest-suffix-fallback.md) | Nordnet interest types: `…RENTE` suffix fallback to `cash_interest` | Accepted |
| [0043](0043-enable-banking-dateless-balance-fallback.md) | Enable Banking balances without a reference date: stamp with the sync date | Accepted |
| [0044](0044-continuous-image-publishing-and-host-auto-deploy.md) | Continuous image publishing and self-hosted auto-deploy | Accepted |
| [0045](0045-mui-core-webui-design-system.md) | MUI Core with a custom Penge theme for the WebUI design system | Proposed |
| [0046](0046-scheduled-enable-banking-net-worth-refresh.md) | Scheduled Enable Banking sync and guarded net-worth refresh | Proposed |
| [0047](0047-per-account-bank-metadata-corrections.md) | Per-account bank metadata corrections | Proposed |
| [0048](0048-unified-savings-reporting-kind.md) | Unify cash savings in reporting while preserving source kinds | Proposed |
| [0049](0049-nordnet-holdings-only-imports.md) | Account-scoped Nordnet holdings-only imports | Proposed |
| [0050](0050-audited-household-categorization.md) | Audited household categorization independent of source facts | Proposed |
| [0051](0051-public-merchant-reference-index.md) | Versioned public merchant reference index | Proposed |
| [0052](0052-household-reporting-projection.md) | Household income and expense reporting projection | Proposed |
| [0053](0053-hydrafusion-chat-security-boundary.md) | Secure Copilot Fusion chat service boundary | Accepted |
| [0054](0054-private-ask-chat-deployment.md) | Fail-closed deployment for private Ask Penge chat | Proposed |
| [0055](0055-isolated-multi-user-chat-runtime.md) | Isolated multi-user chat runtime | Proposed |
| [0057](0057-github-hosted-ci-runners.md) | GitHub-hosted CI runners | Proposed |
| [0058](0058-local-copilot-sdk-financial-analysis.md) | Local Copilot SDK financial analysis over Penge MCP | Accepted |
| [0059](0059-self-hosted-copilot-sdk-chat-container.md) | Self-hosted Copilot SDK chat container and public repository sanitization | Proposed |
| [0060](0060-default-first-household-categorization.md) | Default-first household categorization with correction-driven learning | Proposed |
| [0061](0061-pfa-portal-observations.md) | Separate Mit PFA product balances from policy observations | Proposed |
| [0062](0062-overview-currency.md) | Focus Overview on EUR without changing the base currency model | Superseded by [0065](0065-global-display-currency.md) |
| [0063](0063-pfa-manual-history.md) | Count a PFA scheme once across the handover from manual balances | Proposed |
| [0064](0064-enable-banking-account-identity.md) | Keep Enable Banking accounts stable across consents | Proposed |
| [0065](0065-global-display-currency.md) | Choose one display currency for converted reporting values | Proposed |
| [0066](0066-overview-kind-groups.md) | Group Overview account kinds into household categories | Proposed |
| [0067](0067-ask-penge-answer-markdown.md) | Render Ask Penge answers as Markdown with react-markdown | Proposed |
| [0068](0068-blackletter-wordmark-font.md) | Bundle the Chomsky blackletter font for the wordmark | Proposed |
| [0069](0069-web-ui-translation-i18next.md) | Translate the web UI with i18next | Proposed |
| [0070](0070-chart-valuation-between-statements.md) | Chart valuation between statements | Proposed |
| [0071](0071-bank-cash-balance-backfill.md) | Reconstruct pre-snapshot Enable Banking cash balances from booked transactions | Proposed |
| [0072](0072-in-transit-transfer-chart-bridge.md) | In-transit cash for verified own-account transfers in net-worth charts | Proposed |
| [0073](0073-mit-pfa-json-bundle-import.md) | Mit PFA JSON bundle export and structured import | Proposed |
| [0074](0074-nordnet-json-bundle-import.md) | Nordnet JSON bundle export and structured import | Accepted |
| [0075](0075-ask-penge-portfolio-tools-and-web-search.md) | Ask Penge full-portfolio MCP tools, starter questions, and bounded Copilot web lookup | Proposed |
| [0076](0076-ask-penge-persistent-history-okf-and-skills.md) | Persistent per-user Ask Penge history, OKF knowledge MCP tools, domain skills, PII hooks, and isolated web subagent | Proposed |
| [0077](0077-returns-onboarding-transfers-and-sparse-flow-alignment.md) | Returns onboarding capital, verified transfer alignment, and sparse-snapshot flow dating | Proposed |
| [0078](0078-progressive-web-app-installability.md) | Progressive Web App installability without offline financial caching | Proposed |
| [0079](0079-growney-json-bundle-import.md) | Growney JSON bundle export and structured import | Proposed |
| [0080](0080-annual-penge-wrapped-review.md) | Annual Penge Wrapped review API and interactive story tab | Proposed |
