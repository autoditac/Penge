-- Asserts one row per (account_id, as_of), the grain of
-- `mart_net_worth_daily`; duplicates would double-count chart totals.

select
    account_id,
    as_of,
    count(*) as row_count
from {{ ref('mart_net_worth_chart_daily') }}
group by account_id, as_of
having count(*) > 1
