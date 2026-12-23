# 0065 — Choose one display currency for converted reporting values

- **Status:** Proposed
- **Date:** 2026-12-23
- **Deciders:** @autoditac
- **Tags:** web

## Context and Problem Statement

[ADR-0062](0062-overview-currency.md) focused Overview on EUR and rejected a global display preference.
In daily use the household reads its finances in DKK as often as in EUR.
Overview, Performance and the household report each fixed their own currency, so the same figure appeared in different currencies on different pages.
The read API already returns parallel EUR and DKK legs for almost every converted value ([ADR-0004](0004-eur-and-dkk-shown-in-parallel.md)).

## Decision Drivers

- Read every converted report on one scale, chosen by the reader.
- Keep authoritative native balances, historical ECB rates and statutory currencies unchanged.
- Never substitute one currency for a missing conversion in the other.

## Considered Options

1. **Global display currency** — one browser-local EUR/DKK choice for converted reporting values across the web UI.
2. **Per-page toggles** — each report keeps its own currency control.
3. **Keep ADR-0062** — EUR on Overview, both legs elsewhere.

## Decision

Choose option 1; it supersedes ADR-0062.
The settings menu in the app header offers **Display currency** with EUR (default) and DKK.
The choice is stored only in the browser (`penge-webui-display-currency`).
Overview, Performance and the household report read the matching API leg (`*_eur` or `*_dkk`) for totals, trends, allocation, returns, fees, cashflow and report amounts.
Completeness gates follow the selected leg: the net-worth totals on Overview and Performance request `require_complete_dkk=true` when DKK is selected, and `require_complete_eur=true` otherwise.
A missing conversion remains a gap, a dash or a labelled known subtotal.
Client-side sums and weights treat a non-zero native amount without the selected conversion as unknown, never as zero.
The tracked-accounts list still offers each account's own currency.

To give DKK the same coverage as EUR, the API adds `require_complete_dkk` to `/net-worth/daily?group=total`, `weight_dkk` to `/allocation/current`, and `balance_dkk` plus `comparison_balance_dkk` to `/accounts/overview` snapshots.
These are additive fields; existing EUR fields and defaults are unchanged.

## Consequences

### Positive

- Every report agrees on one currency, and DKK readers no longer convert mentally.
- The API exposes DKK parity explicitly instead of leaving gaps for one leg.

### Negative

- A report shows one currency at a time; comparing both needs a switch.
- Converted changes include FX movement even when native balances are unchanged.
- The preference does not follow the user across browsers.

### Neutral

- Native and account-currency amounts, ECB rates, tax computations and statutory currencies are unchanged.
- Planning and Ask Penge keep their own currency presentation.

## Alternatives in detail

### Per-page toggles

Per-page toggles repeat the same control and allow pages to disagree.

### Keep ADR-0062

Keeping ADR-0062 would leave DKK readers converting every Overview figure in their head.
ADR-0062's concern about obscuring statutory currencies is handled by limiting the setting to converted reporting values.

## Links

- [ADR-0004](0004-eur-and-dkk-shown-in-parallel.md), [ADR-0062](0062-overview-currency.md)
- [WebUI](../web/modern-webui.md), [API](../api/index.md)
- `apps/web/src/displayCurrency.tsx`
- [Issue #446](https://github.com/autoditac/Penge/issues/446)
