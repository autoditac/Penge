# 0061 — Separate Mit PFA product balances from policy observations

- **Status:** Proposed
- **Date:** 2026-12-22
- **Deciders:** @autoditac
- **Tags:** ingest, web

## Context and Problem Statement

Mit PFA exposed two savings views that could print to the same filename.
One broke down a balance by pension product and again by investment concept.
The other reported cumulative movements and balances for the entire policy,
including tax not yet settled. Neither supplied the annual statement's
combination of scheme transactions and fund allocations.

## Decision Drivers

- Preserve observed amounts and distinguish balances, flows and unsettled items.
- Keep repeat uploads and out-of-order observations safe.
- Avoid estimating product allocations or creating duplicate portfolio positions.

## Considered Options

1. Store product balances as positions and policy figures as separate observations.
2. Convert both views into annual scheme statements.
3. Keep policy figures only in the import preview.

## Decision

We choose option 1. Only the product breakdown feeds holdings, with a stable
synthetic instrument per product kind. We keep signed policy-wide figures in
`pfa_policy_summary`, keyed by policy and observation date. These figures are
not additional assets, transactions or evidence of taxes paid.

The daily position mart carries each instrument forward independently.
The loader therefore serializes PFA imports and rejects overlapping product
and fund representations for the same policy and pension type in either order.
It does not guess when an unobserved position ceased to exist.

## Consequences

### Positive

- The two exports can coexist even if their totals differ.
- Repeated observations replace the same date without duplicating income or tax.

### Negative

- A policy summary needs dedicated storage and does not populate transaction reports.
- Switching from fund-level to product-level history would require an explicit reconciliation.

### Neutral

- The existing annual transaction mapping, FX conversion and tax rules stay unchanged.
- Downgrading drops only the new observation table; retain source PDFs for reimport.

## Alternatives in detail

### Convert both to annual statements

This would invent per-product flows and post the same year-to-date amounts
more than once when the user exports again later in the year.

### Preview only

Staging alone would not provide a durable, date-addressable policy record
after the user committed the import.

## Links

- [PFA connector](../connectors/pfa.md)
- [Issue #434](https://github.com/autoditac/Penge/issues/434)
