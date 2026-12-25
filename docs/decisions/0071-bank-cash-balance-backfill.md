# 0071 — Reconstruct pre-snapshot Enable Banking cash balances from booked transactions

- **Status:** Proposed
- **Date:** 2026-12-25
- **Deciders:** @autoditac
- **Tags:** analytics, dbt, ingest

## Context and Problem Statement

Enable Banking bank connectors (`gls`, `ebank`, `lunar`) import historical booked transactions (typically up to 12 months back) into `transaction`, while `/balances` only reports the account's current balance at sync time (stamped with the sync date per [ADR-0043](0043-enable-banking-dateless-balance-fallback.md)).

Because `mart_position_value_daily` ([ADR-0039](0039-returns-engine-twr-mwr.md)) forward-fills `holding_snapshot` and treats days before a position's first snapshot as zero, any bank account connected after its transaction history began is valued at `0` for the entire period before its first sync date.
When money moves from an already-connected bank account into a later-connected bank account during that pre-snapshot window, household net worth drops by the transfer amount until the receiving account's first balance snapshot lands (or the funds move onward to another tracked account).
Returns windows crossing the first snapshot date also see a positive balance appear with no capital at risk.

## Decision Drivers

- **Keep raw facts pure.** `holding_snapshot` stores bank- and statement-observed readings; derived ledger balances must not pollute the raw table.
- **Exact reconciliation.** Booked bank balances move exclusively by booked transaction amounts (`fee = 0`, `tax = 0`), so walking backwards from a clean observed balance recovers exact end-of-day balances.
- **Resilience to intraday races and pending payments.** A sync taken mid-day can precede same-day booked transactions, and the latest day's live balance can already reflect card payments that have not yet booked into `transaction`.
- **Automatic and self-healing.** Existing accounts and future newly connected bank accounts should gain historical balances on `dbt build` without manual one-off backfill scripts.
- **No accidental scope creep.** Brokerage, pension, and manual accounts must remain untouched because their cash balances are not purely closed Enable Banking ledgers.

## Considered Options

1. **Backfill synthetic rows into `raw.holding_snapshot` in Python** — run during Enable Banking sync or via a CLI script. Rejected because it mixes derived rows with observed snapshots, locks in any day-1 intraday offset unless overwritten on later syncs, and requires re-running backfills whenever late-booked transactions arrive.
2. **Keep pre-snapshot balances at zero** — rejected because newly connected bank accounts cause multi-week artificial net-worth drops and broken return windows despite all underlying transactions already being in the database.
3. **Derive pre-snapshot cash balances in a dbt intermediate model (chosen)** — `int_bank_cash_snapshot` walks backwards from a quiet observed balance anchor using booked transactions and feeds `mart_position_value_daily` strictly for dates before each account's first observed snapshot.

## Decision Outcome

Chosen option: **Option 3**, a new dbt intermediate model `int_bank_cash_snapshot` materialized as a table in `analytics_intermediate`.

### Eligibility

An account is eligible when all of the following hold:

- `account.provider in ('gls', 'ebank', 'lunar')` (Enable Banking cash bank connectors; PayPal does not write canonical bank snapshots or transactions).
- The account has at least one observed cash `holding_snapshot` (`instrument.kind = 'cash'` in `account.currency`) and no non-cash snapshots (defensive guard against investment subaccounts).
- The account has at least one booked `transaction` strictly before its earliest observed `holding_snapshot` date (`first_observed_as_of`).

### Reconciled Anchor Selection

To avoid both day-1 intraday booking races and pending-payment offsets (whether early, persistent across unchanged readings, or on the latest day), every observed cash snapshot is scored by its implied pre-history ledger offset (`market_value - sum(tx <= as_of)`). Snapshots that reconcile across intervening bookings share the exact same offset, while intraday or pending readings diverge. Each eligible `(account_id, instrument_id)` accepts an offset only when:

1. **No conflict:** every observed snapshot agrees on the exact same `implied_offset` (`distinct_offsets = 1`, which also covers single-snapshot accounts).
2. **Independent balance-state corroboration with active settlement:** when offsets conflict, one unique offset is corroborated across at least two **distinct `market_value` levels** (`count(distinct market_value) >= 2`, strictly outranking every competing offset) **and** either still holds on the latest observed snapshot (`matches_latest`) or is followed only by a quiet lower-balance latest snapshot with zero intervening bookings (`latest_is_unbooked_debit_drop`, representing a fresh unbooked pending debit on the latest sync day rather than a settled hold). Counting distinct reconciled balance levels rejects repeated unchanged pending holds, while requiring either latest-snapshot agreement or an unbooked-debit-only drop rejects temporary pending holds that spanned bookings (even when interrupted by intraday readings) before settling to a higher offset on the latest snapshot.

The pre-snapshot cutoff (`first_observed_as_of`) is computed from **all** observed `holding_snapshot` rows for the `(account_id, instrument_id)` — including rows with a null `market_value` — so reconstructed dates never collide with rows retained by `mart_position_value_daily`.

When snapshots conflict and no unique offset meets the corroboration criteria above (for example, a persistent hold before new settled bookings arrive, a hold spanning bookings or interrupted by intraday readings before settling, or a booked credit offset by a new pending debit), reconstruction is deferred until subsequent booked balance movements confirm the settled offset.

Transaction booking dates use `(transaction.ts at time zone 'UTC')::date` because Enable Banking maps `booking_date` to UTC midnight in `ts`, and booked bank balances track booking dates rather than `value_date` (which is null on Lunar and reflects interest valuation on German banks).
`mart_returns_daily` likewise dates Enable Banking flows by `(transaction.ts at time zone 'UTC')::date` so flow timing matches booked cash balances while preserving `coalesce(value_date, ts::date)` for all other providers.

### Emitted Historical Snapshots

For every eligible `(account_id, instrument_id)`:

- For each distinct booking date `d < first_observed_as_of`, emit the end-of-day balance (`is_opening_balance = false`):
  `anchor_market_value - sum(amount for booking_date > d and booking_date <= anchor_as_of)`.
- If the implied opening balance immediately before `min(booking_date)` is non-zero, also emit one opening-balance row on `min(booking_date) - 1 day` (`is_opening_balance = true`, `anchor_market_value - sum(amount for booking_date <= anchor_as_of)`). `mart_returns_daily` consumes `is_opening_balance = true` rows as initialization capital flows across account, cash asset-class, and household scopes so pre-history cash balances never appear as investment gain when other accounts already have earlier history.

### Downstream Integration

- `int_fx_eur_daily` expands its calendar bounds to cover both `raw.holding_snapshot` and `int_bank_cash_snapshot`, preserving zero FX gaps on reconstructed dates.
- `mart_position_value_daily` unions `int_bank_cash_snapshot` into its non-PFA snapshot pool strictly before `first_observed_as_of`. Observed snapshots on and after `first_observed_as_of` are unchanged.
- `mart_net_worth_daily`, `mart_net_worth_chart_daily`, and `mart_returns_daily` automatically inherit the reconstructed history through `mart_position_value_daily`. Reconstructed cash balances are exact ledger arithmetic, not estimates, so `mart_net_worth_chart_daily.is_estimated` remains `false`.

### Consequences

- Good: newly connected Enable Banking accounts immediately contribute accurate historical cash balances across their imported transaction window with zero manual backfill.
- Good: raw `holding_snapshot` remains strictly observed data, and any day-1 intraday anchor automatically self-heals on the first quiet sync day.
- Good: return windows starting after `min(booking_date)` no longer fail with data-gap errors on newly connected bank accounts.
- Bad: brief settlement transit across untracked intermediaries (such as an external FX transfer service between two banks) still appears as a short transit dip until the receiving bank books the deposit.
- Bad: if an ASPSP omits a historical booking or adjusts an older transaction outside the synced window, reconstructed balances prior to `first_observed_as_of` would carry that offset.

## Links

- Issue: #459
- Related: [ADR-0039](0039-returns-engine-twr-mwr.md) (valuation panel and returns), [ADR-0043](0043-enable-banking-dateless-balance-fallback.md) (Enable Banking balance date fallback), [ADR-0070](0070-chart-valuation-between-statements.md) (chart valuation between statements)
