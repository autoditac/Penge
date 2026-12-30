# 0072 — In-transit cash for verified own-account transfers in net-worth charts

- **Status:** Proposed
- **Date:** 2026-12-30
- **Deciders:** @autoditac
- **Tags:** analytics, dbt, household, web

## Context and Problem Statement

`mart_net_worth_chart_daily` (ADR-0070) interpolates non-cash positions
between statement dates while keeping cash (`instrument.kind = 'cash'`)
at its reported daily bank balance. That is right for genuine spending
and income, which change household wealth in real steps.

It is misleading during **verified own-account transfers** across banks
or FX bridges (for example, Evangelische Bank → Wise → Lunar, or Lunar →
Nordnet). Real-world transfers routinely take 1–5+ calendar days due to
SEPA clearing, weekends, public holidays, and cross-currency settlement,
and some banks also deduct an outgoing transfer from their live
`/balances` snapshot one or more days before its `booking_date` (e.g. a
Sunday pending hold before a Monday booking). During those intermediate
days, summing raw account balances draws a sharp downward cliff (or a
1-day upward spike when a credit books ahead of its debit), compressing
the net-worth chart's y-axis even though the household never lost that
cash.

## Decision Drivers

- **Numbers stay reported values.** Headline totals, account lists,
  period changes, returns (`mart_returns_daily`), fees, and tax keep
  using exact statement balances (`statement_balance_*`).
- **Only verified transfers bridge.** Unclassified or unlinked bank
  movements never invent cash; only explicit `household_transaction_link`
  transfer groups backed by current `classified` `transfer` decisions
  participate.
- **Generous verified window.** Verified transfer groups may span up to
  10 calendar days (`max_date - min_date <= 10`) to cover weekends,
  holidays, international FX settlement, and brokerage funding without
  bridging unrelated month-apart movements.
- **Support split and returned legs.** Multi-leg transfers (e.g. two
  outgoing debits matched to one FX-bridge top-up plus an excess return
  back to the originating bank account) must conserve cash across the
  whole linked component without double-counting.
- **Handle pre-booking pending holds honestly.** When an originating
  bank's observed snapshot already reflects a pending outgoing transfer
  up to 3 days before its booking date, the chart bridge recovers only
  the verified shortfall bounded by upcoming transfer debits and
  remaining arriving credits.
- **Visible honesty.** Any day whose chart balance differs from its
  statement balance sets `is_estimated = true`, so tooltips continue to
  display both the chart value and the reported statement value.

## Considered Options

1. **Keep raw transit cliffs** — strictly mirrors bank statements, but
   creates misleading `-€60k` dips on household net-worth charts and
   destroys chart y-axis readability.
2. **Shift transaction booking dates or mutate `holding_snapshot`** —
   corrupts bank reconciliation, `int_bank_cash_snapshot`, and
   `mart_returns_daily`.
3. **Chart-only in-transit cash bridge (`int_transfer_in_transit_daily`, chosen)**
   — compute per-account, per-day transit adjustments from verified
   transfer link components and add them solely to the chart valuation
   columns in `mart_net_worth_chart_daily`.

## Decision Outcome

Chosen option: introduce a new intermediate model,
`int_transfer_in_transit_daily`, consumed only by
`mart_net_worth_chart_daily`.

1. **Verified transfer components:** Build undirected connected
   components over `raw.household_transaction_link` (`kind = 'transfer'`)
   where each bank leg has a current, non-drifted
   `household_classification` with `treatment = 'transfer'` and
   `review_state = 'classified'` (non-bank investment cash legs such as
   Nordnet `deposit`/`withdrawal`/`internal_transfer` are eligible when
   linked from a verified bank transfer). Retain components that contain
   both debit and credit legs and span at most 10 calendar days
   (`max_date - min_date <= 10`).
2. **Booked in-transit / early-credit offset (`min_date <= d < max_date`):**
   Compare cumulative debits and cumulative credits booked up to day `d`
   (in native currency for single-currency components, or converted to
   EUR via `int_fx_eur_daily` for cross-currency components).
   - If `debits_up_to_d > credits_up_to_d` (cash left the source account
     before arriving), add `min(net_outflow, remaining_credits)` to the
     originating debit account(s) proportionally.
   - If `credits_up_to_d > debits_up_to_d` (early credit booked ahead of
     the debit), subtract `min(net_inflow, remaining_debits)` from the
     receiving credit account(s) proportionally.
3. **Pre-booking pending transfer hold (`min_debit_date - 3 <= d < debit_date`):**
   For Enable Banking cash accounts (`gls`, `ebank`, `lunar`, `wise`)
   with an observed `holding_snapshot` on day `d` and a post-transfer
   observed anchor on or after `max_date`, compute the reconciled
   ledger balance on `d` by walking backwards from the anchor using
   booked transactions. Any positive shortfall `reconciled - observed`
   is added to the debit account's chart value, capped by both upcoming
   verified transfer debits on that account and remaining arriving
   credits (minus any booked transit already added on `d`).
4. **Same-account returned transfer links:** Permit explicit manual
   `kind = 'transfer'` links between opposite-sign transactions on the
   same account in `penge.household.service.validate_links` so excess or
   bounced transfer returns can be linked into the same transfer group.
   Automatic `transfer_pair` matching in `penge.household.transfers`
   continues to require distinct accounts.

### Consequences

- Good: Verified own-account transfers no longer produce false cliffs or
  double-count spikes in the Overview and Performance net-worth charts.
- Good: Statement balances, headline figures, returns, fees, and tax
  remain completely untouched and reconcile to bank statements to the
  cent.
- Good: Split transfers, cross-currency EUR↔DKK hops, bank-to-broker
  transfers, and weekend pending holds all work through one conservation
  rule.
- Bad: Multi-leg non-1:1 transfers (such as split debits with an excess
  return) still require the owner to link the legs manually before the
  bridge activates.
- Neutral: On transit days, `is_estimated` is `true` and the chart
  tooltip shows both the bridged chart value and the raw reported
  statement value.

## Links

- ADR-0050 (Household categorization and reconciliation links),
  ADR-0060 (Deterministic transfer pair defaults),
  ADR-0070 (Chart valuation between statements),
  ADR-0071 (Bank cash balance backfill).
