-- Custom test: unique grain on `int_bank_cash_snapshot`.
--
-- Expects at most one reconstructed row per
-- `(account_id, instrument_id, as_of)`.

select
    account_id,
    instrument_id,
    as_of,
    count(*) as row_count
from {{ ref('int_bank_cash_snapshot') }}
group by
    account_id,
    instrument_id,
    as_of
having count(*) > 1
