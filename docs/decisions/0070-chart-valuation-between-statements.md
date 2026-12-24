# 0070 — Chart valuation between statements

- **Status:** Proposed
- **Date:** 2026-12-24
- **Deciders:** @autoditac
- **Tags:** analytics, dbt, web

## Context and Problem Statement

`mart_position_value_daily` (ADR-0039) carries every holding snapshot forward unchanged until the next one.
That is right for figures: a total is the latest reported value, never a guess.
It is wrong for the shape of a chart.
Nordnet securities and real estate are reported about once a month, and PFA pensions only when a statement is imported.
Between two reports the net-worth line runs flat and then jumps, so a month of market movement shows up as one step on the report date.
PFA is the extreme case: a manual value in July and the first PFA import in December draw one flat line and one cliff.

The owners asked for lines that follow the change between reports, while every number stays the reported value.

## Decision Drivers

- **Numbers stay reported values.** Totals, account lists, key figures, returns, fees, and tax keep using the forward-filled statement panel.
- **Visible honesty.** A chart point that is not a reported value says so.
- **Exact at every report.** On a report date the chart equals the statement value, so the line never drifts from the books.
- **No invented future.** After the last report the value is held, not extrapolated.
- **Prefer real data over estimates.** Where daily prices exist, the line follows them.
- **One FX path.** Charts convert with the same ECB rates as the statement panel (ADR-0008).

## Considered Options

1. **Keep steps** — honest but misleading as a picture of how wealth moved.
2. **Smooth in the browser** — the API only returns account totals, so the browser cannot tell a cash movement (a real step) from a stale monthly report.
3. **A separate chart valuation mart (chosen)** — dbt computes a chart value next to the statement value per account and day, and the API serves it only to charts.

## Decision Outcome

Chosen option: a new mart, `mart_net_worth_chart_daily`, at the grain of `mart_net_worth_daily`.
It returns the chart value and the statement value per account and day, plus `is_estimated`.

Per account and day, the chart value is built from the statement panel.
An account's report dates are the days with at least one non-cash holding snapshot.
Every non-cash part below is anchored at all of them, so a position bought or sold between two reports fades in or out instead of stepping on the next report.

- **Cash** (`instrument.kind = 'cash'`) is used as reported, except linked manual PFA history recorded via `record_cash_balance`, which bridges into the imported pension.
  Genuine cash moves in real steps, such as a deposit or a card payment.
- **Securities with daily prices** are valued per instrument between two report dates.
  The value on the earlier report is scaled by the price change since then, converted to the account currency.
  The part the price does not explain (purchases, sales, fees, the provider's own rounding) is spread evenly up to the next report.
  The line therefore follows the market and still meets both reported values exactly.
  A price older than ten days counts as missing, and a missing price falls back to the even spread.
- **Every other non-cash position** (pensions, real estate, securities without prices) is summed per account and spread evenly between the account's report dates.
  Summing per account bridges a change of instruments, such as a manual PFA value followed by imported PFA funds.
- **Before the first report and after the last report** the statement value is used unchanged.

The chart value is converted to EUR and DKK with the statement panel's daily ECB rates.
To keep one FX path, the rate lookup moves into `int_fx_eur_daily`, which both marts use.
`is_estimated` is true when the chart value differs from the statement value.

`GET /net-worth/daily` gains `valuation=statement|chart`, with `statement` as the default.
Both account and total points carry `statement_balance_*` alongside `balance_*` and an `estimated` flag (in `statement` mode, `statement_balance_*` equals `balance_*` and `estimated` is `false`).
The web uses `valuation=chart` only for chart lines: the Overview net-worth chart, the Performance trend line, and the per-kind weight and balance charts.
Overview's headline total and period change, Performance's key figures, drawdown series and max drawdown, allocation-drift table, drilldown latest column, fee drag, account lists, returns, and tax keep the statement values.
Tooltips of estimated points mark the value as estimated and show the reported value next to it.

### Consequences

- Good: lines show gradual change, and Nordnet follows real prices once they are loaded.
- Good: on report dates and today, chart and figures agree to the cent.
- Bad: between reports, the chart can differ from the figures next to it; the tooltip and a chart note make this visible.
- Bad: an evenly spread line hides real moves inside the month for positions without prices.
- Neutral: returns (ADR-0039) are unchanged and still use statement values.

## Links

- ADR-0008 (Nordnet modelling and FX), ADR-0039 (valuation panel and returns).
