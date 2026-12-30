{{ config(materialized='table') }}

-- Daily chart-only in-transit cash adjustments for verified own-account
-- transfers (ADR-0072).
--
-- Consumed solely by `mart_net_worth_chart_daily` so headline totals,
-- statement balances, returns, fees, and tax stay 100% anchored to bank
-- statements. Emits at most one non-zero `delta_acct_ccy` row per
-- `(account_id, as_of)` for:
--   1. Booked transit days (`min_date <= as_of < max_date`) within verified
--      linked transfer components spanning up to 10 calendar days, bridging
--      both SEPA/FX lag dips (`debits > credits`) and early-credit spikes
--      (`credits > debits`).
--   2. Pre-booking pending transfer holds (`min_debit_date - 3 <= as_of <
--      debit_date`) when an Enable Banking account's observed snapshot already
--      deducted a verified transfer debit ahead of its booking date.

with recursive
verified_bank_tx as (
    select
        t.id as transaction_id,
        t.account_id
    from {{ source('raw', 'household_classification') }} as hc
    inner join {{ source('raw', 'transaction') }} as t
        on hc.transaction_id = t.id
    inner join {{ source('raw', 'account') }} as a
        on t.account_id = a.id
    where
        hc.treatment = 'transfer'
        and hc.review_state = 'classified'
        and hc.source_amount is not distinct from t.amount
        and hc.source_currency is not distinct from a.currency
        and hc.source_ts is not distinct from t.ts
        and hc.source_counterparty is not distinct from t.counterparty
        and hc.source_kind is not distinct from t.kind
        and t.amount is not null
        and t.amount <> 0
),

verified_links as (
    select
        l.transaction_id as src_id,
        l.related_transaction_id as dst_id
    from {{ source('raw', 'household_transaction_link') }} as l
    inner join verified_bank_tx as src
        on l.transaction_id = src.transaction_id
    inner join {{ source('raw', 'transaction') }} as dst_t
        on l.related_transaction_id = dst_t.id
    inner join {{ source('raw', 'account') }} as dst_a
        on dst_t.account_id = dst_a.id
    left join verified_bank_tx as dst_v
        on l.related_transaction_id = dst_v.transaction_id
    where
        l.kind = 'transfer'
        and l.transaction_id <> l.related_transaction_id
        and dst_t.amount is not null
        and dst_t.amount <> 0
        and (
            dst_v.transaction_id is not null
            or (
                dst_a.provider not in ('gls', 'ebank', 'lunar', 'wise')
                and dst_t.kind in (
                    'deposit', 'withdrawal', 'internal_transfer'
                )
            )
        )
),

undirected_edges as (
    select
        src_id,
        dst_id
    from verified_links

    union

    select
        dst_id as src_id,
        src_id as dst_id
    from verified_links
),

component_walk as (
    select distinct
        src_id as root_id,
        src_id as node_id,
        array[src_id] as visited_nodes
    from undirected_edges

    union all

    select
        cw.root_id,
        ue.dst_id as node_id,
        cw.visited_nodes || ue.dst_id as visited_nodes
    from component_walk as cw
    inner join undirected_edges as ue
        on cw.node_id = ue.src_id
    where
        not (ue.dst_id = any(cw.visited_nodes))
        and cardinality(cw.visited_nodes) < 16
),

components as (
    select
        root_id as transaction_id,
        min(node_id::text) as component_id
    from component_walk
    group by root_id
),

account_attribution as (
    select distinct on (hs.account_id)
        hs.account_id,
        i.kind as attribution_kind
    from {{ source('raw', 'holding_snapshot') }} as hs
    inner join {{ source('raw', 'instrument') }} as i
        on hs.instrument_id = i.id
    order by
        hs.account_id asc,
        (i.kind = 'cash') desc,
        hs.as_of asc,
        i.kind asc
),

component_legs_raw as (
    select
        c.component_id,
        t.id as transaction_id,
        t.account_id,
        a.provider,
        a.currency as account_currency,
        t.amount,
        (coalesce(aa.attribution_kind, 'cash') = 'cash') as is_cash_attributed,
        case
            when a.provider in ('gls', 'ebank', 'lunar', 'wise')
                then (t.ts at time zone 'UTC')::date
            else coalesce(t.value_date, (t.ts at time zone 'UTC')::date)
        end as tx_date
    from components as c
    inner join {{ source('raw', 'transaction') }} as t
        on c.transaction_id = t.id
    inner join {{ source('raw', 'account') }} as a
        on t.account_id = a.id
    left join account_attribution as aa
        on t.account_id = aa.account_id
    where
        t.amount is not null
        and t.amount <> 0
),

component_legs as (
    select
        lr.component_id,
        lr.transaction_id,
        lr.account_id,
        lr.provider,
        lr.account_currency,
        lr.amount,
        lr.is_cash_attributed,
        lr.tx_date,
        min(lr.account_currency) over (partition by lr.component_id)
        = max(lr.account_currency) over (partition by lr.component_id)
            as is_single_currency,
        case
            when lr.account_currency = 'EUR' then lr.amount
            else lr.amount / nullif(fx.eur_to_ccy, 0)
        end as amount_eur
    from component_legs_raw as lr
    left join {{ ref('int_fx_eur_daily') }} as fx
        on
            lr.tx_date = fx.as_of
            and lr.account_currency = fx.currency
),

component_legs_valued as (
    select
        component_id,
        transaction_id,
        account_id,
        provider,
        account_currency,
        amount,
        is_cash_attributed,
        tx_date,
        is_single_currency,
        case
            when is_single_currency then abs(amount)
            else abs(amount_eur)
        end as leg_value
    from component_legs
),

eligible_components as (
    select
        component_id,
        bool_and(is_single_currency) as is_single_currency,
        bool_and(is_cash_attributed) as is_all_cash_component,
        min(tx_date) as min_date,
        max(tx_date) as max_date,
        coalesce(
            sum(leg_value) filter (where amount < 0), 0::numeric
        ) as total_debits,
        coalesce(
            sum(leg_value) filter (where amount > 0), 0::numeric
        ) as total_credits,
        bool_and(leg_value is not null) as all_legs_valued
    from component_legs_valued
    group by component_id
    having
        coalesce(sum(leg_value) filter (where amount < 0), 0::numeric) > 0
        and coalesce(
            sum(leg_value) filter (where amount > 0), 0::numeric
        ) > 0
        and bool_and(leg_value is not null)
        and (max(tx_date) - min(tx_date)) <= 10
),

-- Part A: booked in-transit cash (`min_date <= as_of < max_date`).
booked_comp_days as (
    select
        ec.component_id,
        ec.is_single_currency,
        ec.is_all_cash_component,
        ec.total_debits,
        ec.total_credits,
        gs.as_of::date as as_of
    from eligible_components as ec
    cross join
        lateral generate_series(
            ec.min_date,
            ec.max_date - 1,
            interval '1 day'
        ) as gs (as_of)
    where ec.min_date < ec.max_date
),

booked_comp_flows as (
    select
        d.component_id,
        d.as_of,
        d.is_single_currency,
        d.is_all_cash_component,
        d.total_debits,
        d.total_credits,
        coalesce(
            sum(l.leg_value) filter (
                where l.amount < 0 and l.tx_date <= d.as_of
            ),
            0::numeric
        ) as debits_up_to_d,
        coalesce(
            sum(l.leg_value) filter (
                where l.amount > 0 and l.tx_date <= d.as_of
            ),
            0::numeric
        ) as credits_up_to_d
    from booked_comp_days as d
    inner join component_legs_valued as l
        on d.component_id = l.component_id
    group by
        d.component_id,
        d.as_of,
        d.is_single_currency,
        d.is_all_cash_component,
        d.total_debits,
        d.total_credits
),

booked_comp_deltas as (
    select
        component_id,
        as_of,
        is_single_currency,
        is_all_cash_component,
        debits_up_to_d,
        credits_up_to_d,
        case
            when debits_up_to_d > credits_up_to_d
                then least(
                    debits_up_to_d - credits_up_to_d,
                    total_credits - credits_up_to_d
                )
            when credits_up_to_d > debits_up_to_d
                then -least(
                    credits_up_to_d - debits_up_to_d,
                    total_debits - debits_up_to_d
                )
            else 0::numeric
        end as comp_delta
    from booked_comp_flows
),

booked_account_weights as (
    select
        d.component_id,
        d.as_of,
        d.is_single_currency,
        d.is_all_cash_component,
        d.comp_delta,
        l.account_id,
        l.account_currency,
        sum(l.leg_value) as account_side_value,
        case
            when d.comp_delta > 0 then d.debits_up_to_d
            else d.credits_up_to_d
        end as total_side_value
    from booked_comp_deltas as d
    inner join component_legs_valued as l
        on
            d.component_id = l.component_id
            and d.as_of >= l.tx_date
            and (
                (d.comp_delta > 0 and l.amount < 0)
                or (d.comp_delta < 0 and l.amount > 0)
            )
    where d.comp_delta <> 0
    group by
        d.component_id,
        d.as_of,
        d.is_single_currency,
        d.is_all_cash_component,
        d.comp_delta,
        d.debits_up_to_d,
        d.credits_up_to_d,
        l.account_id,
        l.account_currency
),

booked_account_deltas as (
    select
        w.component_id,
        w.account_id,
        w.as_of,
        w.is_all_cash_component,
        case
            when w.is_single_currency
                then w.comp_delta * w.account_side_value / w.total_side_value
            else
                w.comp_delta
                * w.account_side_value
                / w.total_side_value
                * fx.eur_to_ccy
        end as delta_acct_ccy
    from booked_account_weights as w
    left join {{ ref('int_fx_eur_daily') }} as fx
        on
            w.as_of = fx.as_of
            and w.account_currency = fx.currency
    where w.total_side_value > 0
),

-- Part B: pre-booking pending transfer holds on Enable Banking accounts
-- (`acct_min_debit_date - 3 <= as_of < acct_max_debit_date`).
debit_bank_accounts as (
    select
        l.component_id,
        l.account_id,
        l.account_currency,
        ec.is_single_currency,
        ec.max_date,
        min(l.tx_date) as acct_min_debit_date,
        max(l.tx_date) as acct_max_debit_date
    from component_legs_valued as l
    inner join eligible_components as ec
        on l.component_id = ec.component_id
    where
        l.amount < 0
        and l.provider in ('gls', 'ebank', 'lunar', 'wise')
    group by
        l.component_id,
        l.account_id,
        l.account_currency,
        ec.is_single_currency,
        ec.max_date
),

pending_candidate_days as (
    select
        dba.component_id,
        dba.account_id,
        dba.account_currency,
        dba.is_single_currency,
        dba.max_date,
        gs.as_of::date as as_of
    from debit_bank_accounts as dba
    cross join
        lateral generate_series(
            dba.acct_min_debit_date - 3,
            dba.acct_max_debit_date - 1,
            interval '1 day'
        ) as gs (as_of)
),

pending_observed as (
    select
        p.component_id,
        p.account_id,
        p.account_currency,
        p.is_single_currency,
        p.as_of,
        hs_d.market_value as observed_mv,
        hs_anchor.as_of as anchor_date,
        hs_anchor.market_value as anchor_mv
    from pending_candidate_days as p
    inner join {{ source('raw', 'holding_snapshot') }} as hs_d
        on
            p.account_id = hs_d.account_id
            and p.as_of = hs_d.as_of
    inner join {{ source('raw', 'instrument') }} as i_d
        on
            hs_d.instrument_id = i_d.id
            and p.account_currency = i_d.currency
            and i_d.kind = 'cash'
    inner join lateral (
        select
            hs_a.as_of,
            hs_a.market_value
        from {{ source('raw', 'holding_snapshot') }} as hs_a
        where
            hs_a.account_id = p.account_id
            and hs_a.instrument_id = hs_d.instrument_id
            and hs_a.as_of >= p.max_date
            and hs_a.as_of <= p.max_date + 7
            and hs_a.market_value is not null
        order by hs_a.as_of asc
        limit 1
    ) as hs_anchor on true
    where hs_d.market_value is not null
),

pending_reconciled as (
    select
        po.component_id,
        po.account_id,
        po.account_currency,
        po.is_single_currency,
        po.as_of,
        (
            po.anchor_mv
            - coalesce(tx_sum.net_tx, 0::numeric)
            - po.observed_mv
        ) as pending_drop
    from pending_observed as po
    left join lateral (
        select sum(t2.amount) as net_tx
        from {{ source('raw', 'transaction') }} as t2
        where
            t2.account_id = po.account_id
            and t2.amount is not null
            and (t2.ts at time zone 'UTC')::date > po.as_of
            and (t2.ts at time zone 'UTC')::date <= po.anchor_date
    ) as tx_sum on true
),

pending_bounds as (
    select
        pr.component_id,
        pr.account_id,
        pr.as_of,
        pr.pending_drop,
        coalesce(
            sum(abs(l.amount)) filter (
                where
                l.account_id = pr.account_id
                and l.amount < 0
                and l.tx_date > pr.as_of
            ),
            0::numeric
        ) as upcoming_acct_debits,
        case
            when pr.is_single_currency
                then
                    coalesce(
                        sum(l.leg_value) filter (
                            where l.amount > 0 and l.tx_date > pr.as_of
                        ),
                        0::numeric
                    )
            else
                coalesce(
                    sum(l.leg_value) filter (
                        where l.amount > 0 and l.tx_date > pr.as_of
                    ),
                    0::numeric
                ) * fx.eur_to_ccy
        end as remaining_credits_acct_ccy,
        coalesce(bad.delta_acct_ccy, 0::numeric) as booked_delta_acct_ccy
    from pending_reconciled as pr
    inner join component_legs_valued as l
        on pr.component_id = l.component_id
    left join {{ ref('int_fx_eur_daily') }} as fx
        on
            pr.as_of = fx.as_of
            and pr.account_currency = fx.currency
    left join booked_account_deltas as bad
        on
            pr.component_id = bad.component_id
            and pr.account_id = bad.account_id
            and pr.as_of = bad.as_of
    where pr.pending_drop >= 0.01
    group by
        pr.component_id,
        pr.account_id,
        pr.as_of,
        pr.pending_drop,
        pr.is_single_currency,
        fx.eur_to_ccy,
        bad.delta_acct_ccy
),

pending_account_deltas as (
    select
        account_id,
        as_of,
        least(
            sum(
                greatest(
                    0::numeric,
                    least(
                        pending_drop,
                        upcoming_acct_debits,
                        greatest(
                            0::numeric,
                            remaining_credits_acct_ccy
                            - greatest(0::numeric, booked_delta_acct_ccy)
                        )
                    )
                )
            ),
            max(pending_drop)
        ) as delta_acct_ccy
    from pending_bounds
    group by
        account_id,
        as_of
),

combined as (
    select
        account_id,
        as_of,
        delta_acct_ccy as booked_delta_acct_ccy,
        case
            when is_all_cash_component then delta_acct_ccy
            else 0::numeric
        end as booked_cash_delta_acct_ccy,
        0::numeric as pending_delta_acct_ccy
    from booked_account_deltas
    where delta_acct_ccy is not null

    union all

    select
        account_id,
        as_of,
        0::numeric as booked_delta_acct_ccy,
        0::numeric as booked_cash_delta_acct_ccy,
        delta_acct_ccy as pending_delta_acct_ccy
    from pending_account_deltas
    where delta_acct_ccy is not null
),

final as (
    select
        c.account_id,
        c.as_of,
        sum(c.booked_delta_acct_ccy)::numeric(20, 4) as booked_delta_acct_ccy,
        sum(c.booked_cash_delta_acct_ccy)::numeric(20, 4)
            as booked_cash_delta_acct_ccy,
        sum(c.pending_delta_acct_ccy)::numeric(20, 4) as pending_delta_acct_ccy,
        sum(
            c.booked_delta_acct_ccy + c.pending_delta_acct_ccy
        )::numeric(20, 4) as delta_acct_ccy
    from combined as c
    inner join {{ ref('mart_net_worth_daily') }} as nw
        on
            c.account_id = nw.account_id
            and c.as_of = nw.as_of
    group by
        c.account_id,
        c.as_of
    having
        round(sum(c.booked_delta_acct_ccy + c.pending_delta_acct_ccy), 4) <> 0
        or round(sum(c.booked_delta_acct_ccy), 4) <> 0
        or round(sum(c.booked_cash_delta_acct_ccy), 4) <> 0
        or round(sum(c.pending_delta_acct_ccy), 4) <> 0
)

select * from final
