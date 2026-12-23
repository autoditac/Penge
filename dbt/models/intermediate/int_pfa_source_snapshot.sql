{{ config(materialized='table') }}

-- Capture linked PFA inputs once per dbt build. Both position and return
-- marts consume this table, so a concurrent import cannot move their
-- handover boundary independently.

with
pfa_links as (
    select
        l.manual_id,
        l.pfa_id,
        l.first_pfa_date,
        exists(
            select 1
            from {{ source('raw', 'holding_snapshot') }} as h
            where
                h.account_id = l.manual_id
                and h.as_of < l.first_pfa_date
                and h.market_value is not null
        ) as has_manual_history
    from {{ source('raw', 'pfa_account_links') }} as l
),

linked_sources as (
    select
        manual_id,
        pfa_id,
        first_pfa_date,
        has_manual_history,
        manual_id as source_account_id
    from pfa_links

    union all

    select
        manual_id,
        pfa_id,
        first_pfa_date,
        has_manual_history,
        pfa_id as source_account_id
    from pfa_links
)

select
    s.manual_id,
    s.pfa_id,
    s.first_pfa_date,
    s.has_manual_history,
    s.source_account_id,
    h.instrument_id,
    h.as_of,
    h.market_value
from linked_sources as s
left join {{ source('raw', 'holding_snapshot') }} as h
    on s.source_account_id = h.account_id
