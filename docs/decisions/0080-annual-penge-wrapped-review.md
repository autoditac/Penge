# 0080 — Annual Penge Wrapped review API and interactive story tab

- **Status:** Proposed
- **Date:** 2027-01-01
- **Deciders:** @autoditac
- **Tags:** web, api, analytics, reporting

## Context and Problem Statement

Penge already exposes granular daily net-worth series, time-weighted returns,
and monthly household spending reports, but reviewing an entire calendar year
requires jumping across four tabs and mentally synthesizing growth drivers,
wins, areas of drift, and external household context. We wanted a yearly
"Wrapped" review inside the WebUI — inspired by Spotify Wrapped — that
highlights achievements, surfaces candid friction points, and compares the
household against published Danish household statistics without committing any
real household numbers or personal commentary into Git.

## Decision Drivers

- **Zero personal data in Git (`AGENTS.md` Rule 2):** All household figures,
  merchants, achievements, and watch-outs must be computed live from Postgres
  for any selected year, backed only by synthetic demo fixtures in the repo.
- **Single source of truth for money & FX:** Wrapped metrics must reuse the
  existing chart-valued net-worth mart, TWR engine, and household allocation
  aggregator so figures never diverge from Overview, Performance, or Spending.
- **Auditable Denmark benchmarks:** External comparisons must cite official
  Danmarks Statistik (DST) tables and reference years transparently rather than
  using opaque rules of thumb.
- **Accessible motion without heavy dependencies:** Story-style choreography
  should run smoothly on desktop and mobile PWA without adding a third-party
  animation runtime, while honoring `prefers-reduced-motion`.

## Considered Options

1. **Option A — Static yearly Markdown/HTML report generated per year** — easy
   to produce once, but risks leaking real household figures into Git or going
   stale as transactions are reclassified.
2. **Option B — Client-side aggregation over existing read endpoints** — avoids
   a new API route, but would require fetching hundreds of daily rows and
   paginated household transactions into the browser to rank merchants,
   weekdays, and watch-outs.
3. **Option C — Dedicated read-only `GET /wrapped/annual` endpoint + lazy-loaded
   `/wrapped` WebUI story tab** — server computes the bounded annual summary
   from existing marts and household reporting helpers, attaches cited public
   DST reference constants, and streams one compact JSON payload to a
   CSS/SVG-animated 8-card story experience.

## Decision

We chose **Option C**, because computing the annual rollup server-side keeps
all financial math in `Decimal` on the Python analytics layer, guarantees
exact alignment with the existing marts and household classification rules,
keeps the browser bundle lean via route-level lazy loading, and keeps zero
real financial data in the repository.

Public Denmark benchmarks are maintained as documented constants referencing
Danmarks Statistik tables `FORMUE11` (2025 adult net-worth median and mean,
scaled 2× for a two-adult couple reference), `FU02` (2024 household
consumption, groceries share, and housing share), and `NAHO` (2024 household
savings ratio). Achievements and watch-outs are emitted as typed machine codes
localized in German and English in the WebUI.

## Consequences

### Positive

- Works dynamically for any calendar year (`2025`, `2026`, `2027`, …) and
  reflects new reclassifications or imports immediately.
- Reuses `mart_net_worth_chart_daily`, `mart_returns_daily`, and
  `penge.analytics.household` directly; no new database tables or migrations
  are required.
- Zero new npm or Python dependencies; CSS keyframes + `requestAnimationFrame`
  count-ups honor `prefers-reduced-motion`.

### Negative

- Published Danmarks Statistik reference constants require an occasional manual
  annual refresh when DST publishes new `FORMUE11` / `FU02` / `NAHO` editions.
- Watch-out thresholds (e.g. cash drag months, food/dining share, PKV net gap)
  are heuristic defaults and may need tuning over time.

### Neutral

- Adds a fifth primary navigation tab (`Wrapped`) in `AppShell`, keeping the
  existing routes unchanged and lazy-loading the Wrapped chunk on demand.

## Alternatives in detail

### Option A — Static yearly Markdown/HTML report

Rejected because static snapshots cannot safely live in Git under Rule 2, go
stale immediately after spending reclassifications, and do not provide an
interactive in-app experience.

### Option B — Client-side aggregation over existing read endpoints

Rejected because fetching full-year paginated transaction lists into the
browser solely to compute merchant rankings, busiest weekdays, and PKV gaps
would duplicate server aggregation logic and slow down mobile PWA loads.

## Links

- [src/penge/api/wrapped_models.py](../../src/penge/api/wrapped_models.py)
- [src/penge/api/wrapped.py](../../src/penge/api/wrapped.py)
- [apps/web/src/pages/Wrapped.tsx](../../apps/web/src/pages/Wrapped.tsx)
- [ADR-0050 — Household transaction corrections and reporting](0050-household-transaction-corrections.md)
- [ADR-0077 — Returns onboarding, transfers, and sparse flow alignment](0077-returns-onboarding-transfers-and-sparse-flow-alignment.md)
