# 0062 — Focus Overview on EUR without changing the base currency model

- **Status:** Superseded by [ADR-0065](0065-global-display-currency.md)
- **Date:** 2026-12-22
- **Deciders:** @autoditac
- **Tags:** web

## Context and Problem Statement

Overview repeated the same household trend in two currencies, yet readers
still had to convert individual balances to compare accounts.

## Decision Drivers

- Make a daily check possible on one scale.
- Preserve authoritative balances and historical FX for reconciliation.

## Considered Options

1. Focus Overview on EUR and offer native balances in the account list.
2. Keep two parallel trends.
3. Set a global display currency.

## Decision

Choose option 1 as a presentation-only exception to [ADR-0004](0004-eur-and-dkk-shown-in-parallel.md).
Show a single EUR total, change and trend for at most the last twelve calendar
months. The account list defaults to EUR and remembers the selected display
mode locally. In both modes, compare the same two dates using the corresponding
reported amounts. Do not substitute native values for missing conversions.

## Consequences

### Positive

- Readers can compare accounts directly, then reconcile native balances.

### Negative

- Comparing household trends in both currencies requires visiting Performance.
- EUR changes can include FX movements even when a native balance is unchanged.

### Neutral

- Native amounts, ECB rates, API fields, statutory tax currencies and other reports stay unchanged.

## Alternatives in detail

Two parallel trends repeated information on a limited screen.
A global preference would change unrelated reports and risk obscuring statutory currencies.

## Links

- [WebUI](../web/modern-webui.md)
- [Issue #437](https://github.com/autoditac/Penge/issues/437)
