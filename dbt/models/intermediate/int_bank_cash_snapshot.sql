{{ config(materialized='table') }}

-- Reconstructed pre-snapshot cash balances for Enable Banking bank accounts
-- (`gls`, `ebank`, `lunar`, `wise`), derived by walking backwards from a
-- reconciled observed balance anchor using booked transactions (ADR-0071).
--
-- Emits rows strictly before each account's earliest observed
-- `holding_snapshot` (including null-valued snapshots so reconstructed rows
-- never collide with rows retained by `mart_position_value_daily`):
--   * one end-of-day row per historical booking date `< first_observed_as_of`
--     (`is_opening_balance = false`),
--   * plus one opening-balance row on `min(booking_date) - 1 day` when the
--     implied pre-history balance is non-zero (`is_opening_balance = true`,
--     so `mart_returns_daily` treats the introduced pre-history balance as
--     initialization capital rather than investment return).
--
-- Observed snapshots on and after `first_observed_as_of` remain untouched.

with
account_instrument_counts as (
    select
        hs.account_id,
        count(distinct hs.instrument_id) as instrument_count,
        bool_and(i.kind = 'cash' and i.currency = a.currency)
            as is_single_currency_cash
    from {{ source('raw', 'holding_snapshot') }} as hs
    inner join {{ source('raw', 'account') }} as a on hs.account_id = a.id
    inner join {{ source('raw', 'instrument') }} as i on hs.instrument_id = i.id
    where a.provider in ('gls', 'ebank', 'lunar', 'wise')
    group by hs.account_id
),

eligible_accounts as (
    select
        aic.account_id,
        a.currency as account_currency
    from account_instrument_counts as aic
    inner join {{ source('raw', 'account') }} as a on aic.account_id = a.id
    where
        aic.instrument_count = 1
        and aic.is_single_currency_cash
),

-- Derive `first_observed_as_of` from ALL raw snapshots (including null
-- valuations) so reconstructed dates never collide with rows retained by
-- `mart_position_value_daily`.
first_observed_dates as (
    select
        hs.account_id,
        hs.instrument_id,
        min(hs.as_of) as first_observed_as_of
    from {{ source('raw', 'holding_snapshot') }} as hs
    inner join eligible_accounts as ea on hs.account_id = ea.account_id
    group by
        hs.account_id,
        hs.instrument_id
),

observed_cash_snapshots as (
    select
        hs.account_id,
        hs.instrument_id,
        hs.as_of,
        hs.market_value,
        fo.first_observed_as_of,
        max(hs.as_of) over (
            partition by hs.account_id, hs.instrument_id
        ) as last_observed_as_of
    from {{ source('raw', 'holding_snapshot') }} as hs
    inner join first_observed_dates as fo
        on
            hs.account_id = fo.account_id
            and hs.instrument_id = fo.instrument_id
    where hs.market_value is not null
),

daily_tx as (
    select
        t.account_id,
        (t.ts at time zone 'UTC')::date as tx_date,
        sum(t.amount) as day_net,
        count(*) as tx_count
    from {{ source('raw', 'transaction') }} as t
    inner join eligible_accounts as ea on t.account_id = ea.account_id
    where t.amount is not null
    group by
        t.account_id,
        (t.ts at time zone 'UTC')::date
),

-- Compute each observed snapshot's cumulative booked transactions and implied
-- pre-history ledger offset (`market_value - sum(tx <= as_of)`). Snapshots
-- that reconcile across intervening bookings share the exact same offset;
-- intraday syncs and pending-payment balances diverge.
snapshot_tx_totals as (
    select
        ocs.account_id,
        ocs.instrument_id,
        ocs.as_of,
        ocs.market_value,
        ocs.first_observed_as_of,
        ocs.last_observed_as_of,
        coalesce(
            sum(case when ocs.as_of = dt.tx_date then dt.tx_count else 0 end),
            0
        ) as tx_count_on_day,
        coalesce(sum(dt.tx_count), 0) as cum_tx_count_up_to_day,
        coalesce(sum(dt.day_net), 0::numeric) as cum_tx_up_to_day
    from observed_cash_snapshots as ocs
    left join daily_tx as dt
        on
            ocs.account_id = dt.account_id
            and ocs.as_of >= dt.tx_date
    group by
        ocs.account_id,
        ocs.instrument_id,
        ocs.as_of,
        ocs.market_value,
        ocs.first_observed_as_of,
        ocs.last_observed_as_of
),

snapshot_reconciliation as (
    select
        account_id,
        instrument_id,
        as_of,
        market_value,
        first_observed_as_of,
        last_observed_as_of,
        tx_count_on_day,
        cum_tx_count_up_to_day,
        (market_value - cum_tx_up_to_day)::numeric(20, 4) as implied_offset
    from snapshot_tx_totals
),

latest_snapshot as (
    select
        account_id,
        instrument_id,
        as_of as latest_as_of,
        tx_count_on_day as latest_tx_count_on_day,
        cum_tx_count_up_to_day as latest_cum_tx_count,
        implied_offset as latest_implied_offset
    from snapshot_reconciliation
    where as_of = last_observed_as_of
),

-- Count distinct reconciled balance levels per implied offset rather than raw
-- snapshot rows, so repeated unchanged readings of a persistent pending hold
-- only count as 1 state.
offset_stats as (
    select
        account_id,
        instrument_id,
        implied_offset,
        count(distinct market_value) as reconciled_states,
        max(as_of) as max_as_of
    from snapshot_reconciliation
    group by
        account_id,
        instrument_id,
        implied_offset
),

-- Capture the cumulative booked transaction count at each offset's latest
-- snapshot so we can verify zero intervening bookings (not just zero net
-- movement) between that offset and a lower latest live balance.
offset_latest_cum_tx as (
    select
        os.account_id,
        os.instrument_id,
        os.implied_offset,
        os.reconciled_states,
        os.max_as_of,
        sr.cum_tx_count_up_to_day as offset_max_cum_tx_count
    from offset_stats as os
    inner join snapshot_reconciliation as sr
        on
            os.account_id = sr.account_id
            and os.instrument_id = sr.instrument_id
            and os.max_as_of = sr.as_of
),

ranked_offsets as (
    select
        account_id,
        instrument_id,
        implied_offset,
        reconciled_states,
        max_as_of,
        offset_max_cum_tx_count,
        count(*) over (
            partition by account_id, instrument_id
        ) as distinct_offsets,
        max(reconciled_states) over (
            partition by account_id, instrument_id
        ) as max_reconciled_states,
        sum(reconciled_states) over (
            partition by account_id, instrument_id
        ) as total_reconciled_states
    from offset_latest_cum_tx
),

offset_leaders as (
    select
        ro.account_id,
        ro.instrument_id,
        ro.implied_offset,
        ro.reconciled_states,
        ro.distinct_offsets,
        ro.max_reconciled_states,
        ro.max_as_of = ls.latest_as_of as matches_latest,
        (
            ls.latest_tx_count_on_day = 0
            and ls.latest_cum_tx_count = ro.offset_max_cum_tx_count
            and ls.latest_implied_offset < ro.implied_offset
        ) as latest_is_unbooked_debit_drop,
        (
            ro.reconciled_states >= 5
            and ro.reconciled_states * 2 > ro.total_reconciled_states
            and coalesce(lo.reconciled_states, 0) = 1
            and ls.latest_implied_offset < ro.implied_offset
        ) as dominates_uncorroborated_debit_drop,
        sum(
            case
                when ro.reconciled_states = ro.max_reconciled_states then 1
                else 0
            end
        ) over (
            partition by ro.account_id, ro.instrument_id
        ) as leaders_at_max
    from ranked_offsets as ro
    inner join latest_snapshot as ls
        on
            ro.account_id = ls.account_id
            and ro.instrument_id = ls.instrument_id
    left join offset_stats as lo
        on
            ls.account_id = lo.account_id
            and ls.instrument_id = lo.instrument_id
            and ls.latest_implied_offset = lo.implied_offset
),

-- Accept an implied offset only when:
--   1. Every observed snapshot agrees (`distinct_offsets = 1`), OR
--   2. One unique offset is corroborated across at least 2 distinct balance
--      states (`reconciled_states >= 2` and `leaders_at_max = 1`) AND either:
--        * still holds on the latest observed snapshot (`matches_latest`), OR
--        * the latest snapshot is a quiet lower-balance reading with zero
--          intervening bookings (`latest_is_unbooked_debit_drop`, i.e. a fresh
--          pending debit on the latest sync day rather than a settled hold), OR
--        * the offset holds a strict majority of all reconciled balance states
--          (`reconciled_states >= 5` and `> 50%` of total states) while the
--          latest reading is an uncorroborated single-state lower-balance drop
--          (`dominates_uncorroborated_debit_drop`, e.g. a holiday pending hold
--          right after recent bookings).
-- Otherwise defer reconstruction until booked balance movements settle the
-- conflict.
accepted_offsets as (
    select
        account_id,
        instrument_id,
        implied_offset
    from offset_leaders
    where
        distinct_offsets = 1
        or (
            reconciled_states >= 2
            and reconciled_states = max_reconciled_states
            and leaders_at_max = 1
            and (
                matches_latest
                or latest_is_unbooked_debit_drop
                or dominates_uncorroborated_debit_drop
            )
        )
),

anchor_candidates as (
    select
        sr.account_id,
        sr.instrument_id,
        sr.as_of as anchor_as_of,
        sr.market_value as anchor_market_value,
        sr.first_observed_as_of,
        row_number() over (
            partition by sr.account_id, sr.instrument_id
            order by
                (sr.tx_count_on_day = 0) desc,
                sr.as_of desc
        ) as rn
    from snapshot_reconciliation as sr
    inner join accepted_offsets as ao
        on
            sr.account_id = ao.account_id
            and sr.instrument_id = ao.instrument_id
            and sr.implied_offset = ao.implied_offset
),

anchors as (
    select
        account_id,
        instrument_id,
        anchor_as_of,
        anchor_market_value,
        first_observed_as_of
    from anchor_candidates
    where rn = 1
),

-- Cumulative transactions up to and including `anchor_as_of` so each day's
-- end-of-day balance is `anchor_market_value - sum(tx strictly after day)`.
tx_up_to_anchor as (
    select
        a.account_id,
        a.instrument_id,
        a.anchor_as_of,
        a.anchor_market_value,
        a.first_observed_as_of,
        dt.tx_date,
        dt.day_net,
        min(dt.tx_date) over (
            partition by a.account_id, a.instrument_id
        ) as first_tx_date,
        sum(dt.day_net) over (
            partition by a.account_id, a.instrument_id
            order by dt.tx_date desc
            rows between unbounded preceding and 1 preceding
        ) as tx_after_day
    from anchors as a
    inner join daily_tx as dt
        on
            a.account_id = dt.account_id
            and a.anchor_as_of >= dt.tx_date
),

reconstructed_tx_days as (
    select
        account_id,
        instrument_id,
        tx_date as as_of,
        (
            anchor_market_value - coalesce(tx_after_day, 0::numeric)
        )::numeric(20, 4) as market_value,
        false as is_opening_balance
    from tx_up_to_anchor
    where tx_date < first_observed_as_of
),

opening_days as (
    select
        account_id,
        instrument_id,
        (first_tx_date - 1)::date as as_of,
        (
            anchor_market_value
            - coalesce(tx_after_day, 0::numeric)
            - day_net
        )::numeric(20, 4) as market_value,
        true as is_opening_balance
    from tx_up_to_anchor
    where
        tx_date = first_tx_date
        and first_tx_date < first_observed_as_of
        and (
            anchor_market_value
            - coalesce(tx_after_day, 0::numeric)
            - day_net
        ) <> 0
),

final as (
    select
        account_id,
        instrument_id,
        as_of,
        market_value,
        is_opening_balance
    from reconstructed_tx_days

    union all

    select
        account_id,
        instrument_id,
        as_of,
        market_value,
        is_opening_balance
    from opening_days
)

select * from final
