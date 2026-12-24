# 0066 — Group Overview account kinds into household categories

- **Status:** Proposed
- **Date:** 2026-12-23
- **Deciders:** @autoditac
- **Tags:** web

## Context and Problem Statement

Overview listed tracked accounts in API order, and its allocation donut showed one slice per reporting kind.
Kinds such as `ratepension` and `livrente`, or `aktiedepot` and `aktiesparekonto`, are distinct for tax and planning, but the household reads them as one category when checking its position.
Donut colours were assigned by rank, so a category's colour changed whenever its balance moved past another category.

## Decision Drivers

- Scan the account list by household category, not by provider.
- Let the list and the donut explain each other through shared colours.
- Keep tax, planning and performance semantics on the existing `kind` and `reporting_kind` ([ADR-0048](0048-unified-savings-reporting-kind.md)).

## Considered Options

1. **Overview-only grouping in the web UI** — map `reporting_kind` to a few household categories for the Overview list and the donut grouped by asset kind.
2. **New API reporting category** — add a coarser category to the account dimension and allocation endpoint.
3. **Change `reporting_kind`** — fold pension and fund kinds into broader reporting kinds.

## Decision

Choose option 1.
`apps/web/src/overviewGroups.ts` maps `reporting_kind` into ordered groups:

| Group | Reporting kinds |
| --- | --- |
| Cash | `checking`, `savings` (includes `opsparingskonto`) |
| Investment funds | `aktiedepot`, `aktiesparekonto`, `investment` |
| Private pension | `ratepension`, `livrente`, `aldersopsparing`, `pension` |
| Real estate | `real_estate` |
| Other | any unmapped kind |

The tracked-accounts list sorts by this order and keeps the API order within a group.
Each group has one fixed colour from the theme's chart palette.
Each group is its own list under a heading with a dot in that colour, and its rows share a soft wash of the colour.
The asset-kind donut sums kinds per group and uses the same colour for each slice.
Red is not used for a group because the page uses it for losses.
Rows still show the original source kind, and each group list is named by its heading for screen readers.

## Consequences

### Positive

- Related accounts sit together, and a group's wash matches its donut slice.
- Group colours stay stable when balances change rank.

### Negative

- The Overview donut no longer shows individual pension or fund kinds; Performance still does.
- A new account kind lands in Other until it is mapped here.

### Neutral

- API responses, `kind`, `reporting_kind`, planning targets, tax rules and other pages are unchanged.

## Alternatives in detail

### New API reporting category

An API category would serve other clients, but only Overview needs it today, and it would add a third kind vocabulary to the contract.

### Change `reporting_kind`

Changing `reporting_kind` would merge kinds that Performance, drift targets and tax treat differently.

## Links

- [ADR-0048](0048-unified-savings-reporting-kind.md), [ADR-0065](0065-global-display-currency.md)
- [WebUI](../web/modern-webui.md)
- [Issue #448](https://github.com/autoditac/Penge/issues/448)
