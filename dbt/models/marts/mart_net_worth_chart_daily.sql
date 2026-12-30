{{ config(materialized='table') }}

-- Daily chart values per account next to the statement values
-- (ADR-0070). Grain and statement columns equal `mart_net_worth_daily`.
--
-- Statement values carry each holding snapshot forward until the next one,
-- which draws monthly reports as steps. Chart values follow the change
-- between two reports instead:
--   * Cash (`instrument.kind = 'cash'`) stays as reported, except linked
--     manual PFA history recorded via `record_cash_balance`, which bridges
--     into the imported pension, and verified own-account transfers in transit
--     (`int_transfer_in_transit_daily`, ADR-0072).
--   * An account's report dates are the days with at least one non-cash
--     holding snapshot. Every non-cash component is anchored at all of
--     them, so a position bought or sold between two reports fades in or
--     out instead of stepping on the next report.
--   * A security with daily prices is valued per instrument between two
--     report dates: the earlier value scaled by the price change, plus the
--     part the price does not explain spread evenly up to the next report.
--     A price older than ten days counts as missing (even spread instead).
--   * All other non-cash positions are summed per account and spread evenly
--     between report dates, which bridges a change of instruments such as a
--     manual PFA value followed by imported PFA funds.
--   * Before the first and after the last report the statement value holds.
-- On every report date the chart value equals the statement value.
-- Charts only: figures, returns, and tax keep the statement values.

with
pfa_manual_sources as (
    select distinct s.manual_id as account_id
    from {{ ref('int_pfa_source_snapshot') }} as s
),

positions as (
    select
        p.account_id,
        p.account_currency,
        p.instrument_id,
        p.as_of,
        p.mv_acct_ccy,
        hs.id is not null as is_observed
    from {{ ref('mart_position_value_daily') }} as p
    left join {{ source('raw', 'holding_snapshot') }} as hs
        on
            p.source_account_id = hs.account_id
            and p.instrument_id = hs.instrument_id
            and p.as_of = hs.as_of
    where
        p.instrument_kind <> 'cash'
        or exists (
            select 1
            from pfa_manual_sources as ms
            where ms.account_id = p.source_account_id
        )
),

priced_instruments as (
    select distinct ph.instrument_id
    from {{ source('raw', 'price_history') }} as ph
),

-- One component per priced instrument, and one per account for every other
-- non-cash position (`instrument_id` null).
raw_components as (
    select
        pos.account_id,
        pos.account_currency,
        pi.instrument_id,
        pos.as_of,
        sum(pos.mv_acct_ccy) as statement_value
    from positions as pos
    left join priced_instruments as pi on pos.instrument_id = pi.instrument_id
    group by
        pos.account_id,
        pos.account_currency,
        pi.instrument_id,
        pos.as_of
),

account_components as (
    select distinct
        rc.account_id,
        rc.account_currency,
        rc.instrument_id
    from raw_components as rc
),

account_dates as (
    select distinct
        pos.account_id,
        pos.as_of
    from positions as pos
),

-- Zero-fill components missing on part of an account's spine (for example
-- across a PFA manual-to-imported handover where one side has price history)
-- so every component shares the account's report anchors.
components as (
    select
        ac.account_id,
        ac.account_currency,
        ac.instrument_id,
        ad.as_of,
        coalesce(rc.statement_value, 0::numeric(20, 4)) as statement_value
    from account_components as ac
    inner join account_dates as ad on ac.account_id = ad.account_id
    left join raw_components as rc
        on
            ac.account_id = rc.account_id
            and ac.instrument_id is not distinct from rc.instrument_id
            and ad.as_of = rc.as_of
),

report_dates as (
    select distinct
        pos.account_id,
        pos.as_of
    from positions as pos
    where pos.is_observed
),

anchors as (
    select
        c.account_id,
        c.instrument_id,
        c.as_of as anchor_date,
        c.statement_value as anchor_value,
        lead(c.as_of) over report_order as next_date,
        lead(c.statement_value) over report_order as next_value
    from components as c
    inner join report_dates as rd
        on
            c.account_id = rd.account_id
            and c.as_of = rd.as_of
    window report_order as (
        partition by c.account_id, c.instrument_id
        order by c.as_of
    )
),

-- Days strictly between two reports get their surrounding anchors; every
-- other day keeps the statement value.
located as (
    select
        c.account_id,
        c.account_currency,
        c.instrument_id,
        c.as_of,
        c.statement_value,
        a.anchor_date,
        a.anchor_value,
        a.next_date,
        a.next_value
    from components as c
    left join anchors as a
        on
            c.account_id = a.account_id
            and c.instrument_id is not distinct from a.instrument_id
            and c.as_of > a.anchor_date
            and c.as_of < a.next_date
),

price_dates as (
    select distinct
        l.instrument_id,
        l.account_currency,
        d.price_date
    from located as l
    cross join
        lateral (
            values (l.as_of), (l.anchor_date), (l.next_date)
        ) as d (price_date)
    where
        l.instrument_id is not null
        and l.anchor_date is not null
),

prices as (
    select
        pd.instrument_id,
        pd.account_currency,
        pd.price_date,
        case
            when lp.currency = pd.account_currency then lp.close
            else lp.close / nullif(fx_price.eur_to_ccy, 0) * fx_acct.eur_to_ccy
        end as price_acct_ccy
    from price_dates as pd
    left join lateral (
        select
            ph.close,
            ph.currency
        from {{ source('raw', 'price_history') }} as ph
        where
            ph.instrument_id = pd.instrument_id
            and ph.as_of <= pd.price_date
            and ph.as_of >= pd.price_date - 10
        order by ph.as_of desc
        limit 1
    ) as lp on true
    left join {{ ref('int_fx_eur_daily') }} as fx_price
        on
            pd.price_date = fx_price.as_of
            and lp.currency = fx_price.currency
    left join {{ ref('int_fx_eur_daily') }} as fx_acct
        on
            pd.price_date = fx_acct.as_of
            and pd.account_currency = fx_acct.currency
),

valued as (
    select
        l.account_id,
        l.as_of,
        l.statement_value,
        case
            when l.anchor_date is null then l.statement_value
            when
                p_anchor.price_acct_ccy > 0
                and p_next.price_acct_ccy > 0
                and p_day.price_acct_ccy > 0
                then
                    l.anchor_value
                    * p_day.price_acct_ccy
                    / p_anchor.price_acct_ccy
                    + (l.as_of - l.anchor_date)::numeric
                    / (l.next_date - l.anchor_date)
                    * (
                        l.next_value
                        - l.anchor_value
                        * p_next.price_acct_ccy
                        / p_anchor.price_acct_ccy
                    )
            else
                l.anchor_value
                + (l.as_of - l.anchor_date)::numeric
                / (l.next_date - l.anchor_date)
                * (l.next_value - l.anchor_value)
        end as chart_value
    from located as l
    left join prices as p_anchor
        on
            l.instrument_id = p_anchor.instrument_id
            and l.account_currency = p_anchor.account_currency
            and l.anchor_date = p_anchor.price_date
    left join prices as p_next
        on
            l.instrument_id = p_next.instrument_id
            and l.account_currency = p_next.account_currency
            and l.next_date = p_next.price_date
    left join prices as p_day
        on
            l.instrument_id = p_day.instrument_id
            and l.account_currency = p_day.account_currency
            and l.as_of = p_day.price_date
),

deltas as (
    select
        v.account_id,
        v.as_of,
        sum(v.chart_value - v.statement_value) as delta_acct_ccy,
        round(sum(v.chart_value), 4)
        <> round(sum(v.statement_value), 4) as is_estimated
    from valued as v
    group by v.account_id, v.as_of
),

combined_deltas as (
    select
        n.account_id,
        n.as_of,
        coalesce(d.delta_acct_ccy, 0::numeric)
        + coalesce(tr.delta_acct_ccy, 0::numeric) as delta_acct_ccy,
        round(
            coalesce(d.delta_acct_ccy, 0::numeric)
            + coalesce(tr.delta_acct_ccy, 0::numeric),
            4
        ) <> 0 as is_estimated
    from {{ ref('mart_net_worth_daily') }} as n
    left join deltas as d
        on
            n.account_id = d.account_id
            and n.as_of = d.as_of
    left join {{ ref('int_transfer_in_transit_daily') }} as tr
        on
            n.account_id = tr.account_id
            and n.as_of = tr.as_of
),

final as (
    select
        n.entity_id,
        n.account_id,
        n.account_currency,
        n.as_of,
        n.balance_acct_ccy as statement_balance_acct_ccy,
        n.balance_eur as statement_balance_eur,
        n.balance_dkk as statement_balance_dkk,
        case
            when coalesce(cd.is_estimated, false)
                then (n.balance_acct_ccy + cd.delta_acct_ccy)::numeric(20, 4)
            else n.balance_acct_ccy
        end as balance_acct_ccy,
        case
            when coalesce(cd.is_estimated, false)
                then (
                    n.balance_eur
                    + cd.delta_acct_ccy / nullif(fx_acct.eur_to_ccy, 0)
                )::numeric(20, 4)
            else n.balance_eur
        end as balance_eur,
        case
            when coalesce(cd.is_estimated, false)
                then (
                    n.balance_dkk
                    + cd.delta_acct_ccy
                    / nullif(fx_acct.eur_to_ccy, 0)
                    * fx_dkk.eur_to_ccy
                )::numeric(20, 4)
            else n.balance_dkk
        end as balance_dkk,
        coalesce(cd.is_estimated, false) as is_estimated
    from {{ ref('mart_net_worth_daily') }} as n
    left join combined_deltas as cd
        on
            n.account_id = cd.account_id
            and n.as_of = cd.as_of
    left join {{ ref('int_fx_eur_daily') }} as fx_acct
        on
            n.as_of = fx_acct.as_of
            and n.account_currency = fx_acct.currency
    left join {{ ref('int_fx_eur_daily') }} as fx_dkk
        on
            n.as_of = fx_dkk.as_of
            and fx_dkk.currency = 'DKK'
)

select * from final
