# 0073 — Mit PFA JSON bundle export and structured import

- **Status:** Proposed
- **Date:** 2026-12-30
- **Deciders:** @autoditac
- **Tags:** ingest, web, security

## Context and Problem Statement

Mit PFA (`https://mit.pfa.dk`) exposes no official CSV, Excel, or REST API export.
Until now, Penge relied on parsing browser-printed PDFs (*Opsparingsoversigt* and *Opsparingsregnskab*, see [ADR-0061](0061-pfa-portal-observations.md)), which requires printing two separate pages that share a filename, is fragile against browser print pagination and text overlap, and omits structured portal data such as historical balance series (`/ds/api/temp/afkast`), dated monthly contributions (`/ds/api/indbetaling`), annual ÅOK/ÅOP cost breakdowns, and the retirement payout forecast (`/ds/api/temp/udbetalingsplan/pfaplan`).

Portal inspection confirmed that Mit PFA is a single-page app backed by structured JSON endpoints under `https://mit.pfa.dk/ds/api/...`, protected exclusively by MitID `HttpOnly` session cookies (with no bearer token, static API key, or OAuth refresh token).
Unattended background cron sync is therefore not possible without violating interactive MitID authentication boundaries.

## Decision Drivers

- Replace brittle PDF printouts with structured, schema-validated JSON without requiring unattended MitID automation.
- Never persist MitID session cookies, tokens, or CPR numbers in exported files or Penge's database.
- Preserve [ADR-0061](0061-pfa-portal-observations.md)'s strict separation between additive per-product holdings (`holding_snapshot`) and non-additive policy-wide observations.
- Allow a single monthly-ritual upload in Penge **Imports** (and `penge-pfa` CLI) to update product balances, policy summary, historical policy balances, dated contributions, and payout projections atomically and idempotently.

## Considered Options

1. **Sanitized local JSON bundle (`penge.mit-pfa-bundle.v1`) + structured Penge importer** — a read-only browser export snippet/helper gathers `/ds/api/...` JSON after interactive MitID login, strips PII/tokens in-browser, and downloads one versioned JSON bundle that Penge validates strictly (`extra="forbid"`) and imports via CLI or Web UI **Imports**.
2. **Keep browser-printed PDFs only** — continue printing two separate PDF views every month and accept missing historical series, contribution dates, ÅOK/ÅOP, and payout forecasts.
3. **Store raw Mit PFA API payloads verbatim in Postgres** — upload unvalidated raw portal responses and parse them downstream in dbt.

## Decision

We choose **Option 1**: define a versioned, sanitized JSON contract (`"schema": "penge.mit-pfa-bundle.v1"`) produced locally during the user's interactive MitID session and ingested through Penge's existing `pfa` connector and staged **Imports** wizard.

Key rules:

- **Security and PII boundary:** The browser exporter reads only read-only `GET /ds/api/...` endpoints using the active same-origin session and drops session cookies, document tokens, CPR numbers (`cprnr`), and employer/broker contact fields before writing the file. On ingest, Pydantic models enforce `extra="forbid"` and explicitly reject forbidden PII/secret keys anywhere in the payload.
- **Additive vs. non-additive separation (preserving ADR-0061):**
  - `products` (exact `aldersopsparing` / `ratepension` / `livrente` balances at `as_of`) write to `holding_snapshot` with ticker `PFA:PRODUCT:<KIND>`, reusing the exact same scope and same-date reconciliation rules as portal PDFs.
  - `policy_summary` writes to `pfa_policy_summary` (extended with nullable `settled_pal_skat_dkk`, `aaok_dkk`, and `aaop_pct`).
  - `historical_balances` (policy-wide date totals from `/ds/api/temp/afkast` without a product split) write to a dedicated non-additive table `pfa_policy_balance_observation` keyed by `(policy_number, as_of)`. They are never fabricated into per-product `holding_snapshot` rows.
  - `contributions` (dated monthly policy-level deposits from `/ds/api/indbetaling`) write to `pfa_policy_contribution` keyed by `(policy_number, external_id)` rather than inventing per-scheme `transaction` splits.
  - `payout_projections` (year-by-year pre-tax/after-tax retirement payout forecasts from `/ds/api/temp/udbetalingsplan/pfaplan`) write to `pfa_payout_projection` keyed by `(policy_number, as_of, year)` for downstream FIRE planning.
- **Coexistence with PDF imports:** Both annual *Pensionsoversigt* PDFs and Mit PFA portal PDFs remain fully supported; source auto-detection recognises `"penge.mit-pfa-bundle.v1"` as `pfa`.

## Consequences

### Positive

- One monthly Mit PFA JSON upload replaces multiple fragile PDF printouts and unlocks exact historical balance observations, dated monthly contributions, PAL-skat/ÅOK/ÅOP costs, and retirement payout forecasts.
- Strict schema validation (`extra="forbid"`) prevents MitID tokens or CPR numbers from accidentally entering Penge's database or staging store.
- Existing net-worth marts, return calculations, and manual-history handover ([ADR-0063](0063-pfa-manual-history.md)) continue to work unchanged.

### Negative

- Mit PFA's internal `/ds/api/temp/...` paths are undocumented and could change without notice; the local export snippet may need updates when PFA revamps its SPA.
- Requires one interactive MitID login per export (acceptable for a monthly pension update).

### Neutral

- Downgrading the migration drops only the new observation tables and nullable `pfa_policy_summary` columns; existing `holding_snapshot` and `pfa_policy_summary` rows remain intact.

## Alternatives in detail

### Keep browser-printed PDFs only

PDF printouts break on browser page-break text overlap, require two uploads for one observation date, and do not expose dated monthly contributions, arbitrary historical snapshots, or the multi-decade payout schedule needed for FIRE modelling.

### Store raw Mit PFA API payloads verbatim

Raw Mit PFA responses contain sensitive fields (`cprnr`, document download tokens, employer metadata) and deeply nested UI-specific content IDs (`contentId`, `toolTipContentId`). Validating a clean, minimal bundle contract at the ingest boundary keeps PII out of Postgres and insulates downstream models from PFA frontend churn.

## Links

- [ADR-0061 — Separate Mit PFA product balances from policy observations](0061-pfa-portal-observations.md)
- [ADR-0063 — Count a PFA scheme once across the handover from manual balances](0063-pfa-manual-history.md)
- [PFA connector documentation](../connectors/pfa.md)
- [Issue #485](https://github.com/autoditac/Penge/issues/485)
