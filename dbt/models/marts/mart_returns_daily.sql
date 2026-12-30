{{ config(materialized='table') }}

-- Daily time-weighted return factors per scope, measured in EUR and in
-- DKK. One row per (scope, scope_key, as_of):
--
--   scope = 'account'     scope_key = account id
--   scope = 'asset_class' scope_key = instrument.kind (cash, fund, ...)
--   scope = 'household'   scope_key = 'household'
--
-- Mechanics (see ADR-0039, ADR-0071, ADR-0072, ADR-0077):
--   1. Aggregate `mart_position_value_daily` per scope and day to get
--      end-of-day values; add verified in-transit transfer adjustments
--      from `int_transfer_in_transit_daily` (`pending_delta` at account
--      scope; `booked_delta + pending_delta` at household and cash
--      asset-class scopes).
--   2. On a non-bank account's first active day (outside PFA handovers),
--      any initial market value not already explained by same-day funding
--      flows is added to `begin_mv` as onboarding capital so pre-existing
--      balances never count as market growth or external contributions
--      (ADR-0077).
--   3. Convert external flows (`raw.transaction`) at the flow-date ECB
--      rate, forward-filled, account currency -> EUR -> DKK. Verified
--      `household_classification` transfer rows (`treatment = 'transfer'`,
--      `review_state = 'classified'`) are reclassified as
--      `internal_transfer` so own-account transfers never distort
--      household external flows. Non-bank flows between sparse holding
--      snapshots are aligned to the earliest subsequent observed snapshot
--      date so forward-filled valuations do not fabricate return spikes.
--   4. Daily factor with start-of-day flows:
--      factor = end_mv / (begin_mv + net_flow), NULL when the
--      denominator is <= 0 OR when end_mv is <= 0 (see issue #282),
--      or when PFA product-total balances lack product-level flows,
--      or on a linked PFA source handover date.
--
-- See issue #205, ADR-0039, and ADR-0077.

with
pfa_source_windows as (
    select distinct
        s.manual_id as source_id,
        s.pfa_id as reporting_account_id,
        s.first_pfa_date as until_date,
        null::date as from_date
    from {{ ref('int_pfa_source_snapshot') }} as s

    union all

    select distinct
        s.pfa_id as source_id,
        s.pfa_id as reporting_account_id,
        null::date as until_date,
        s.first_pfa_date as from_date
    from {{ ref('int_pfa_source_snapshot') }} as s
),

pfa_handover as (
    select distinct
        s.manual_id,
        s.pfa_id,
        s.first_pfa_date
    from {{ ref('int_pfa_source_snapshot') }} as s
    where s.has_manual_history
),

pfa_handover_scopes as (
    select
        'account' as scope,
        h.pfa_id::text as scope_key,
        h.first_pfa_date as as_of
    from pfa_handover as h

    union

    select
        'asset_class' as scope,
        i.kind as scope_key,
        h.first_pfa_date as as_of
    from pfa_handover as h
    inner join {{ ref('int_pfa_source_snapshot') }} as s
        on h.manual_id = s.manual_id
    inner join {{ source('raw', 'instrument') }} as i on s.instrument_id = i.id
    where
        s.source_account_id = h.manual_id
        and s.as_of < h.first_pfa_date

    union

    select
        'asset_class' as scope,
        i.kind as scope_key,
        h.first_pfa_date as as_of
    from pfa_handover as h
    inner join {{ ref('int_pfa_source_snapshot') }} as s
        on h.pfa_id = s.pfa_id
    inner join {{ source('raw', 'instrument') }} as i on s.instrument_id = i.id
    where
        s.source_account_id = h.pfa_id
        and s.as_of = h.first_pfa_date

    union

    select
        'household' as scope,
        'household' as scope_key,
        h.first_pfa_date as as_of
    from pfa_handover as h
),

unknown_flow_positions as (
    select
        p.account_id,
        p.instrument_kind,
        p.as_of
    from {{ ref('mart_position_value_daily') }} as p
    inner join {{ source('raw', 'instrument') }} as i on p.instrument_id = i.id
    inner join {{ source('raw', 'account') }} as a on p.account_id = a.id
    where
        a.provider = 'pfa'
        and i.ticker like 'PFA:PRODUCT:%'
        and p.mv_acct_ccy > 0
),

unavailable_scopes as (
    select
        'account' as scope,
        account_id::text as scope_key,
        as_of
    from unknown_flow_positions

    union

    select
        'asset_class' as scope,
        instrument_kind as scope_key,
        as_of
    from unknown_flow_positions

    union

    select
        'household' as scope,
        'household' as scope_key,
        as_of
    from unknown_flow_positions

    union

    select
        scope,
        scope_key,
        as_of
    from pfa_handover_scopes
),

-- The account's attribution class for instrument-less cash legs:
-- 'cash' when a cash position was ever snapshotted, otherwise the
-- earliest-snapshotted instrument kind (alphabetical tie-break).
attribution as (
    select distinct on (hs.source_account_id)
        hs.source_account_id,
        i.kind as attribution_kind
    from (
        select
            hs.account_id as source_account_id,
            hs.instrument_id,
            hs.as_of
        from {{ source('raw', 'holding_snapshot') }} as hs
        where
            not exists (
                select 1
                from pfa_source_windows as w
                where hs.account_id = w.source_id
            )

        union all

        select
            s.source_account_id,
            s.instrument_id,
            s.as_of
        from {{ ref('int_pfa_source_snapshot') }} as s
        where
            s.instrument_id is not null
            and (
                (
                    s.source_account_id = s.manual_id
                    and s.as_of < s.first_pfa_date
                )
                or (
                    s.source_account_id = s.pfa_id
                    and s.as_of >= s.first_pfa_date
                )
            )
    ) as hs
    inner join {{ source('raw', 'instrument') }} as i
        on hs.instrument_id = i.id
    order by
        hs.source_account_id asc,
        (i.kind = 'cash') desc,
        hs.as_of asc,
        i.kind asc
),

in_transit_fx as (
    select
        tr.account_id,
        tr.as_of,
        coalesce(att.attribution_kind, 'cash') as attribution_kind,
        (
            tr.pending_delta_acct_ccy / nullif(fx_acct.eur_to_ccy, 0)
        )::numeric(20, 4) as pending_eur,
        (
            tr.pending_delta_acct_ccy
            / nullif(fx_acct.eur_to_ccy, 0)
            * fx_dkk.eur_to_ccy
        )::numeric(20, 4) as pending_dkk,
        (
            tr.delta_acct_ccy / nullif(fx_acct.eur_to_ccy, 0)
        )::numeric(20, 4) as total_eur,
        (
            tr.delta_acct_ccy
            / nullif(fx_acct.eur_to_ccy, 0)
            * fx_dkk.eur_to_ccy
        )::numeric(20, 4) as total_dkk
    from {{ ref('int_transfer_in_transit_daily') }} as tr
    inner join {{ source('raw', 'account') }} as a on tr.account_id = a.id
    left join attribution as att on tr.account_id = att.source_account_id
    left join {{ ref('int_fx_eur_daily') }} as fx_acct
        on
            tr.as_of = fx_acct.as_of
            and a.currency = fx_acct.currency
    left join {{ ref('int_fx_eur_daily') }} as fx_dkk
        on
            tr.as_of = fx_dkk.as_of
            and fx_dkk.currency = 'DKK'
),

household_in_transit as (
    select
        as_of,
        sum(total_eur) as total_eur,
        sum(total_dkk) as total_dkk
    from in_transit_fx
    group by as_of
),

cash_in_transit as (
    select
        as_of,
        sum(total_eur) as total_eur,
        sum(total_dkk) as total_dkk
    from in_transit_fx
    where attribution_kind = 'cash'
    group by as_of
),

scope_values as (
    select
        'account' as scope,
        p.account_id::text as scope_key,
        p.as_of,
        sum(p.mv_eur) + coalesce(max(tr.pending_eur), 0) as end_mv_eur,
        sum(p.mv_dkk) + coalesce(max(tr.pending_dkk), 0) as end_mv_dkk
    from {{ ref('mart_position_value_daily') }} as p
    left join in_transit_fx as tr
        on
            p.account_id = tr.account_id
            and p.as_of = tr.as_of
    group by p.account_id, p.as_of

    union all

    select
        'asset_class' as scope,
        p.instrument_kind as scope_key,
        p.as_of,
        sum(p.mv_eur)
        + case
            when p.instrument_kind = 'cash'
                then coalesce(max(ctr.total_eur), 0)
            else 0
        end as end_mv_eur,
        sum(p.mv_dkk)
        + case
            when p.instrument_kind = 'cash'
                then coalesce(max(ctr.total_dkk), 0)
            else 0
        end as end_mv_dkk
    from {{ ref('mart_position_value_daily') }} as p
    left join cash_in_transit as ctr
        on p.as_of = ctr.as_of
    group by p.instrument_kind, p.as_of

    union all

    select
        'household' as scope,
        'household' as scope_key,
        p.as_of,
        sum(p.mv_eur) + coalesce(max(htr.total_eur), 0) as end_mv_eur,
        sum(p.mv_dkk) + coalesce(max(htr.total_dkk), 0) as end_mv_dkk
    from {{ ref('mart_position_value_daily') }} as p
    left join household_in_transit as htr
        on p.as_of = htr.as_of
    group by p.as_of
),

verified_transfer_tx as (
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

linked_cash_transfer_edges as (
    select
        l.transaction_id as src_id,
        l.related_transaction_id as dst_id
    from {{ source('raw', 'household_transaction_link') }} as l
    inner join verified_transfer_tx as src
        on l.transaction_id = src.transaction_id
    inner join {{ source('raw', 'transaction') }} as dst_t
        on l.related_transaction_id = dst_t.id
    inner join {{ source('raw', 'account') }} as dst_a
        on dst_t.account_id = dst_a.id
    left join verified_transfer_tx as dst_v
        on l.related_transaction_id = dst_v.transaction_id
    left join attribution as src_att
        on src.account_id = src_att.source_account_id
    left join attribution as dst_att
        on dst_t.account_id = dst_att.source_account_id
    where
        l.kind = 'transfer'
        and l.transaction_id <> l.related_transaction_id
        and dst_t.amount is not null
        and dst_t.amount <> 0
        and coalesce(src_att.attribution_kind, 'cash') = 'cash'
        and coalesce(dst_att.attribution_kind, 'cash') = 'cash'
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

linked_cash_transfer_tx as (
    select src_id as transaction_id
    from linked_cash_transfer_edges

    union

    select dst_id as transaction_id
    from linked_cash_transfer_edges
),

observed_snapshots as (
    select distinct
        hs.account_id as reporting_account_id,
        i.kind as instrument_kind,
        hs.as_of
    from {{ source('raw', 'holding_snapshot') }} as hs
    inner join {{ source('raw', 'instrument') }} as i
        on hs.instrument_id = i.id
    where
        hs.market_value is not null
        and not exists (
            select 1
            from pfa_source_windows as w
            where hs.account_id = w.source_id
        )

    union

    select distinct
        s.pfa_id as reporting_account_id,
        i.kind as instrument_kind,
        s.as_of
    from {{ ref('int_pfa_source_snapshot') }} as s
    inner join {{ source('raw', 'instrument') }} as i
        on s.instrument_id = i.id
    where
        s.market_value is not null
        and (
            (
                s.source_account_id = s.manual_id
                and s.as_of < s.first_pfa_date
            )
            or (
                s.source_account_id = s.pfa_id
                and s.as_of >= s.first_pfa_date
            )
        )
),

accounts_with_non_cash_snapshots as (
    select distinct reporting_account_id
    from observed_snapshots
    where instrument_kind != 'cash'
),

flows_raw as (
    select
        t.id as transaction_id,
        t.account_id as source_account_id,
        case
            when
                vt.transaction_id is not null
                and t.kind in ('deposit', 'withdrawal')
                then 'internal_transfer'
            else t.kind
        end as kind,
        t.amount,
        i.kind as instrument_kind,
        -- Enable Banking balances move on booking date (`ts` UTC); keep
        -- `value_date` precedence for non-Enable-Banking providers (ADR-0071).
        case
            when a.provider in ('gls', 'ebank', 'lunar', 'wise')
                then (t.ts at time zone 'UTC')::date
            else coalesce(t.value_date, (t.ts at time zone 'UTC')::date)
        end as as_of,
        false as is_opening_balance,
        (lct.transaction_id is not null) as is_linked_cash_transfer
    from {{ source('raw', 'transaction') }} as t
    inner join {{ source('raw', 'account') }} as a on t.account_id = a.id
    left join {{ source('raw', 'instrument') }} as i
        on t.instrument_id = i.id
    left join verified_transfer_tx as vt
        on t.id = vt.transaction_id
    left join linked_cash_transfer_tx as lct
        on t.id = lct.transaction_id
    where t.amount is not null

    union all

    -- Pre-history opening capital introduced by `int_bank_cash_snapshot` on
    -- `min(booking_date) - 1 day` is treated as an initialization flow so
    -- staggered account histories never count pre-existing cash as return
    -- (ADR-0071).
    select
        null::uuid as transaction_id,
        bcs.account_id as source_account_id,
        case
            when bcs.market_value >= 0 then 'deposit'
            else 'withdrawal'
        end as kind,
        bcs.market_value as amount,
        i.kind as instrument_kind,
        bcs.as_of,
        true as is_opening_balance,
        false as is_linked_cash_transfer
    from {{ ref('int_bank_cash_snapshot') }} as bcs
    inner join {{ source('raw', 'instrument') }} as i
        on bcs.instrument_id = i.id
    where bcs.is_opening_balance
),

flows_in_source_window as (
    select
        f.transaction_id,
        f.source_account_id,
        f.kind,
        f.amount,
        f.instrument_kind,
        f.as_of,
        f.is_opening_balance,
        f.is_linked_cash_transfer,
        coalesce(w.reporting_account_id, f.source_account_id)
            as reporting_account_id
    from flows_raw as f
    left join pfa_source_windows as w on f.source_account_id = w.source_id
    where
        w.source_id is null
        or (
            (w.until_date is null or f.as_of < w.until_date)
            and (w.from_date is null or f.as_of >= w.from_date)
        )
),

flows_fx as (
    select
        f.transaction_id,
        f.reporting_account_id,
        f.source_account_id,
        a.provider,
        f.kind,
        f.instrument_kind,
        f.as_of,
        f.is_opening_balance,
        f.is_linked_cash_transfer,
        (
            f.amount / nullif(
                case
                    when a.currency = 'EUR' then 1::numeric(20, 8)
                    else (
                        select fx.rate
                        from {{ source('raw', 'fx_rate') }} as fx
                        where
                            fx.base_ccy = 'EUR'
                            and fx.quote_ccy = a.currency
                            and fx.as_of <= f.as_of
                        order by fx.as_of desc
                        limit 1
                    )
                end, 0
            )
        )::numeric(20, 4) as amount_eur
    from flows_in_source_window as f
    inner join {{ source('raw', 'account') }} as a on f.source_account_id = a.id
),

eur_dkk as (
    select
        f.transaction_id,
        f.reporting_account_id,
        f.source_account_id,
        f.provider,
        f.kind,
        f.instrument_kind,
        f.as_of,
        f.is_opening_balance,
        f.is_linked_cash_transfer,
        f.amount_eur,
        (
            f.amount_eur * (
                select fx.rate
                from {{ source('raw', 'fx_rate') }} as fx
                where
                    fx.base_ccy = 'EUR'
                    and fx.quote_ccy = 'DKK'
                    and fx.as_of <= f.as_of
                order by fx.as_of desc
                limit 1
            )
        )::numeric(20, 4) as amount_dkk
    from flows_fx as f
),

-- Align non-bank flows dated between sparse holding snapshots to the
-- earliest observed snapshot date on or after `f.as_of` (ADR-0077).
flows_aligned as (
    select
        f.reporting_account_id,
        f.source_account_id,
        f.kind,
        f.instrument_kind,
        att.attribution_kind,
        f.is_linked_cash_transfer,
        f.amount_eur,
        f.amount_dkk,
        case
            when
                f.provider in ('gls', 'ebank', 'lunar', 'wise')
                or f.is_opening_balance
                then f.as_of
            when nc.reporting_account_id is not null
                then coalesce(
                    (
                        select min(obs.as_of)
                        from observed_snapshots as obs
                        where
                            obs.reporting_account_id = f.reporting_account_id
                            and obs.instrument_kind != 'cash'
                            and obs.as_of >= f.as_of
                    ),
                    (
                        select min(obs.as_of)
                        from observed_snapshots as obs
                        where
                            obs.reporting_account_id = f.reporting_account_id
                            and obs.as_of >= f.as_of
                    ),
                    f.as_of
                )
            else coalesce(
                (
                    select min(obs.as_of)
                    from observed_snapshots as obs
                    where
                        obs.reporting_account_id = f.reporting_account_id
                        and obs.as_of >= f.as_of
                ),
                f.as_of
            )
        end as account_as_of,
        case
            when
                f.provider in ('gls', 'ebank', 'lunar', 'wise')
                or f.is_opening_balance
                or f.instrument_kind is null
                then f.as_of
            else coalesce(
                (
                    select min(obs.as_of)
                    from observed_snapshots as obs
                    where
                        obs.reporting_account_id = f.reporting_account_id
                        and obs.instrument_kind = f.instrument_kind
                        and obs.as_of >= f.as_of
                ),
                f.as_of
            )
        end as inst_as_of,
        case
            when
                f.provider in ('gls', 'ebank', 'lunar', 'wise')
                or f.is_opening_balance
                or att.attribution_kind is null
                then f.as_of
            else coalesce(
                (
                    select min(obs.as_of)
                    from observed_snapshots as obs
                    where
                        obs.reporting_account_id = f.reporting_account_id
                        and obs.instrument_kind = att.attribution_kind
                        and obs.as_of >= f.as_of
                ),
                f.as_of
            )
        end as att_as_of
    from eur_dkk as f
    left join attribution as att
        on f.source_account_id = att.source_account_id
    left join accounts_with_non_cash_snapshots as nc
        on f.reporting_account_id = nc.reporting_account_id
),

scope_flows as (
    -- account scope: external money crossing the account boundary
    select
        'account' as scope,
        f.reporting_account_id::text as scope_key,
        f.account_as_of as as_of,
        sum(f.amount_eur) as net_flow_eur,
        sum(f.amount_dkk) as net_flow_dkk
    from flows_aligned as f
    where f.kind in ('deposit', 'withdrawal', 'internal_transfer')
    group by f.reporting_account_id, f.account_as_of

    union all

    -- household scope: internal transfers (including verified
    -- household_classification transfers) net out and are excluded
    select
        'household' as scope,
        'household' as scope_key,
        f.account_as_of as as_of,
        sum(f.amount_eur) as net_flow_eur,
        sum(f.amount_dkk) as net_flow_dkk
    from flows_aligned as f
    where f.kind in ('deposit', 'withdrawal')
    group by f.account_as_of

    union all

    -- asset-class scope, leg 1: value entering/leaving the linked
    -- instrument's class (a buy has a negative cash amount, hence a
    -- positive flow into the class; dividends leave the class as cash)
    select
        'asset_class' as scope,
        f.instrument_kind as scope_key,
        f.inst_as_of as as_of,
        sum(-f.amount_eur) as net_flow_eur,
        sum(-f.amount_dkk) as net_flow_dkk
    from flows_aligned as f
    where
        f.instrument_kind is not null
        and f.instrument_kind != 'cash'
    group by f.instrument_kind, f.inst_as_of

    union all

    -- asset-class scope, leg 2: the cash leg of every transaction,
    -- attributed to the account's attribution class. Verified linked
    -- cash-to-cash transfer legs are excluded here because their
    -- multi-day transit is bridged in `scope_values`.
    select
        'asset_class' as scope,
        f.attribution_kind as scope_key,
        f.att_as_of as as_of,
        sum(f.amount_eur) as net_flow_eur,
        sum(f.amount_dkk) as net_flow_dkk
    from flows_aligned as f
    where
        f.attribution_kind is not null
        and f.kind != 'cash_interest'
        and not (
            f.attribution_kind = 'cash'
            and f.is_linked_cash_transfer
        )
        and not (
            f.attribution_kind != 'cash'
            and f.kind = 'dividend'
            and coalesce(f.instrument_kind, 'cash') = 'cash'
        )
    group by f.attribution_kind, f.att_as_of
),

scope_flows_agg as (
    select
        scope,
        scope_key,
        as_of,
        sum(net_flow_eur) as net_flow_eur,
        sum(net_flow_dkk) as net_flow_dkk
    from scope_flows
    group by scope, scope_key, as_of
),

-- Pre-existing capital onboarding guard (ADR-0077): when a non-bank
-- account enters `mart_position_value_daily` for the first time without
-- a same-day funding flow explaining its initial balance, treat the
-- unexplained balance as opening capital in `begin_mv` rather than
-- fake day-1 market return or external contribution.
bank_opening_accounts as (
    select distinct account_id
    from {{ ref('int_bank_cash_snapshot') }}
    where is_opening_balance
),

account_daily_totals as (
    select
        account_id,
        as_of,
        sum(mv_eur) as total_mv_eur,
        sum(mv_dkk) as total_mv_dkk
    from {{ ref('mart_position_value_daily') }}
    group by account_id, as_of
),

account_first_active as (
    select
        adt.account_id,
        min(adt.as_of) as first_as_of
    from account_daily_totals as adt
    where
        adt.total_mv_eur <> 0
        and not exists (
            select 1
            from bank_opening_accounts as boa
            where adt.account_id = boa.account_id
        )
    group by adt.account_id
),

account_kind_first_day_flows as (
    select
        reporting_account_id as account_id,
        instrument_kind,
        inst_as_of as as_of,
        sum(-amount_eur) as flow_eur,
        sum(-amount_dkk) as flow_dkk
    from flows_aligned
    where
        instrument_kind is not null
        and instrument_kind != 'cash'
    group by reporting_account_id, instrument_kind, inst_as_of

    union all

    select
        reporting_account_id as account_id,
        attribution_kind as instrument_kind,
        att_as_of as as_of,
        sum(amount_eur) as flow_eur,
        sum(amount_dkk) as flow_dkk
    from flows_aligned
    where
        attribution_kind is not null
        and kind in ('deposit', 'withdrawal', 'internal_transfer')
    group by reporting_account_id, attribution_kind, att_as_of
),

account_kind_first_day_flows_agg as (
    select
        account_id,
        instrument_kind,
        as_of,
        sum(flow_eur) as flow_eur,
        sum(flow_dkk) as flow_dkk
    from account_kind_first_day_flows
    group by account_id, instrument_kind, as_of
),

onboarding_by_account_kind as (
    select
        fa.account_id,
        p.instrument_kind,
        fa.first_as_of as as_of,
        greatest(
            0::numeric,
            sum(p.mv_eur)
            - greatest(0::numeric, coalesce(max(fl.flow_eur), 0::numeric))
        ) as onboarding_eur,
        greatest(
            0::numeric,
            sum(p.mv_dkk)
            - greatest(0::numeric, coalesce(max(fl.flow_dkk), 0::numeric))
        ) as onboarding_dkk
    from account_first_active as fa
    inner join {{ ref('mart_position_value_daily') }} as p
        on
            fa.account_id = p.account_id
            and fa.first_as_of = p.as_of
    left join account_kind_first_day_flows_agg as fl
        on
            fa.account_id = fl.account_id
            and p.instrument_kind = fl.instrument_kind
            and fa.first_as_of = fl.as_of
    where
        not exists (
            select 1
            from pfa_handover as h
            where
                h.pfa_id = fa.account_id
                and h.first_pfa_date = fa.first_as_of
        )
    group by fa.account_id, p.instrument_kind, fa.first_as_of
),

onboarding_by_scope as (
    select
        'account' as scope,
        account_id::text as scope_key,
        as_of,
        sum(onboarding_eur) as onboarding_eur,
        sum(onboarding_dkk) as onboarding_dkk
    from onboarding_by_account_kind
    group by account_id, as_of

    union all

    select
        'asset_class' as scope,
        instrument_kind as scope_key,
        as_of,
        sum(onboarding_eur) as onboarding_eur,
        sum(onboarding_dkk) as onboarding_dkk
    from onboarding_by_account_kind
    group by instrument_kind, as_of

    union all

    select
        'household' as scope,
        'household' as scope_key,
        as_of,
        sum(onboarding_eur) as onboarding_eur,
        sum(onboarding_dkk) as onboarding_dkk
    from onboarding_by_account_kind
    group by as_of
),

joined as (
    select
        v.scope,
        v.scope_key,
        v.as_of,
        v.end_mv_eur,
        v.end_mv_dkk,
        lag(v.end_mv_eur, 1, 0::numeric)
            over (partition by v.scope, v.scope_key order by v.as_of)
        + coalesce(ob.onboarding_eur, 0::numeric) as begin_mv_eur,
        coalesce(f.net_flow_eur, 0) as net_flow_eur,
        lag(v.end_mv_dkk, 1, 0::numeric)
            over (partition by v.scope, v.scope_key order by v.as_of)
        + coalesce(ob.onboarding_dkk, 0::numeric) as begin_mv_dkk,
        coalesce(f.net_flow_dkk, 0) as net_flow_dkk,
        u.scope is not null as returns_unavailable,
        coalesce(h.scope is not null, false) as is_pfa_handover
    from scope_values as v
    left join scope_flows_agg as f
        on
            v.scope = f.scope
            and v.scope_key = f.scope_key
            and v.as_of = f.as_of
    left join onboarding_by_scope as ob
        on
            v.scope = ob.scope
            and v.scope_key = ob.scope_key
            and v.as_of = ob.as_of
    left join unavailable_scopes as u
        on
            v.scope = u.scope
            and v.scope_key = u.scope_key
            and v.as_of = u.as_of
    left join pfa_handover_scopes as h
        on
            v.scope = h.scope
            and v.scope_key = h.scope_key
            and v.as_of = h.as_of
)

select
    scope,
    scope_key,
    as_of,
    begin_mv_eur::numeric(20, 4) as begin_mv_eur,
    end_mv_eur::numeric(20, 4) as end_mv_eur,
    net_flow_eur::numeric(20, 4) as net_flow_eur,
    begin_mv_dkk::numeric(20, 4) as begin_mv_dkk,
    end_mv_dkk::numeric(20, 4) as end_mv_dkk,
    net_flow_dkk::numeric(20, 4) as net_flow_dkk,
    is_pfa_handover,
    case
        when returns_unavailable then null
        when (begin_mv_eur + net_flow_eur) > 0 and end_mv_eur > 0
            then
                (end_mv_eur / (begin_mv_eur + net_flow_eur))
                ::numeric(20, 10)
    end as return_factor_eur,
    case
        when returns_unavailable then null
        when (begin_mv_dkk + net_flow_dkk) > 0 and end_mv_dkk > 0
            then
                (end_mv_dkk / (begin_mv_dkk + net_flow_dkk))
                ::numeric(20, 10)
    end as return_factor_dkk
from joined
