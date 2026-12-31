# 0079 — Growney JSON bundle export and structured import

- **Status:** Proposed
- **Date:** 2026-12-31
- **Deciders:** @autoditac
- **Tags:** ingest, web, security

## Context and Problem Statement

Growney accounts are held at Sutor Bank, which emits quarterly **Depotauszug**
PDFs (`penge-growney`, Issue #19).
Quarterly PDFs leave intra-quarter valuation gaps and require downloading and
uploading PDFs one quarter at a time.

Like Mit PFA ([ADR-0073](0073-mit-pfa-json-bundle-import.md)) and Nordnet
([ADR-0074](0074-nordnet-json-bundle-import.md)), Growney's web customer portal
(`https://mein.growney.de`) serves structured read-only same-origin endpoints
using the user's active browser session:

- `GET /user/get-portfolios-data` — goal metadata (`st_id`, strategy title) and
  cash balance;
- `GET /performance/render` — full per-goal daily historical valuation series
  (`Depotwert` & `Investiert`) plus current per-ISIN ETF holdings
  (`denomination`, `nav`, `nav_date`, `value`, `depotid`);
- `GET /user/transaction` — complete single-page transaction history with
  stable booking IDs (`b_<id>`).

## Decision Drivers

- Match the established Mit PFA and Nordnet read-only browser-exporter +
  sanitized JSON bundle workflow.
- Never persist PII or credentials (`user`, `taxes`, `tin`, `tax_id`, `iban`,
  `bic`, cookies, tokens) in exported JSON bundles or Penge's database.
- Import full daily historical portfolio valuations from Growney alongside
  current per-ISIN ETF holdings **without** double-counting when
  `mart_position_value_daily` carries forward each instrument independently.
- Keep quarterly Sutor Bank PDF imports supported as a first-class fallback
  with no database schema migration.

## Considered Options

1. **Sanitized local JSON bundle (`penge.growney-bundle.v1`) + structured
   importer** — a read-only DevTools console snippet fetches the three
   same-origin `GET` endpoints on `mein.growney.de`, strips all PII in-browser,
   and downloads one versioned JSON bundle validated (`extra="forbid"`) and
   loaded via `penge-growney --bundle` or WebUI **Imports** (`growney_bundle`).
2. **Continue with quarterly Sutor PDFs only** — leaves 90-day valuation gaps
   and forces manual quarterly PDF downloads.
3. **Store raw Growney portal payloads verbatim** — exposes TINs, IBANs, tax
   records, and user profile metadata inside staged rows and Postgres.

## Decision

We choose **Option 1**: define `"schema": "penge.growney-bundle.v1"` mirroring
[ADR-0073](0073-mit-pfa-json-bundle-import.md) and
[ADR-0074](0074-nordnet-json-bundle-import.md), routed through
`growney_bundle` in staged **Imports** and `penge-growney --bundle`.

Key rules:

- **Security and PII boundary:** The browser exporter performs only read-only
  `GET` requests with `{ credentials: "same-origin" }` on `mein.growney.de`,
  omits `user`, `taxes`, IBAN, BIC, TIN, and tokens, and Pydantic validation
  recursively rejects forbidden PII/credential keys with `extra="forbid"`.
- **Non-double-counting historical daily valuation handover:** Pre-ETF-snapshot
  daily valuations from `/performance/render` are written under a synthetic
  security instrument (`GROWNEY:HISTORY:<depot_number>`) strictly for dates
  before the earliest per-ISIN ETF snapshot on the account (`as_of <
  earliest_real_as_of`), with an explicit zero-quantity handover row on
  `earliest_real_as_of`. Both instruments share the same `account_id` and
  `security` asset class, so `mart_net_worth_daily` and `mart_returns_daily`
  transition smoothly from daily historical totals to live per-ISIN ETF
  holdings on first and repeat imports.
- **Complete-snapshot zeroing:** On each per-ISIN snapshot `as_of`, previously
  held security ISINs absent from the new snapshot are zeroed cleanly (mirroring
  [ADR-0049](0049-nordnet-holdings-only-imports.md)).
- **Stable transaction IDs and signs:** Portal booking IDs map to
  `growney:booking:<id>` with canonical signed EUR amounts (outflows negative,
  inflows positive), while Sutor PDFs retain `synthesize_external_id`.

## Consequences

### Positive

- One login on `mein.growney.de` and one JSON upload imports full daily
  historical EUR valuations, current per-ISIN ETF holdings, and complete
  transaction history across all goals.
- No database migration or runtime browser dependency required.

### Negative

- Depends on `mein.growney.de` internal JSON and SSR DOM markup, which can
  change without notice; quarterly Sutor PDFs remain available as fallback.

### Neutral

- `stg_growney__transactions` adds `tax` to `accepted_values` for Growney
  `Steuer` / `Vorabpauschale` bookings alongside existing canonical kinds.

## Alternatives in detail

### Quarterly Sutor PDFs only

Requires waiting for quarter-end statements and leaves intra-quarter gaps in
net-worth and TWR tracking.

### Raw portal payload ingestion

Raw `/user/get-portfolios-data` responses contain tax IDs (`tin`), customer
IBAN/BIC, and residency metadata that must not enter Penge.

## Links

- [ADR-0049 — Account-scoped Nordnet holdings-only imports](0049-nordnet-holdings-only-imports.md)
- [ADR-0073 — Mit PFA JSON bundle export and structured import](0073-mit-pfa-json-bundle-import.md)
- [ADR-0074 — Nordnet JSON bundle export and structured import](0074-nordnet-json-bundle-import.md)
- [Growney connector documentation](../connectors/growney.md)
