-- Asserts the chart mart never drifts from the books (ADR-0070):
--   * its statement columns equal `mart_net_worth_daily` row for row;
--   * a day that is not estimated shows exactly the statement value;
--   * each account's latest day shows the statement value, because the
--     value after the last report is held, not extrapolated.

with
latest as (
    select
        c.account_id,
        max(c.as_of) as as_of
    from {{ ref('mart_net_worth_chart_daily') }} as c
    group by c.account_id
),

final as (
    select
        c.account_id,
        c.as_of,
        'statement columns differ from mart_net_worth_daily' as failure
    from {{ ref('mart_net_worth_chart_daily') }} as c
    full outer join {{ ref('mart_net_worth_daily') }} as n
        on
            c.account_id = n.account_id
            and c.as_of = n.as_of
    where
        c.account_id is null
        or n.account_id is null
        or c.statement_balance_acct_ccy <> n.balance_acct_ccy
        or c.statement_balance_eur is distinct from n.balance_eur
        or c.statement_balance_dkk is distinct from n.balance_dkk

    union all

    select
        c.account_id,
        c.as_of,
        'chart value differs on a day that is not estimated' as failure
    from {{ ref('mart_net_worth_chart_daily') }} as c
    where
        not c.is_estimated
        and (
            c.balance_acct_ccy <> c.statement_balance_acct_ccy
            or c.balance_eur is distinct from c.statement_balance_eur
            or c.balance_dkk is distinct from c.statement_balance_dkk
        )

    union all

    select
        c.account_id,
        c.as_of,
        'latest day is estimated' as failure
    from {{ ref('mart_net_worth_chart_daily') }} as c
    inner join latest as l
        on
            c.account_id = l.account_id
            and c.as_of = l.as_of
    where c.is_estimated
)

select * from final
