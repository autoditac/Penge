# ADR-0077: Returns onboarding capital, verified transfer alignment, and sparse-snapshot flow dating

- **Status:** Proposed
- **Date:** 2026-12-30
- **Deciders:** Household owner

## Context

In the Performance dashboard (`/performance`, ADR-0039), `mart_returns_daily` exhibited three recurring distortions on real multi-provider household data:

1. **Staggered non-bank account onboarding counted as market return:** Enable Banking accounts received a pre-history opening balance flow in `int_bank_cash_snapshot` (ADR-0071), but non-bank accounts (e.g., Nordnet brokerage depots, manual pensions, and manual real estate) did not. When pre-existing investment or pension accounts first entered tracking on `2025-12-31` while other accounts were already active, their entire initial balance (~225k EUR) appeared as a single-day `+52%` household market gain in both TWR and the cumulative "What moved net worth" chart.
2. **Verified own-account transfers and pre-booking holds leaked into returns and external flows:** `int_transfer_in_transit_daily` (ADR-0072) bridged verified own-account transfer lags and pre-booking Enable Banking holds in `mart_net_worth_chart_daily`, but `mart_returns_daily` still treated verified `household_classification` transfers as external `deposit`/`withdrawal` flows and did not adjust for pre-booking pending holds. A Sunday pre-booking hold followed by Monday booking caused a spurious `-45%` one-day cash TWR crash (with a `NULL` recovery factor on the booking day) and a temporary `-60k EUR` dip in cumulative household contributions.
3. **Flows dated between sparse brokerage holding snapshots caused opposing fake TWR spikes:** On brokerage providers without daily holding snapshots (e.g., Nordnet CSV/bundle imports), buys and internal transfers dated weeks before the next holding snapshot hit a flat forward-filled valuation (producing an artificial crash on the trade date) followed by an artificial gain when the next snapshot arrived.

In addition, the `security` instrument kind lacked a localized display label in the WebUI (`knownAssetClasses`), rendering raw `"security"` in the German and English Performance legends.

## Decision

1. **Account-onboarding `begin_mv` adjustment in `mart_returns_daily`:** On a reporting account's first positive valuation day (excluding `int_bank_cash_snapshot.is_opening_balance` accounts and `pfa_handover` dates), any initial market value not already explained by same-day positive flows on that account is added to `begin_mv_eur` and `begin_mv_dkk` across the `account`, `asset_class`, and `household` scopes. Pre-existing capital entering tracking therefore produces zero fake market growth and zero fake external contribution.
2. **Verified own-account transfers and in-transit alignment in `mart_returns_daily`:**
   - Expose `booked_delta_acct_ccy` and `pending_delta_acct_ccy` alongside `delta_acct_ccy` in `int_transfer_in_transit_daily`.
   - Reclassify verified `household_classification` (`treatment = 'transfer'`, `review_state = 'classified'`, matching source fingerprint) `deposit`/`withdrawal` rows as `internal_transfer` inside `mart_returns_daily`, excluding them from household external flows while preserving account-scope flows.
   - Exclude verified linked cash-to-cash transfer legs from `asset_class = 'cash'` flows, and add in-transit adjustments (`pending_delta` at `account` scope; `booked_delta + pending_delta` at `household` and `asset_class = 'cash'` scopes) to `end_mv`.
3. **Sparse-snapshot flow date alignment for brokerage providers:** For brokerage providers without daily holdings statements (`provider in ('nordnet', 'growney')`), align each transaction's return-flow date to the earliest observed `holding_snapshot` date on or after the transaction date for the matching valuation grain (falling back to the transaction date when no later snapshot exists). Daily-snapshotted accounts, manual/PFA accounts, and same-day snapshots are unaffected.
4. **WebUI asset-class label:** Register `"security"` in `apps/web/src/accountKinds.ts` with English (`"Securities"`) and German (`"Wertpapiere"`) labels.

## Consequences

- **Positive:**
  - Cumulative external flows and cumulative market growth in "What moved net worth" match actual savings and organic market appreciation without artificial onboarding jumps or internal-transfer dips.
  - Cash TWR stays anchored near `100` (reflecting interest and FX rather than pre-booking holds or bank-to-brokerage transfers).
  - Sparse brokerage imports no longer fabricate multi-hundred-percent swings between snapshot dates.
  - No breaking schema changes to `mart_returns_daily`, `apps/api`, `apps/mcp`, or `mart_net_worth_daily` (statement balances remain untouched).
- **Trade-offs / limitations:**
  - Between sparse brokerage snapshots, trades are attributed to the next observed snapshot date, so intra-interval TWR timing is coarser until denser snapshots are imported.
  - Manual pension accounts without recorded contribution transactions still reflect contributions inside balance changes until structured contribution history is imported.

## Alternatives considered

1. **Inject onboarding balances as `deposit` flows in `net_flow` (like `int_bank_cash_snapshot`):** Rejected for non-bank onboarding because `contributionGrowthSeries` sums `net_flow` into cumulative external contributions; putting 225k EUR of pre-existing assets into `net_flow` would merely move the 225k EUR spike from the market-growth curve to the contributions curve.
2. **Synthesize daily brokerage holdings in `mart_position_value_daily`:** Rejected for this fix because mutating `mart_position_value_daily` would alter statement-anchored `mart_net_worth_daily` balances outside observed statements; aligning flows in `mart_returns_daily` keeps statement balances untouched.
