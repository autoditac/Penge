---
name: dk-de-crossborder-tax
description: Structured tax analysis checklist for a Denmark/Germany cross-border household covering DK ASK, aktieindkomst, ABIS lagerbeskatning, PAL-Skat, child accounts, DE Abgeltungsteuer/Vorabpauschale, and DBA DK-DE civil-servant rules.
---

# DK/DE Cross-Border Tax Analysis Skill

Use this checklist whenever a question involves Danish or German taxation, ETF tax treatment, pensions, or cross-border salary/property tax.

## 1. Ground Household Facts First

1. Read relevant OKF concepts (`list_knowledge_concepts` → `read_knowledge_concept` for `tax/dk-de-crossborder` and `accounts/structure-and-tax-map`).
2. Pull live holdings and tax flags from `query_positions` (check `dk_account_tax_treatment` and `dk_tax_treatment`) and pension details from `query_pfa_policy`.
3. Never rely on stale memory for annual statutory limits or rates. Delegate abstract statutory lookups to the `tax-law-researcher` subagent (or `web_search` / `web_fetch` with zero PII).

## 2. Denmark (DK) Checklist

- **Aktiesparekonto (ASK):** 17% annual _lagerbeskatning_. Verify the current year's statutory deposit ceiling (_indskudsloft_) before advising top-ups.
- **Frie midler (Aktiedepot):**
  - Check whether each ETF is on SKAT's **ABIS positive list** (_aktieindkomst_, 27% up to progression limit — doubled for married couples living together in DK — 42% above; _lagerbeskatning_ for ETFs) vs. non-ABIS (_kapitalindkomst_, _lagerbeskatning_).
  - Verify the current year's _aktieindkomst_ progression threshold (_progressionsgrænse_).
- **PFA Pension (Ratepension / Livrente):** 15.3% annual **PAL-Skat** on returns; future payouts are taxed as personal income (_personlig indkomst_). Always distinguish pre-tax pension balances from after-tax liquid cash.
- **Child Investment Accounts:** Note Danish _forældrebeskatning_ vs. _kapitalindkomst_ / child _personfradrag_ (_frikort_) rules and current _gaveafgift_ limits; flag any parental-gift tax traps explicitly.
- **Holiday-Home Rental (_feriehus_ / _flexbolig_):** Verify current Danish _bundfradrag_ (agency vs. private rental) and _ejendomsavancebeskatning_ / _parcelhusregel_ implications before estimating net rental cashflow.

## 3. Germany (DE) & DBA DK–DE Checklist

- **Civil-Servant Salary & Beamtenpension (DBA DK–DE Art. 19):** Generally taxed in Germany under the public-service (_Kassenstaatsprinzip_) rule; flag Danish progression / exemption (_ny lempelse_) verification on the annual SKAT _årsopgørelse_.
- **DE-Held Depots (e.g. Growney):** Note DE _Abgeltungsteuer_ (25% + 5.5% SolZ = 26.375%), equity ETF _Teilfreistellung_ (30% → ~18.46% effective), _Sparer-Pauschbetrag_, and annual _Vorabpauschale_ (verify the current year's BMF _Basiszins_), plus DK worldwide-income reporting for DK residents.

## 4. Output Requirements

- Present every monetary estimate in **both EUR and DKK**.
- Clearly label assumptions, data `as_of` dates, and statutory sources with URL + verification date.
- Explicitly note that Ask Penge provides structured analysis, not legally binding tax advice.
