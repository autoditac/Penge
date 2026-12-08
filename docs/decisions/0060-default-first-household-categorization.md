# 0060 — Default-first household categorization with correction-driven learning

- **Status:** Proposed
- **Date:** 2026-12-07
- **Deciders:** @autoditac
- **Tags:** data, ingest, mcp, web, security
- **Amends:** [ADR-0050](0050-audited-household-categorization.md), [ADR-0051](0051-public-merchant-reference-index.md), [ADR-0005](0005-llm-access-via-mcp-only.md)

## Context and Problem Statement

[ADR-0050](0050-audited-household-categorization.md) made household categorization review-first.
A movement receives a category only after a human decision.
A reusable rule requires a confirmed stable merchant identity, and historical reapplication requires an approved preview.
[ADR-0051](0051-public-merchant-reference-index.md) restricted public merchant categories to hints.

In practice, almost every movement stays unclassified until the household reviews it by hand.
The household wants the opposite model:
Penge categorizes every movement by default, the household corrects wrong ones, and corrections automatically become rules.
External services may be used where they measurably improve quality.
Training a local model is explicitly not wanted.

Enable Banking already returns ISO 18245 merchant category codes (MCC) and bank transaction codes for bank movements.
Penge currently discards both signals for bank transactions and keeps the MCC only for PayPal details.

## Decision Drivers

- Useful category totals without manual work on every movement.
- Human corrections stay authoritative and are never overwritten automatically.
- Every automatic decision is explainable, audited and reproducible from versioned local data.
- Raw bank facts and existing cashflow, tax and net-worth semantics stay unchanged.
- External data egress is opt-in, minimal and measurable against local quality.
- EUR and DKK, and German and Danish texts, are first-class.

## Considered Options

1. **Default-first deterministic cascade, correction-driven rules and an opt-in LLM fallback through MCP.**
2. **Keep review-first categorization** as decided in ADR-0050.
3. **LLM-first classification** of every movement.
4. **Commercial enrichment API** such as a PSD2 aggregator's categorization product.
5. **Train a local classifier** on the household's own corrections.

## Decision

Choose **option 1**.

### Default classification

Every bank movement without a manual or rule-derived classification receives a **default** classification.
Defaults use the new provenance `default` and record which source produced them.
A versioned local cascade evaluates sources in a fixed order, and the first source that yields exactly one category wins:

1. Manual classification: never changed automatically.
2. Active learned rule for the counterparty.
3. Bank transaction code, for example salary, interest, charges or taxes.
4. Merchant category code (MCC), for debit movements only.
5. Public merchant reference: an exact local match against the active NSI generation, translated by a reviewed mapping from NSI category paths to household categories.
6. German and Danish keywords in the counterparty or remittance text, sign-checked.
7. Optional LLM suggestion, see below.
8. Otherwise unclassified.

A source that maps a movement to more than one category is skipped as ambiguous.
Merchant signals never classify credits, so Penge does not guess refunds.
Processor-only labels such as PayPal remain unclassified by merchant signals.
This amends ADR-0051: NSI category paths may now produce default classifications through the reviewed mapping, but never a manual decision, an alias or a merchant identity.

Defaults count in household reports like rule-derived classifications.
Every consumer can distinguish them by provenance and source.
Defaults are recomputed automatically when the mapping version, source facts or public reference generation change.
Recomputation only rewrites `default` rows, and every write is audited.

### Correction-driven learning

This amends ADR-0050's learning gate.
Manual corrections are keyed on the exact normalized counterparty per bank provider.
When the **two most recent** manual single-category corrections for that key agree, the rule becomes active without explicit merchant identity confirmation.
A newer contradicting correction deactivates it until two corrections agree again.
Splits, refunds, transfers and processor-only labels remain non-learning evidence.
Explicit merchant identities stay available to group aliases.

When a rule becomes active or changes, Penge reclassifies all non-manual movements for that key immediately, including historical ones.
This happens in the same transaction and is audited.
When a rule deactivates, affected rows fall back to the default cascade.
Manual decisions are never changed.
This replaces ADR-0050's requirement to approve a preview before historical reapplication of non-manual rows.

### Optional LLM fallback

An LLM fallback may suggest categories for counterparties that the local cascade cannot resolve.
It is disabled by default and only runs when the household enables it.

- Per distinct normalized counterparty, it sends only the counterparty label, a few redacted remittance texts, the debit/credit direction and the household category tree.
- Redaction removes IBANs, account numbers, longer digit runs, amounts and e-mail addresses.
- Amounts, dates, frequencies, account identifiers and IBANs are never sent.
- The model sees this data only through a bounded, read-only MCP tool ([ADR-0005](0005-llm-access-via-mcp-only.md)).
  This amends ADR-0005's transaction-level exception with one more tool.
- A worker runs the model through the local Copilot SDK runtime ([ADR-0058](0058-local-copilot-sdk-financial-analysis.md)) and requires schema-validated output that names an existing category or "unknown".
- The worker, not the model, validates and stores the suggestion as a cached per-counterparty `llm` default source, together with the model and prompt version.
- LLM suggestions rank below every local source and are never learning evidence.

### Quality measurement

The audit log records which source produced each automatic decision and whether a human later corrected it.
The correction rate per source decides whether the LLM fallback stays enabled and whether a commercial API is worth a separate decision.

## Consequences

### Positive

- Most movements receive a category immediately, and reports become useful without a full manual review.
- A correction takes effect on all automatic rows of the same counterparty, including history.
- Each automatic decision names its source, so wrong mappings can be traced and fixed.
- External egress is opt-in, minimal and measurable.

### Negative

- Category totals now include automatic guesses; reports must show how much is automatic.
- Mapping tables for bank codes, MCC, NSI paths and keywords need maintenance, and bank-specific code formats may need additions.
- Immediate historical reapplication rewrites many rows in one transaction and audit history grows faster.
- Counterparty-keyed rules are less robust than confirmed merchant identities when a bank changes label formats.
- The LLM fallback can send private-person names contained in counterparties or remittance texts to the model provider once enabled.

### Neutral

- Raw bank facts gain three nullable source columns for MCC, bank transaction code and sub-code; existing reports ignore them.
- The persisted preview flow remains available but is no longer required for non-manual rows.

## Alternatives in detail

### Keep review-first categorization

This keeps maximal precision but leaves most movements unclassified, which the household explicitly rejected.

### LLM-first classification

This would send every movement's text to a model provider, make results non-reproducible and incur per-movement cost.
Local signals already cover recurring merchants, salaries, fees and taxes.

### Commercial enrichment API

These products usually require amounts and full transaction payloads, a new vendor contract and recurring cost.
The decision is deferred until measured correction rates show that local sources and the LLM fallback are insufficient.

### Local classifier training

The household explicitly does not want training.
The personal data set is small, and deterministic rules explain their decisions better.

## Links

- [Household API](../api/household.md)
- [Public merchant reference index](../connectors/merchant-reference.md)
- [ADR-0052 household reporting projection](0052-household-reporting-projection.md)
- Epic #329
