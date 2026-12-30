---
name: portfolio-and-fee-review
description: Structured review of investment holdings, asset allocation, time-weighted returns, trading activity, and pension/fund fee drag across Nordnet, PFA, and Growney.
---

# Portfolio & Fee Review Skill

Use this workflow for questions about holdings, asset allocation, performance (TWR), dividends, rebalancing, or investment costs.

## 1. Combine All Four Investment Tools

1. `query_positions` — current holdings, ISINs, quantities, cost basis, latest daily close prices, DK tax flags, and portfolio shares in EUR and DKK.
2. `query_returns` — time-weighted returns (TWR), net external flows, and gain/loss across `household`, `asset_class`, and `account` scopes in both EUR and DKK.
3. `query_investment_transactions` — recent buys, sells, dividends, interest, trading fees, and withheld taxes.
4. `query_pfa_policy` — PFA balance history, PAL-Skat, annual cost amount (_ÅOK_), and annual cost percentage (_ÅOP_).

## 2. Check Quality, Risk & Tax Efficiency

- Separate **adult investment accounts** from **child accounts** when computing household allocation.
- Highlight concentration risks, currency exposure (EUR vs. DKK vs. USD underlying), overlapping funds, and uninvested brokerage cash.
- Compare recorded fees and PFA _ÅOP_ against low-cost index benchmarks; verify current ETF TERs or SKAT ABIS status via the isolated `tax-law-researcher` subagent when needed.
- Always distinguish **market gain/loss** from **new contributions** (net flows) when explaining net-worth changes.
