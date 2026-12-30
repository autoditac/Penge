/** Ask Penge chat: page chrome, composer, answer status, tool activity, sources and client-built errors. */
const ask = {
  page: {
    title: "Ask Penge",
    newChat: "New chat",
    signOut: "Sign out",
    transcript: "Conversation transcript",
    answerUpdates: "Answer updates",
    answerStatus: "Answer status",
  },
  suggestions: {
    heading: "Ask Penge",
    lead: "Ask anything about your accounts, portfolio, spending, pensions, or DK/DE tax rules.",
    groupLabel: "Suggested questions",
    items: {
      netWorthYtd: {
        title: "Net worth this year",
        prompt:
          "How has our household net worth changed this year in EUR and DKK, and which accounts drove the change?",
      },
      portfolioPerformance: {
        title: "Holdings & performance",
        prompt:
          "Show our current investment positions across Nordnet, PFA, and Growney along with year-to-date time-weighted returns.",
      },
      spendingDrivers: {
        title: "Spending & cashflow",
        prompt:
          "What were our largest spending categories and recurring expense drivers over the last 3 months, and what was our net surplus?",
      },
      pfaPension: {
        title: "PFA pension & payout outlook",
        prompt:
          "Summarize our PFA pension balances, PAL-Skat, annual fees (ÅOK/ÅOP), and projected retirement payouts from 2045 onward.",
      },
      dkDeTaxCheck: {
        title: "DK/DE tax check",
        prompt:
          "Check our holdings against the current Danish Aktiesparekonto ceiling, lagerbeskatning rules, and German Vorabpauschale rules.",
      },
      idleCash: {
        title: "Liquidity & idle cash",
        prompt:
          "How much cash do we currently hold across all bank and brokerage accounts in EUR and DKK, and how many months of household spending does it cover?",
      },
    },
  },
  notice: {
    notSetUp: "Ask Penge is not set up here.",
    connecting: "Connecting…",
    unreachable: "Ask Penge could not be reached.",
    turnedOff: "Ask Penge is turned off on the server.",
    signInNotSetUp: "Sign-in is not set up on the server.",
    localSignIn: "Sign in with gh auth login, then retry.",
    localSignInExpired: "Your sign-in expired. Sign in with gh auth login, then retry.",
    signIn: "Sign in to start asking.",
    expired: "Your sign-in expired.",
    unavailable: "Ask Penge is unavailable right now.",
    ready: "Each question is answered on its own; the conversation is not saved.",
    signInAction: "Sign in",
    signInAgainAction: "Sign in again",
  },
  live: {
    configInvalid: "Ask Penge chat configuration is invalid.",
    unreachable: "Ask Penge could not be reached, so asking is paused.",
    signOutFailed: "Signing out did not finish, so asking is paused.",
    retrySignOut: "Retry sign-out",
  },
  composer: {
    placeholder: "Ask about balances, planning, or evidence coverage",
    label: "Ask Penge",
    stop: "Stop",
    sendTooltip: "Send (Enter)",
    send: "Send",
    hint: "Enter sends, Shift+Enter adds a line.",
  },
  turn: {
    youAsked: "You asked:",
    working: "Penge is working…",
    copied: "Copied",
    copy: "Copy answer",
    cancelled:
      "Answer cancelled. The partial answer and its sources remain visible until you retry.",
    interrupted: "Connection interrupted. Reconnect to start a new bounded session.",
    interruptedBlocked:
      "Connection interrupted. Reconnect once your account and the chat service are ready.",
    notPersisted: "No transcript was persisted.",
    reconnect: "Reconnect",
  },
  status: {
    streaming: "Answer streaming",
    incomplete: "Answer incomplete",
    ready: "Answer ready",
    needsReview: "Answer needs review",
    stopped: "Answer stopped",
    interrupted: "Answer interrupted",
  },
  errorTitles: {
    localSignInRequired: "Local sign-in required",
    signInExpired: "Sign-in expired",
    unavailable: "Ask Penge is unavailable right now",
    rateLimit: "Chat limit reached",
    interrupted: "Connection interrupted",
    dataMissing: "Required source data is missing",
    missingFx: "EUR/DKK FX evidence is missing",
    toolTimeout: "Evidence lookup timed out",
    cancelUnconfirmed: "Cancellation could not be confirmed",
    unsupportedStream: "Unsupported answer stream",
  },
  localErrors: {
    cancelUnconfirmed:
      "The server could not confirm cancellation. The local stream was closed; reconnect before asking again.",
    unsupportedStream:
      "The answer stream did not match Ask Penge protocol 1.0. Reconnect after the backend contract is updated.",
  },
  tools: {
    using_one: "Using {{count}} evidence tool…",
    using_other: "Using {{count}} evidence tools…",
    used_one: "Used {{count}} evidence tool",
    used_other: "Used {{count}} evidence tools",
    unclear: "results unclear",
    groupStatus: {
      interrupted: "interrupted",
      running: "running",
      complete: "complete",
      failed: "failed",
      partlyFailed: "partly failed",
    },
    counts: {
      complete: "{{count}} complete",
      failed: "{{count}} failed",
      interrupted: "{{count}} interrupted",
      running: "{{count}} running",
    },
    callsAnswerWide:
      "{{calls}} calls in this answer: {{counts}}. Results cannot be matched to individual calls.",
    calls: "{{calls}} calls: {{counts}}",
    // Labels for the allowlisted Penge MCP tools and web lookups; unknown names fall back to the humanised identifier.
    names: {
      query_net_worth: "Query net worth",
      query_cashflow: "Query cashflow",
      query_positions: "Query positions",
      query_returns: "Query returns",
      query_investment_transactions: "Query investment transactions",
      query_pfa_policy: "Query PFA pension",
      query_household_report: "Query household report",
      search_household_transactions: "Search household transactions",
      get_household_transaction_detail: "Get household transaction detail",
      get_household_taxonomy_summary: "Get household taxonomy summary",
      get_household_rule_summary: "Get household rule summary",
      get_household_merchant_summary: "Get household merchant summary",
      get_merchant_reference_status: "Get merchant reference status",
      search_merchant_reference: "Search merchant reference",
      get_source_coverage: "Get source coverage",
      compute_tax_year: "Compute tax year",
      run_scenario: "Run scenario",
      answer_planning_question: "Answer planning question",
      search_documents: "Search documents",
      suggest_import_mapping: "Suggest import mapping",
      web_search: "Web search",
      web_fetch: "Web lookup",
    },
  },
  sources: {
    summary_one: "{{count}} source",
    summary_other: "{{count}} sources",
    attention_one: "{{count}} needs attention",
    attention_other: "{{count}} need attention",
    allGood: "all fresh, full coverage",
    label: "Answer sources",
    coverage: {
      full: "full",
      partial: "partial",
      missing: "missing",
    },
    freshness: {
      fresh: "fresh",
      stale: "stale",
      missing: "missing",
    },
    mixedCurrency: "mixed",
    assumptions: "Assumptions and limits",
  },
  markdown: {
    table: "Table",
    code: "Code",
  },
  errors: {
    baseUrlEmpty: "Ask Penge chat URL is empty.",
    baseUrlCrossOrigin: "Ask Penge chat URL must use the current application origin.",
    authStatusFailed: "Could not load Ask Penge account status.",
    unlinkFailed: "Could not unlink the GitHub account.",
    streamIncomplete: "The answer stream ended mid-event.",
    idleTimeout: "The Ask Penge connection stopped delivering data. Reconnect to try again.",
    terminalClose: "The answer stream did not close after its final event. Reconnect to try again.",
    startTimeout: "Ask Penge did not respond in time. Reconnect to try again.",
    bodyUnavailable: "The Ask Penge response stream was unavailable.",
    endedEarly: "The Ask Penge connection ended before the answer completed.",
    interrupted: "The Ask Penge connection was interrupted. Reconnect to try again.",
    stopFailed: "The server did not confirm Ask Penge cancellation.",
    modelUnavailable: "The answer model is not available for this account. Try again later.",
    authExpired: "Your sign-in expired. Sign in again to continue.",
    authUnverified: "Your sign-in could not be verified. Sign in again to continue.",
    rateLimit: "Let any active answers finish, or wait a moment before retrying.",
    toolTimeout: "The evidence lookup timed out before the answer completed.",
    couldNotStart: "The Ask Penge service could not start this answer.",
  },
} as const;

export default ask;
