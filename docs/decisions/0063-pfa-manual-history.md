# 0063 — Count a PFA scheme once across the handover from manual balances

- **Status:** Proposed
- **Date:** 2026-12-22
- **Deciders:** @autoditac
- **Tags:** ingest, dbt, web

## Context and Problem Statement

Legacy manual estimates and a subsequent PFA import had different source
account IDs. The directory listed both. Forward-filling each instrument
independently would add the estimate and the actual pension indefinitely.

## Decision Drivers

- Preserve the original facts and the history before the first imported balance.
- Never infer identity from an amount or a pension type alone.
- Keep account balances, allocation and household totals consistent.

## Considered Options

1. Resolve the two identities for reporting, with a dated handover.
2. Delete or rewrite the manual observations.
3. Hide duplicate names in the browser.

## Decision

Choose option 1. A read-only database view links one manual account named
`PFA <Scheme> <policy>` to one PFA account for the same owner, DKK currency,
scheme and policy number, ignoring policy-number hyphens. Ambiguous matches
remain separate, including multiple sub-policies of the same kind. Manually
recorded balances are `cash` accounts, so the strict label-and-policy match
accepts that account kind as well as a matching pension kind.

The first imported non-null holding value, including zero, starts the PFA
period. Before that day use the manual positions; from that day use only
imported positions, even when someone later records another manual estimate.
Use the PFA account ID for the entire reporting series. The directory keeps
the published manual balance visible until the first refresh incorporates PFA.
If both IDs appear in the published mart during refresh, retain metadata for
both until the mart converges. Return factors for the account, household and
affected asset classes are unavailable on the handover date only when a
non-null manual valuation predates the first imported valuation; a source
switch is not investment performance. Return flows follow the same source
windows as positions, and discarded manual snapshots do not extend the
reporting date spine. Each dbt build materializes one shared snapshot of
linked PFA source windows and holding observations before building either
mart. The position mart retains the original `source_account_id` alongside
the reporting `account_id`, so returns reuse the published cutover and
attribute source-currency flows correctly even if an import commits during
the build.

## Consequences

### Positive

- Old and new imports follow the same rule without a destructive backfill.
- A monthly comparison can span the handover without adding the two sources.

### Negative

- A backdated import can move the handover date earlier.
- Reporting by account provider attributes pre-import history to PFA. Raw observations retain their original account IDs.
- Non-standard labels and ambiguous matches require manual review.

### Neutral

- Policy summaries remain non-additive. FX, tax treatment and transaction identities do not change.

## Alternatives in detail

Rewriting the manual account would lose provenance and require reconciling
instrument identities. Hiding a row in the browser would not fix the totals.

## Links

- [PFA connector](../connectors/pfa.md)
- [ADR-0061](0061-pfa-portal-observations.md)
- [Issue #438](https://github.com/autoditac/Penge/issues/438)
