-- Custom test: reconstructed bank cash rows stay before observed history.
--
-- Every row in `int_bank_cash_snapshot` must predate the earliest observed
-- `raw.holding_snapshot` for the same `(account_id, instrument_id)` so
-- derived balances can never overlap or shadow bank-reported snapshots
-- (ADR-0071).

with
first_observed as (
    select
        hs.account_id,
        hs.instrument_id,
        min(hs.as_of) as first_observed_as_of
    from {{ source('raw', 'holding_snapshot') }} as hs
    where hs.market_value is not null
    group by
        hs.account_id,
        hs.instrument_id
),

final as (
    select
        bcs.account_id,
        bcs.instrument_id,
        bcs.as_of,
        fo.first_observed_as_of
    from {{ ref('int_bank_cash_snapshot') }} as bcs
    left join first_observed as fo
        on
            bcs.account_id = fo.account_id
            and bcs.instrument_id = fo.instrument_id
    where
        fo.first_observed_as_of is null
        or bcs.as_of >= fo.first_observed_as_of
)

select * from final
