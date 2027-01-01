---
name: spending-and-cashflow-audit
description: Structured workflow for analyzing household spending, recurring cost drivers, savings rate, reimbursements, and emergency-fund runway using Penge household reports.
---

# Spending & Cashflow Audit Skill

Use this workflow for questions about monthly/annual spending, expense drivers, cashflow surplus, savings rate, or emergency-fund coverage.

## 1. Check Coverage & Classification Quality First

1. Call `get_source_coverage` and `query_household_report` for the requested period.
2. Explicitly report any **unclassified transactions**, **missing FX rows**, or **stale bank feeds** before interpreting totals.

## 2. Separate True Living Costs from Noise

- Never count **own-account internal transfers** (including cross-border Wise transfers between EUR and DKK accounts) as income or expenses.
- Separate **recurring baseline living costs** (housing/utilities, health insurance/PKV, groceries, transport, subscriptions) from **one-off capital expenses** (vehicles, major renovations, annual lump sums) and **reimbursed expenses** (such as Beihilfe/PKV reimbursements).
- Use `query_household_merchants` with `category_name` or `category_id` whenever you need a per-merchant or per-subscription breakdown for a category (e.g., Subscriptions, Groceries, Housing, Shopping) instead of running repeated keyword searches.
- Drill down with `search_household_transactions` (using `category_id` or `query`) or `get_household_transaction_detail` when individual transactions need inspection so you explain _why_, not just _how much_.

## 3. Connect to Liquidity & Goals

- Read `goals/fire-and-retirement` from the OKF when available to compare liquid cash (from `query_positions` with `instrument_kind: "cash"`) against both the target emergency-fund floor and months of baseline household spending.
- Present all totals and monthly averages in **EUR and DKK** side-by-side.
