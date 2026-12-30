/** Strings shared by every page: states, timeframes, refresh, API errors. */
const common = {
  actions: {
    retry: "Retry",
    close: "Close",
  },
  accountKinds: {
    checking: "Checking",
    savings: "Savings",
    investment: "Investments",
    aktiedepot: "Aktiedepot",
    aktiesparekonto: "Aktiesparekonto (ASK)",
    ratepension: "Ratepension",
    livrente: "Livrente",
    aldersopsparing: "Aldersopsparing",
    pension: "Pension",
    real_estate: "Real estate",
  },
  assetClasses: {
    cash: "Cash",
    fund: "Funds",
    etf: "ETFs",
    stock: "Stocks",
    security: "Securities",
    bond: "Bonds",
    pension: "Pension",
    real_estate: "Real estate",
  },
  states: {
    loading: "Loading {{label}}…",
    loadFailed: "Could not load {{label}}.",
    loadFailedHint:
      "Start the read API with <cmd>just api-dev</cmd>, or set <env>VITE_PENGE_DEMO=true</env> for synthetic demo data.",
    empty: "No {{label}} available yet. Run an ingest + dbt build to populate the marts.",
  },
  timeframe: {
    "this-month": "This month",
    "last-month": "Last month",
    "this-year": "This year",
    "last-3-months": "Last 3 months",
    "last-12-months": "Last 12 months",
    all: "All",
    custom: "Custom",
    range: "{{since}} to {{until}}",
    from: "From",
    to: "To",
    fromDate: "From date",
    toDate: "To date",
    bothDates: "Enter both dates.",
    order: "Choose a start date on or before the end date.",
  },
  refresh: {
    action: "Refresh analytics",
    pending: "Refreshing analytics",
    pendingShort: "Refreshing…",
    building: "Building and validating marts",
    buildingProgress: "Building and validating marts…",
    done: "Analytics refreshed (as of {{completedAt}}).",
  },
  apiErrors: {
    emptyPage: "Penge API returned an empty {{label}} page at offset {{offset}} of {{total}}.",
    unreachable: "Penge API at {{url}} is unreachable: {{cause}}",
    httpStatus: "Penge API returned {{status}} for {{path}}.",
    invalidJson: "Penge API response for {{path}} is not valid JSON: {{cause}}",
    schemaMismatch: "Penge API response for {{path}} failed schema validation: {{cause}}",
  },
} as const;

export default common;
