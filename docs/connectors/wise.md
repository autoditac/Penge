# Wise (Enable Banking PSD2)

Wise Europe SA (BIC `TRWIBEBB`) exposes multi-currency account data
through the European PSD2 AISP API. Penge consumes this via
[Enable Banking](https://enablebanking.com/), which acts as a
regulated AISP aggregator. The transport client is generic
(`penge.ingest.enablebanking`) and is shared with the GLS (#14),
Evangelische Bank (#15), and Lunar (#16) connectors; this page covers
the Wise-specific multi-currency glue.

## One-time setup

1. Reuse the shared Enable Banking **Application** already configured
   for GLS / Evangelische Bank / Lunar (you do **not** need a separate
   Enable Banking app for Wise).
2. If your Enable Banking production application runs in **Restricted
   mode** (*Account Information · Restricted*), first whitelist the Wise
   account in the Enable Banking Control Panel
   (`https://enablebanking.com/cp/applications` → **Linked accounts** →
   `Germany` · `Wise` · `personal` → **Link**). Without this step,
   Enable Banking silently strips unlinked accounts and returns an
   `AUTHORIZED` session with `accounts: []`.
3. In production, link directly from the Penge WebUI (**Connections →
   Connect bank → Wise**), or use the CLI with your hosted callback
   `https://penge.example.test/eb/callback`. For local sandbox testing,
   `http://localhost:8765/callback` is fine.
4. For CLI usage, export the shared Enable Banking environment:

   ```fish
   set -gx ENABLEBANKING_APPLICATION_ID <your-app-uuid>
   set -gx ENABLEBANKING_KEY_PATH ~/.config/penge/enablebanking-sandbox.pem
   ```

## Consent flow

PSD2 consent is PSU-driven. In the WebUI, pick **Wise** under
Connections and complete Wise authentication in the browser. Via CLI:

```fish
# 1. Get the consent URL
penge-wise link --redirect-url https://penge.example.test/eb/callback --days 180
# → prints { "consent_url": "...", "authorization_id": "..." }
# Open consent_url in a browser, log in to Wise, approve access to the
# desired currency balances.

# 2. Exchange the code for a session
penge-wise authorize --code <CODE>
# → prints { "session_id": "...", "accounts": [...] }
set -gx WISE_SESSION_ID <session_id>

# 3. Sync transactions + balances for every authorised currency into Postgres
penge-wise sync --entity-name "Your Name" --days 365
```

Wise grants up to ~180 days of consent (`maximum_consent_validity =
15552000` seconds). When it expires, renew the connection in the WebUI
or repeat steps 1–2.

## Multi-currency balance identity

A single Wise profile holds multiple currency balances (for example EUR
and DKK) that may share an upstream IBAN or `identification_hash`. To
prevent currency balances from overwriting each other while preserving
re-consent stability ([ADR-0064](../decisions/0064-enable-banking-account-identity.md)):

- Each authorised Wise currency balance is stored as its own canonical
  `account` row with native `currency` (`EUR`, `DKK`, …) and synthetic
  `CASH:<ccy>` instrument.
- `account.external_id` is currency-scoped:
  `DE:<identification_hash>:<CURRENCY>` (falling back to the session
  account UID when no primary hash is present).
- Account display names are disambiguated with `(<CURRENCY>)` when the
  upstream label does not already include the currency code (for example
  `Wise (EUR)` and `Wise (DKK)`).
- Because Wise is registered in `BANK_PROVIDERS`, same-currency legs
  (e.g. Evangelische Bank EUR ↔ Wise EUR, Wise DKK ↔ Lunar DKK) and
  cross-currency EUR ↔ DKK hops participate in automatic
  `transfer_pair` own-account transfer detection.

## Field mapping

The loader produces canonical `transaction` rows from Enable Banking
PSD2 transactions using the shared `penge.ingest.enablebanking.mapping`
module:

| Penge column                | Source (Enable Banking / Berlin Group)                                                  |
|-----------------------------|-----------------------------------------------------------------------------------------|
| `external_id`               | `entry_reference` (immutable per-account); falls back to `transaction_id`               |
| `ts`                        | `booking_date` promoted to UTC midnight; falls back to `value_date`, `transaction_date` |
| `value_date`                | `value_date` (verbatim)                                                                 |
| `kind`                      | `credit_debit_indicator`: `CRDT`→`deposit`, `DBIT`→`withdrawal`                         |
| `amount`                    | `transaction_amount.amount` with sign from `credit_debit_indicator` (DBIT negated)      |
| `quantity`                  | Always `1` (cash transactions)                                                          |
| `price`                     | Mirrors `amount`                                                                        |
| `fee`, `tax`                | Always `0` — PSD2 does not surface fees as separate line items                          |
| `counterparty`              | `debtor.name` for credits, `creditor.name` for debits                                   |
| `description`               | `remittance_information` joined with single spaces; falls back to `note`                |
| `merchant_category_code`    | `merchant_category_code` when exactly four digits; otherwise null                       |
| `bank_transaction_code`     | `bank_transaction_code.code` (1–100 chars); otherwise null                              |
| `bank_transaction_sub_code` | `bank_transaction_code.sub_code` (1–100 chars); otherwise null                          |
| `account_id`                | Currency-scoped stable key `DE:<identification_hash>:<CURRENCY>`                        |

`holding_snapshot` rows are produced from `GET /accounts/{uid}/balances`,
preferring balance types in this order: `CLBD` (closing booked) → `ITBD`
(interim booked) → `CLAV` (closing available) → `ITAV` (interim
available, as returned by Wise) → `XPCD` (expected).
Dateless balances are stamped with the UTC sync date per
[ADR-0043](../decisions/0043-enable-banking-dateless-balance-fallback.md).

## Idempotency

Every load is safe to re-run. Transactions are upserted on
`(account_id, external_id)` (`ux_transaction__account_id_external_id`);
balance snapshots on `(account_id, instrument_id, as_of)`
(`ux_holding_snapshot__account_instrument_as_of`). Re-running with the
same upstream data converges to the same DB state.

## Sandbox limitations

Sandbox applications can only connect to **Mock ASPSPs**, not the live
Wise ASPSP. Production Enable Banking credentials are required for a
real Wise consent.
