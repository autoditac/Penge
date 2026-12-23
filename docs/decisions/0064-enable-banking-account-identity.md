# 0064 — Keep Enable Banking accounts stable across consents

- **Status:** Proposed
- **Date:** 2026-12-23
- **Deciders:** @autoditac
- **Tags:** ingest, web

## Context and Problem Statement

GLS, Evangelische Bank and Lunar accounts were keyed by the Enable Banking
account `uid`. That identifier is valid only while its session is authorized,
so the next consent returns new `uid`s for the same bank accounts.

Consents expire after about 180 days. Renewing one created a second
`bank_connection` row, and the next sync created a second `account` row for
each bank account. The old account kept its last balance, which was
forward-filled indefinitely. Net worth counted the money twice and its
transactions were imported a second time.

An expired consent also stayed `authorized` in the list. The scheduled refresh
skips connections whose `valid_until` has passed without calling the bank, so
nothing ever updated the stored status.

## Decision Drivers

- A consent renewal must never change net worth or duplicate transactions.
- Never merge two real accounts on weak evidence; fail loudly instead.
- Existing accounts, overrides and history stay attached without manual SQL.
- The user sees which consents need attention.

## Considered Options

1. Key accounts by a stable, bank-issued identifier and re-attach legacy
   accounts once, guarded by transaction evidence.
2. Key accounts by IBAN.
3. Keep `uid` keys and merge duplicate accounts by hand after each renewal.

## Decision

Choose option 1.

New and synced accounts use `<ASPSP country>:<identification_hash>` as
`account.external_id`. Enable Banking documents `identification_hash` as the
field to match accounts across sessions; PayPal already uses this key.

When no account has that key yet, the loader resolves the account in order:

1. An account with the session `uid` is re-keyed to the stable key.
2. Otherwise, the loader matches a legacy `uid`-keyed account of the same
   provider and currency, excluding accounts of the current session, by
   transaction fingerprints
   `(entry reference, booking date, signed amount)`. A candidate counts only
   when the new consent matches at least half of its stored bookings in the
   requested date range (ASPSPs reject a window they cannot serve rather than
   truncating it), so one colliding booking never lets a newly added bank
   account inherit an existing one. The best candidate must have at least
   three times the matches of the runner-up. Entry references
   alone are not enough because some ASPSPs reuse them across accounts.
3. An ambiguous match fails the sync with an identity error and creates no
   account. No match creates a new account.

Renewal reuses the existing connection. `POST /connections/{id}/renew` starts
a consent and moves the row to `linking` with the new `state`; authorizing that
state replaces the session on the same row. Until then, the previous session
and account snapshot are kept, manual syncs still work and stay `linking`, and
the scheduled refresh skips the row. Sync results, including failures that race
with the renewal, keep a `linking` row `linking`, and a result of the old
session is dropped once the renewal has stored a new session. Likewise, an
authorization result applies only while its consent `state` is still pending,
so restarting a renewal always leaves the newest consent redeemable.

The connection list reports an `authorized` connection whose `valid_until` has
passed as `expired`. The Connections page offers renewal on every card and
highlights it for unusable consents or consents expiring within 30 days.

## Consequences

### Positive

- Renewing a consent keeps account ids, owner overrides, transactions and
  balance history.
- Ambiguous identity stops the sync instead of creating silent duplicates.
- Expired consents are visible without contacting the bank.

### Negative

- An abandoned renewal pauses scheduled syncs for that connection until it is
  restarted or authorized.
- A legacy account without enough transaction evidence is created anew and
  needs manual cleanup.

### Neutral

- No schema migration; stable keys reuse `account.external_id`.
- Legacy accounts are re-keyed on their first sync after this change.

## Alternatives in detail

### Key by IBAN

Enable Banking omits the IBAN from the session account list for these banks, so
the loader stores no IBAN today. It is also unavailable for some account types.

### Manual merges

Each renewal would need SQL against production data. The double count is
visible in reports until someone notices it.

## Links

- [ADR-0040](0040-in-app-enable-banking-consent-flow.md) — in-app consent flow.
- `src/penge/ingest/enablebanking/loader.py` — account identity resolution.
- `src/penge/api/connections/service.py` — `start_renewal`, `effective_status`.
- [Enable Banking consent runbook](../runbook/enable-banking-consent.md).
