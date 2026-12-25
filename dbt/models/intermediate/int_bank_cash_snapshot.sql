{{ config(materialized='table') }}

-- Reconstructed pre-snapshot cash balances for Enable Banking bank accounts
-- (`gls`, `ebank`, `lunar`), derived by walking backwards from a reconciled
-- observed balance anchor using booked transactions (ADR-0071).
--
-- Emits rows strictly before each account's earliest observed
-- `holding_snapshot`:
--   * one end-of-day row per historical booking date `< first_observed_as_of`,
--   * plus one opening-balance row on `min(booking_date) - 1 day` when the
--     implied pre-history balance is non-zero (prevents spurious inception-day
--     returns in `mart_returns_daily`).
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
    where a.provider in ('gls', 'ebank', 'lunar')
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

observed_cash_snapshots as (
    select
        hs.account_id,
        hs.instrument_id,
        hs.as_of,
        hs.market_value,
        min(hs.as_of) over (
            partition by hs.account_id, hs.instrument_id
        ) as first_observed_as_of
    from {{ source('raw', 'holding_snapshot') }} as hs
    inner join eligible_accounts as ea on hs.account_id = ea.account_id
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

-- Compute each observed snapshot's implied pre-history ledger offset
-- (`market_value - sum(tx <= as_of)`). Snapshots that reconcile across
-- intervening bookings share the exact same offset; intraday syncs and
-- pending-payment balances diverge from the settled ledger offset.
snapshot_tx_totals as (
    select
        ocs.account_id,
        ocs.instrument_id,
        ocs.as_of,
        ocs.market_value,
        ocs.first_observed_as_of,
        coalesce(
            sum(case when ocs.as_of = dt.tx_date then dt.tx_count else 0 end),
            0
        ) as tx_count_on_day,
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
        ocs.first_observed_as_of
),

snapshot_reconciliation as (
    select
        account_id,
        instrument_id,
        as_of,
        market_value,
        first_observed_as_of,
        tx_count_on_day,
        (market_value - cum_tx_up_to_day)::numeric(20, 4) as implied_offset
    from snapshot_tx_totals
),

scored_anchors as (
    select
        account_id,
        instrument_id,
        as_of as anchor_as_of,
        market_value as anchor_market_value,
        first_observed_as_of,
        tx_count_on_day,
        count(*) over (
            partition by account_id, instrument_id, implied_offset
        ) as reconciling_snapshot_count
    from snapshot_reconciliation
),

-- Prefer the offset confirmed by the largest number of reconciling snapshots
-- (rejecting both early and late pending/intraday anomalies). On a tie (such
-- as two snapshots bracketing a newly booked pending payment), prefer a quiet
-- day and then the later snapshot once the booking has settled.
anchor_candidates as (
    select
        account_id,
        instrument_id,
        anchor_as_of,
        anchor_market_value,
        first_observed_as_of,
        row_number() over (
            partition by account_id, instrument_id
            order by
                reconciling_snapshot_count desc,
                (tx_count_on_day = 0) desc,
                anchor_as_of desc
        ) as rn
    from scored_anchors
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
        )::numeric(20, 4) as market_value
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
        )::numeric(20, 4) as market_value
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
        market_value
    from reconstructed_tx_days

    union all

    select
        account_id,
        instrument_id,
        as_of,
        market_value
    from opening_days
)

select * from final
