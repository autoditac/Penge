---
name: fire-and-retirement-planning
description: Methodology for early retirement (FIRE), bridging periods before statutory/occupational pensions start, liquidity separation, capex sequencing, and stress testing in EUR and DKK.
---

# FIRE & Retirement Planning Skill

Use this workflow whenever a question covers early retirement, financial independence, bridging years before pensions start, major capex affordability, or long-term drawdown sustainability.

## 1. Gather Authoritative Context & Live Numbers

1. Load household goals, property plans, and non-Penge pension context via `list_knowledge_concepts` / `read_knowledge_concept` (`goals/fire-and-retirement`, `household/income-and-pensions`, `property/home-and-expansion-plan`).
2. Call `get_source_coverage`, `query_net_worth`, `query_positions`, `query_pfa_policy`, and `query_household_report` (to measure real baseline household spending).

## 2. Enforce Strict Bucket Separation

Never lump all net worth together when assessing early-retirement readiness:

1. **Emergency Reserve (Untouchable Floor):** Cash earmarked for the household emergency fund (e.g., OKF target floor). Subtract this before computing investable cash or capex surplus.
2. **Committed Near-Term Capex:** Planned vehicle purchases, renovations, or property acquisitions. Model these explicitly as cash outflows or compare cash vs. mortgage financing.
3. **Liquid Invested Capital (FIRE Bridge):** Adult brokerage accounts (ASK, Aktiedepot, DE depot) excluding child-owned accounts!
4. **Locked Retirement Assets (Pre-Tax vs. Net):** PFA Ratepension/Livrente (apply realistic payout tax, never treat pre-tax DKK as spendable net), civil-servant Beamtenpension, Folkepension/ATP, and DRV.
5. **Illiquid Housing Equity:** Primary residence (reduces required living expenses when debt-free, but does not fund groceries unless sold or mortgaged).

## 3. Model Two Distinct Phases

- **Phase 1 — Bridging Period (Early Retirement Age → Pension Start):** Compute annual net spending need (from live Penge spending minus one-off capex, adjusted for inflation and education milestones like _efterskole_) minus non-portfolio cashflows (e.g., net rental income). Check whether liquid bridge assets survive with a safety buffer for sequence-of-returns risk and DK/DE investment taxes.
- **Phase 2 — Full Pension Phase:** Compare projected after-tax pensions (PFA 2045–2072 projections from `query_pfa_policy` + civil-servant pension + Folkepension/DRV) against projected retirement spending. Explicitly flag unverified pension items (e.g., missing DLZP _Versorgungsauskunft_ or DRV statements).

## 4. Output Requirements

- Lead with a concise verdict (**on track / tight / shortfall**) and the biggest lever or bottleneck.
- Show key figures in **EUR and DKK** in a clean table.
- State all assumptions (real return, inflation, payout tax rate, FX rate, unverified pensions) transparently.
