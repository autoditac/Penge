# Household categorization foundation

The `/household` API operates on committed bank transactions, not import staging annotations.
Enable it with `PENGE_HOUSEHOLD_ENABLED=true` only behind the existing trusted local/authenticated deployment boundary.
Disabled access returns `503`; invalid input returns `422`, missing records `404`, and stale revisions or uniqueness conflicts `409`.
Writes serialize with source sync and refresh, append audit events and leave durable refresh intent.
No endpoint modifies raw bank facts.
See [ADR-0050](../decisions/0050-audited-household-categorization.md).

## Contract

Money is signed `Decimal`, serialized as JSON strings, never binary floats.
Bank EUR/DKK allocations must use cents and exactly equal the original bank amount.
UUID category identity survives rename, reparent and archive.
Archived nodes remain available for historical display and retained assignments but cannot receive a new assignment.
Financial category kind is immutable after creation.
Fetch all paginated category pages before building a complete nested tree.
Every list uses `limit` (maximum 500) and `offset`.

| Method and path                                                 | Request / response                                                                             |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `GET /household/categories`                                     | Flat `CategoryOut[]` with parent IDs, kind, order, archive and revision                        |
| `POST /household/categories`                                    | `CategoryWrite` with `expected_revision: 0`                                                    |
| `PATCH /household/categories/{id}`                              | Full `CategoryWrite` with current expected revision                                            |
| `GET /household/merchants`                                      | `MerchantOut[]` with identity type, confirmation and public provenance                         |
| `POST /household/merchants` / `PATCH /household/merchants/{id}` | Full `MerchantWrite`, revision checked                                                         |
| `GET /household/aliases`                                        | `AliasOut[]`, optional `merchant_id`                                                           |
| `POST /household/aliases` / `PATCH /household/aliases/{id}`     | `AliasWrite`, exact provider/normalized-label identity                                         |
| `GET /household/rules`                                          | All immutable `RuleOut` versions, optional `merchant_id`                                       |
| `PATCH /household/rules/{id}`                                   | `expected_version`, `disabled`; enabling re-evaluates evidence, never forces a conflict active |
| `GET /household/transactions`                                   | Native bank facts and effective classification, browse/review filters                          |
| `GET /household/transactions/{id}`                              | Source detail and effective allocation/explanation                                             |
| `GET /household/transactions/{id}/suggestion`                   | Exact counterparty rule, optional merchant identity and source-kind hint; no mutation          |
| `PATCH /household/transactions/{id}/classification`             | `ClassificationWrite`, atomic splits and reconciliation references                             |
| `PATCH /household/classifications`                              | Nonempty list of `{transaction_id, classification: ClassificationWrite}`; returns saved count  |
| `POST /household/transactions/{id}/undo`                        | `expected_revision`, `audit_id`; restore prior snapshot as a new protected manual revision     |
| `GET /household/audit?subject_id={id}`                          | Append-only correction history                                                                 |
| `POST /household/rules/{id}/preview`                            | Persist eligible changes from a bounded chronological source page                              |
| `GET /household/previews/{id}`                                  | Persisted exact candidate source/alias/edit snapshots                                          |
| `POST /household/previews/{id}/apply`                           | `{"approve": true}`, all-or-nothing revision-checked historical application                    |
| `GET /household/payment-details`                                | Detail-only provider records, optional `unmatched=true`                                        |

Browse filters include account, provider, merchant, category, treatment, review state, source currency, date interval and text search.
The native amount/currency/date are always returned alongside classification revision and `provenance: manual | rule | default`.
`default_source` (`transfer_pair | bank_code | mcc | reference | keyword`) explains automatic defaults and is null for manual and rule decisions.
The MCP transaction search and detail tools return the same field on each classification.
`source_changed` compares the classification's amount/currency/date/counterparty/kind snapshot with current source facts.
`detail_changed` compares approved detail revisions with current provider source revisions.
Review is required before stale allocations can contribute category totals.
The future household mart must retain the authoritative bank amount as unclassified rather than silently using stale splits.
Existing raw cashflow, investment, tax and net-worth behavior is untouched.

## Corrections and learning

`ClassificationWrite` contains `expected_revision` (zero if absent), treatment, optional merchant, `identity_confirmed`, allocations, reconciliation links, detail links and an explanation.
Treatments are `expense`, `income`, `refund`, `transfer`, `excluded` and `unclassified`.
Unclassified bank movements remain review items with no category allocation, while their signed polarity still keeps headline cashflow truthful: positive credits contribute to income and negative debits contribute to gross expenses. This signed-polarity fallback is shared by the API, the household reporting mart (`reporting_treatment`), and the MCP `query_household_report` tool; it never changes the stored unclassified treatment or creates learning evidence.
Expense/refund categories are expense nodes; income categories are income nodes.
Each category occurs once per allocation set; positive and negative splits cannot cancel into a misleading total.
Transfers/exclusions/unclassified have no financial category allocations.
Transfer references identify another own account's opposite-sign movement; refund references identify an original debit.
References do not infer FX rates or overwrite the referenced source facts.
Both transfer legs must be excluded in downstream reporting; linked counterpart treatment must be reviewed where manual decisions conflict.

A single manual expense or income correction is not enough to learn a rule.
When the two most recent eligible corrections agree, the rule activates for that bank provider and **exact** counterparty label (Unicode case folding, trimmed and collapsed whitespace).
Recency is the order of corrections, not booking dates. Re-saving a note or enrichment on the same category is not another correction.
Splits, refunds, transfers, exclusions, blank or processor-only labels and all automatic decisions are not evidence.
No merchant or confirmed alias is required; creating a rule neither creates a merchant nor confirms an identity.
Aliases can still group multiple labels for browsing but do not pool learning evidence across labels or providers.

Activation immediately applies the rule to eligible movements of the same key, including older defaults and previously unclassified movements, in the same audited transaction as the correction.
Bulk corrections save every selected movement as manual before learning from the batch and applying rules to unselected history.
Each transaction ID must appear only once. If any expected revision is stale, the API returns `409` and rolls back the entire selection.
A contrary correction deactivates the rule. Affected automatic rows return to the local default cascade or, if nothing matches, to unclassified.
Two later agreeing corrections can activate a different category. Manual classifications (including splits and exclusions) are never rewritten.
For example, correcting two GLS debits from the same counterparty to Groceries also classifies its earlier eligible GLS debits; an identical Lunar label is unaffected.
Rules match only compatible amounts and directions: an expense rule cannot classify a credit as a refund.

`GET /household/rules` retains immutable versions and their audit evidence. Counterparty versions expose `provider` and `normalized` instead of `merchant_id`.
Explicitly disabling one also reapplies the fallback; it stays disabled until explicitly re-evaluated.
Source drift preserves manual allocations and flags them for review; stale evidence and undone corrections no longer support an active rule.
Pre-existing merchant rules retain their history and revision-checked preview/approval path; they are not used to learn or automatically classify new movements.
On migration downgrade, scoped rule history is retained under archived, unconfirmed legacy owners without activating any merchant rule.

## Default categories

[ADR-0060](../decisions/0060-default-first-household-categorization.md) gives every eligible bank movement a default before any human review.
Eligible movements are GLS, Evangelische Bank and Lunar movements in EUR or DKK with a non-zero amount in exact cents.
`penge.household.defaults` evaluates a versioned local cascade (currently mapping v4) and uses the first source that yields an unambiguous decision:

1. `transfer_pair` (via `penge.household.transfers`): pairs opposite-sign movements across distinct tracked accounts with `treatment: transfer` and an automatic `transfer` reconciliation link (zero allocations), before category defaults so paired own-account transfers are excluded from income and expenses. Covers:
   - same-currency exact-cent bank-to-bank pairs (`gls`, `ebank`, `lunar`) within `-1..+4` days when both legs are non-card, carry no non-transfer ISO bank code (`SALA`, `INTR`, `DIVD`, `CHRG`, `FEES`, `COMM`, `TAXE`), and at least one leg carries a dynamic household `entity.name` token or DE/DA/EN transfer keyword;
   - same-currency exact-cent bank-to-investment cash pairs (e.g. `lunar` <-> `nordnet`) within `-1..+4` days restricted to non-bank cash movement kinds (`deposit`, `withdrawal`, `internal_transfer`);
   - cross-currency `EUR <-> DKK` bank pairs within `-1..+5` days when both legs are non-card, both carry a transfer or FX-bridge clue, and the implied `EUR -> DKK` rate is within ±3% of the nearest ECB `fx_rate`.
   Ambiguous unbalanced candidate groups (e.g. two identical debits against one credit) are skipped; balanced components are resolved deterministically. Manually overriding one leg away from `transfer` automatically re-evaluates its default-linked partner, and `on_bank_sync` pairs or clears affected bank partners when the second leg arrives or drifts.
2. EUR PKV/Beihilfe refund keywords (`beihilfe` on EUR credits, and `debeka` on EUR credits carrying medical-reimbursement context without an income bank code) route to `Health / Private medical (PKV & Beihilfe)` with `treatment: refund` (falling back to the `Health` root, or staying unclassified if both are unavailable) before `bank_code` so payroll-tagged Beihilfe payouts (`SALA`) are not misclassified as salary.
3. `bank_code`: ISO 20022 bank transaction code tokens such as `SALA`, `INTR`, `DIVD`, `CHRG` or `TAXE`.
4. `mcc`: ISO 18245 merchant category code ranges, for debits only.
5. `reference`: an exact cleaned counterparty match in the active [public merchant reference](../connectors/merchant-reference.md) generation, mapped through a reviewed NSI category-path table, for debits only. A transaction description is considered only when it begins with a recognized card-payment marker; a known brand may be followed by up to three operator-name words only when a recognized legal-form suffix closes the label.
6. `keyword`: sign-checked German and Danish words in the counterparty or remittance text.

When an EUR debit resolves to `Health` (via `mcc`, `reference`, or `keyword`) and the seeded `Health / Private medical (PKV & Beihilfe)` subcategory is active, the cascade routes it directly to that subcategory; DKK health debits remain on `Health`.

The reference lookup tries the full merchant label before dropping store-location metadata; the operator-word limit excludes the final legal form.
If either reference alias is ambiguous, or the two fields point to different categories, the cascade skips the reference source.
Missing or archived categories and processor-only PayPal labels for merchant sources still fall through.
Movements without any match stay unclassified.
Cash withdrawals, money transfers, securities and gambling MCCs are deliberately unmapped.
No data leaves Penge for defaults.

Defaults are stored as `provenance: default` (with single full-amount allocations for category defaults, or zero allocations and a `transfer` link for `transfer_pair` defaults) and count in reports like other classifications.
Bank sync applies an active counterparty rule first and otherwise a default, and re-evaluates automatic assignments when their source facts change.
Recomputation is idempotent and audited as `default_apply`; a default that no longer applies is removed and audited as `default_clear`.
A later classification receives a higher revision than the cleared automatic decision, so edits based on the old revision are rejected with HTTP 409.
A default never replaces a manual or still-applicable rule decision, and only manual corrections feed learning.
Saving a correction turns a default into a protected manual decision.
`just household-defaults` backfills movements imported before defaults existed and recomputes defaults after a mapping-version or public-reference change; `--dry-run` reports counts only.

## PayPal provider integration contract

`penge.household.schemas.PaymentDetailWrite` validates:

- `provider: "paypal"`, stable `source_account_id`, stable `external_id`, optional `connection_id`.
- Original signed `amount`, ISO `currency`, UTC `ts`, optional `merchant_name` and `reference`.
- `event_kind: purchase | refund | funding | unknown`; uncertain provider evidence remains unknown.
- `source_fields`: only `entry_reference`, `transaction_id`, `merchant_category_code`, `bank_code`, `bank_sub_code`, `transaction_date`.

`penge.household.service.upsert_payment_detail(Session, PaymentDetailWrite)` returns `models.PaymentDetail`.
The caller owns the transaction and refresh write intent.
Repeating identical facts retains the detail ID/revision and all approved links; `last_seen_at` advances.
Connection-context-only changes do not invalidate economic detail revisions.
Changed detail facts increment the source revision without overwriting approvals.
Never use a per-consent account UID or mutable transaction ID as the stable unique key.
Never persist payer profiles, shipping details, arbitrary response blobs or raw account identifiers here.
PayPal debit `creditor.name` is retained as `merchant_name` even when Enable Banking omits `merchant_category_code`, while empty labels, email addresses, credits, and `PayPal*` processor strings are discarded.
No detail-only import may create an account, canonical transaction, cash holding or standalone expense.

Classification `detail_links` carry `detail_id`, approved `detail_revision`, and signed `bank_amount`.
Their total must exactly equal the signed authoritative bank movement in **bank currency**, regardless of original detail currencies.
Presence means explicit household approval and is audited under the bank classification revision.
Multiple details may enrich one bank movement; explicit many-to-many references support delayed/grouped funding.
Unmatched details contribute no expense.
Foreign gross amounts are matching context, not replacement financial facts.
Any report must keep bank-ledger count/sums unchanged by imports or enrichment, except explicitly confirmed transfer/refund policy.

## Development

```bash
just household-test
just household-lint
just migrate-roundtrip
just api-openapi
just web-ui-openapi-client
```

Schemas live in `src/penge/household/schemas.py`; persistence and service invariants in `models.py` and `service.py`.
The committed OpenAPI schema is `docs/api/openapi.json` and the generated WebUI contract is `apps/web/src/api/schema.d.ts`.
The initial categorization migration is `bae4c90085b4`, following `0007_account_metadata_overrides`, `c884a9b4adca` seeds bilingual default subcategories under `Transport` (`Car`, `Train & Transit`, `Bike`) and `Health` (`Private medical (PKV & Beihilfe)`), `7588128af8c9` adds `Donations` (root) and `Leisure / Club memberships`, and `2b38e4098123` allows `default_source = 'transfer_pair'`.
All fixtures must remain synthetic.
Dashboard, public merchant refresh, classification-aware reporting and provider adapters are deliberately separate PRs.
