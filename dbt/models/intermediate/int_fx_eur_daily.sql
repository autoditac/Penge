{{ config(materialized='table') }}

-- Daily ECB rate per currency, as units of `currency` per 1 EUR, with
-- weekend/holiday forward-fill (ADR-0008).
--
-- One FX path for every valuation mart: `mart_position_value_daily`
-- (statement values) and `mart_net_worth_chart_daily` (chart values,
-- ADR-0070) both convert through this model. The calendar spans every
-- holding snapshot date, so it covers each mart's date spine.

with
date_bounds as (
    select
        min(hs.as_of) as min_d,
        max(hs.as_of) as max_d
    from {{ source('raw', 'holding_snapshot') }} as hs
),

date_spine as (
    select generate_series(db.min_d, db.max_d, interval '1 day')::date as as_of
    from date_bounds as db
),

currencies as (
    select distinct a.currency as code
    from {{ source('raw', 'account') }} as a
    union
    select distinct ph.currency as code
    from {{ source('raw', 'price_history') }} as ph
    union
    select 'EUR' as code
    union
    select 'DKK' as code
),

final as (
    select
        ds.as_of,
        ccy.code as currency,
        case
            when ccy.code = 'EUR' then 1::numeric(20, 8)
            else (
                select fx.rate
                from {{ source('raw', 'fx_rate') }} as fx
                where
                    fx.base_ccy = 'EUR'
                    and fx.quote_ccy = ccy.code
                    and fx.as_of <= ds.as_of
                order by fx.as_of desc
                limit 1
            )
        end as eur_to_ccy
    from date_spine as ds
    cross join currencies as ccy
)

select * from final
