/** Performance page (`/performance`). */
const performance = {
  title: "Performance",
  description:
    "Net-worth development, time- and money-weighted returns, benchmark comparison, savings rate, and fee drag from the analytics marts (ADR-0039).",
  timeframeSection: "Timeframe",
  timeframeLabel: "Performance timeframe",
  kpi: {
    section: "Key figures",
    loadLabel: "key figures",
    netWorth: "Net worth",
    monthOverMonth: "Month over month",
    monthOverMonthDetail: "vs. previous month end, {{currency}}",
    liquidShare: "Liquid share",
    liquidShareDetail: "checking + savings + investment, of {{currency}}-converted balances",
  },
  trend: {
    loadLabel: "net-worth history",
    eyebrow: "Trend — {{timeframe}}",
    title: "Net-worth development",
    netWorthSeries: "Net worth ({{currency}})",
    drawdownSeries: "Drawdown ({{currency}})",
    maxDrawdown: "Max drawdown",
    maxDrawdownDetail: "{{currency}} series, from running peak",
    chartLabel: "Zoomable net worth trend in {{currency}} with drawdown shading",
    estimatedTag: "estimated",
    reportedValue: "Reported: {{value}}",
    estimatedNote:
      "Between monthly statements, the net-worth line estimates changes for accounts updated less often. Drawdown and all figures use reported values.",
  },
  savings: {
    loadLabel: "cashflow",
    eyebrow: "Savings rate — last 24 months",
    title: "Monthly in/out and rolling savings rate ({{currency}})",
    inflowSeries: "Inflow ({{currency}})",
    outflowSeries: "Outflow ({{currency}})",
    rateSeries: "Savings rate ({{months}}M rolling)",
    latestRate: "Rate {{month}}",
    latestRateDetail: "{{months}}-month rolling window",
    chartLabel: "Monthly cashflow bars and rolling savings rate in {{currency}}",
    footnote:
      "Months with a flow that has no {{currency}} conversion are left blank, and the rolling rate is unavailable for windows that include them.",
  },
  drift: {
    loadLabel: "allocation history",
    eyebrow: "Allocation drift — {{timeframe}}, {{currency}}",
    title: "Asset-class weights over time",
    chartLabel: "Asset-class weights over time, {{currency}}",
    kindColumn: "Asset kind",
    currentColumn: "Current",
    targetColumn: "Target",
    driftColumn: "Drift",
    footnote:
      "Targets are documented planning defaults (<code>src/config/targets.ts</code>), not a persisted household setting yet.",
    estimatedFootnote:
      "Between monthly statements, chart shares estimate changes for accounts updated less often; table figures remain reported values.",
  },
  drilldown: {
    eyebrow: "Drill-down — {{timeframe}}, {{currency}}",
    title: "Per-account and per-asset-class balances",
    dimensionLabel: "Drill-down dimension",
    loadLabel: "account balances",
    chartLabelAccount: "Balances over time by account, {{currency}}",
    chartLabelKind: "Balances over time by asset class, {{currency}}",
    accountColumn: "Account",
    kindColumn: "Asset kind",
    latestColumn: "Latest ({{currency}})",
    estimatedFootnote:
      "Between monthly statements, chart lines estimate changes for accounts updated less often; table figures remain reported values.",
  },
  scope: {
    kind: "Asset class",
    account: "Accounts",
  },
  returns: {
    eyebrow: "Returns — {{timeframe}}, {{currency}}",
    title: "Time-weighted return (index, start = 100)",
    scopeLabel: "Returns scope",
    benchmarkFallback: "Benchmark",
    footnote:
      "TWR per ADR-0039: daily factors chain-linked, external flows removed at start-of-day. Benchmark lines are price indexes in the instrument's native currency — growth shape comparison only, currency effects are not removed.",
    benchmarkPicker: "Benchmark",
    noBenchmark: "none",
    summaryLabel: "Household return summary",
    twr: "TWR ({{currency}})",
    windowDays_one: "{{count}} day window",
    windowDays_other: "{{count}} day window",
    twrAnnualized: "TWR annualized",
    twrAnnualizedDetail: "{{currency}}, windows ≥ 30 days only",
    mwr: "MWR / XIRR",
    mwrDetail: "{{currency}}, money-weighted, annualized",
    loadLabel: "returns",
    benchmarkSeries: "{{name}} (price index)",
    chartLabelAccount:
      "Time-weighted return index per account, {{currency}}, with optional benchmark overlay",
    chartLabelKind:
      "Time-weighted return index per asset class, {{currency}}, with optional benchmark overlay",
  },
  contribution: {
    loadLabel: "contribution decomposition",
    flowsSeries: "Contributions (cum.)",
    growthSeries: "Market growth (cum.)",
    eyebrow: "Contribution vs growth — {{timeframe}}, {{currency}}",
    title: "What moved net worth",
    split: "Window split",
    splitDetail: "external flows vs market growth since window start",
    unavailable: "Unavailable",
    chartLabel: "Cumulative external flows versus cumulative market growth, {{currency}}",
  },
  fees: {
    loadLabel: "fee drag",
    eyebrow: "Fee drag — last 5 years",
    title: "Recorded fees per year",
    emptyLabel: "fees",
    yearColumn: "Year",
    feesColumn: "Fees ({{currency}})",
    dragColumn: "Drag",
    footnote:
      "Fees as recorded on transactions (explicit fee bookings plus trade fee columns). Drag is the year's fees over that year's average complete net worth ({{currency}}) — a planning indicator, not a TER. A year with a fee lacking a {{currency}} conversion shows no total or drag.",
  },
} as const;

export default performance;
