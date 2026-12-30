-- Custom test: unique grain on `int_transfer_in_transit_daily`.
--
-- Expects at most one adjustment row per `(account_id, as_of)`.

select
    account_id,
    as_of,
    count(*) as row_count
from {{ ref('int_transfer_in_transit_daily') }}
group by
    account_id,
    as_of
having count(*) > 1
