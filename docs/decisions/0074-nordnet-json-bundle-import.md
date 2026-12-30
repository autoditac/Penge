# 0074 — Nordnet JSON bundle export and structured import

- **Status:** Proposed
- **Date:** 2026-12-30
- **Deciders:** @autoditac
- **Tags:** ingest, web, security

## Context and Problem Statement

Nordnet paused onboarding for its official External API (see [Issue #284](https://github.com/autoditac/Penge/issues/284)), leaving Penge dependent on manual UTF-16LE CSV downloads from the Nordnet web UI: one transaction export plus one *Depotoversigt* per account, with account numbers and snapshot dates inferred from filenames.
In a multi-account household (six accounts across three owners), that turns a monthly refresh into seven separate downloads and uploads.

Like Mit PFA ([ADR-0073](0073-mit-pfa-json-bundle-import.md)), Nordnet's web single-page application (`https://www.nordnet.dk`) fetches structured JSON from read-only same-origin endpoints under `/api/2/...` (`accounts`, `positions`, `ledgers`, `transactions`) using the user's active MitID browser session.
Positions already include ISINs, and `/ledgers` exposes explicit per-currency cash pockets directly rather than requiring derivation from historical transaction `Saldo` rows.

## Decision Drivers

- Replace seven manual UTF-16LE CSV downloads with one atomic, schema-validated JSON upload across all accounts.
- Never store MitID cookies, session keys, CPR numbers, or personal owner metadata in exported files or Penge's database.
- Reuse Penge's existing Nordnet canonical schema, account-mapping config (`config/nordnet-accounts.yaml`), ISIN validation, and complete-snapshot zeroing rules ([ADR-0008](0008-nordnet-account-modelling.md), [ADR-0049](0049-nordnet-holdings-only-imports.md)) without requiring database schema changes.
- Retain UTF-16LE CSV imports as a first-class fallback.

## Considered Options

1. **Sanitized local JSON bundle (`penge.nordnet-bundle.v1`) + structured Penge importer** — a read-only DevTools console snippet gathers `/api/2/...` JSON during an interactive MitID session, strips PII/credentials in-browser, and downloads one versioned JSON bundle that Penge validates (`extra="forbid"`) and imports via CLI or Web UI **Imports**.
2. **Wait for Nordnet External API onboarding (#284)** — stay on manual multi-file CSV exports indefinitely while External API onboarding remains closed.
3. **Store raw Nordnet `/api/2/...` responses verbatim** — ingest raw SPA payloads and parse them downstream.

## Decision

We choose **Option 1**: define a versioned, sanitized JSON contract (`"schema": "penge.nordnet-bundle.v1"`) mirroring [ADR-0073](0073-mit-pfa-json-bundle-import.md) and route it through a dedicated `nordnet_bundle` source in Penge's staged **Imports** flow and `penge-nordnet --bundle` CLI.

Key rules:

- **Security and PII boundary:** The browser exporter calls only read-only `GET /api/2/...` endpoints with `{ credentials: "same-origin" }` and drops session cookies, auth headers, CPR/SSN fields, owner names, and contact metadata before downloading the JSON file. On ingest, Pydantic models enforce `extra="forbid"` and recursively reject forbidden PII/credential keys anywhere in the payload.
- **Canonical mapping and ledger cash precedence:**
  - `transactions` map to canonical `ParsedTransaction` records using the same Nordnet type mapping and internal-transfer rules as the CSV parser ([ADR-0008](0008-nordnet-account-modelling.md), [ADR-0042](0042-nordnet-interest-suffix-fallback.md)).
  - `holdings` carry explicit `(account_number, as_of, holdings[])` snapshots (with ISINs directly from `/positions`) and apply the exact same complete-snapshot zeroing rules as *Depotoversigt* uploads ([ADR-0049](0049-nordnet-holdings-only-imports.md)).
  - `cash_balances` carry optional explicit per-`(account_number, currency)` balances from `/ledgers`. When present for an `(account_number, currency)` pair, the ledger balance takes precedence over the transaction-`Saldo` fallback for that pair; currencies without an explicit ledger balance continue to fall back to `derive_cash_balances(transactions)`.
- **No schema migration required:** All records write to the existing `entity`, `account`, `instrument`, `transaction`, and `holding_snapshot` tables via `penge.ingest.nordnet.loader.load_records`.
- **Fallback preserved:** UTF-16LE `nordnet_transactions` and `nordnet_holdings` CSV uploads remain supported unchanged.

## Consequences

### Positive

- One MitID login and one JSON upload replaces seven CSV exports across all household Nordnet accounts.
- Explicit `/ledgers` balances capture Valutakonto cash pockets even when no recent transaction posted a `Saldo`.
- Zero new database tables or runtime browser dependencies.

### Negative

- Nordnet's internal `/api/2/...` web endpoints can change without notice; the browser export snippet may need occasional updates when Nordnet's frontend changes.
- Requires an interactive MitID session per export (aligned with the monthly ritual; unattended sync remains tracked in [Issue #284](https://github.com/autoditac/Penge/issues/284)).

### Neutral

- All downstream dbt models (`stg_nordnet__transactions`, `mart_position_value_daily`, `mart_returns_daily`) stay untouched because the bundle populates the exact same raw tables and natural keys.

## Alternatives in detail

### Wait for External API onboarding (#284)

External API onboarding has been closed with no announced reopening date; waiting leaves the monthly workflow stuck on seven manual CSV files.

### Store raw Nordnet API payloads verbatim

Raw `/api/2/...` responses include personal account-owner metadata, aliases, and UI-specific fields. Enforcing a clean, minimal bundle contract at the ingest boundary prevents PII from entering Postgres or staged import rows.

## Links

- [ADR-0008 — Nordnet account modelling](0008-nordnet-account-modelling.md)
- [ADR-0042 — Nordnet interest suffix fallback](0042-nordnet-interest-suffix-fallback.md)
- [ADR-0049 — Account-scoped Nordnet holdings-only imports](0049-nordnet-holdings-only-imports.md)
- [ADR-0073 — Mit PFA JSON bundle export and structured import](0073-mit-pfa-json-bundle-import.md)
- [Nordnet connector documentation](../connectors/nordnet.md)
- [Issue #487](https://github.com/autoditac/Penge/issues/487)
- [Issue #284](https://github.com/autoditac/Penge/issues/284)
