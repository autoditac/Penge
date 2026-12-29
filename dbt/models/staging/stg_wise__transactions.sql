{{ config(materialized='view') }}

-- Staging view for Wise multi-currency transactions.
--
-- Sourced from the Enable Banking PSD2 connector
-- (`penge.ingest.wise`). The loader has already canonicalised kind
-- (CRDT→deposit, DBIT→withdrawal) and signed the amount, so this
-- view is a thin filter on `account.provider = 'wise'`. Each Wise
-- currency balance (e.g. EUR, DKK) is stored as its own canonical
-- cash account with native `account_currency`.

select
    t.id as transaction_id,
    t.account_id,
    t.instrument_id,
    t.ts,
    t.value_date,
    t.kind,
    t.quantity,
    t.price,
    t.amount,
    t.fee,
    t.tax,
    t.fx_rate,
    t.counterparty,
    t.description,
    t.external_id,
    a.provider,
    a.kind as account_kind,
    a.currency as account_currency
from {{ source('raw', 'transaction') }} as t
inner join {{ source('raw', 'account') }} as a on t.account_id = a.id
where a.provider = 'wise'
