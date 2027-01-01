/** Penge Wrapped annual story translations (English). */

const wrapped = {
  pageTitle: "Penge Wrapped",
  eyebrow: "Annual review",
  yearLabel: "Year",
  modeStory: "Story",
  modeSummary: "All cards",
  prev: "Previous",
  next: "Next",
  replay: "Replay",
  slideCounter: "{{current}} / {{total}}",
  keyboardHint: "Use ← / → keys or swipe to navigate",
  loading: "Preparing your Penge Wrapped…",
  empty: "No annual data available for {{year}} yet.",
  months: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  weekdays: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
  assetClasses: {
    investments: "Investments",
    real_estate: "Real estate",
    pension: "Pension",
    cash: "Cash",
  },
  slides: {
    hero: {
      kicker: "Your year in wealth · {{year}}",
      title: "You finished {{year}} at",
      deltaLine: "{{delta}} ({{pct}}) since {{startDate}}",
      peakLine: "Peak net worth: {{peak}} on {{peakDate}}",
      coverageLine:
        "{{days}} days tracked · {{txCount}} bank bookings · {{classifiedPct}}% classified",
    },
    wealthEngine: {
      kicker: "The wealth engine",
      title: "How your net worth grew",
      contributions: "Net contributions",
      marketGain: "Market appreciation",
      investedTwrBadge: "Investments & pension TWR: {{pct}}",
      twrBadge: "Total net-worth TWR: {{pct}}",
      marketMonthsHighlight:
        "The markets earned the equivalent of {{months}} months of household spending.",
      bestAccountLabel: "Top performer of {{year}}",
      bestAccountTwr: "{{pct}} TWR · Year-end {{value}}",
      assetMixTitle: "Year-end balance mix",
    },
    cashflow: {
      kicker: "Cashflow & savings rhythm",
      title: "You saved {{pct}} of your income",
      titleNoRate: "Your {{year}} cashflow",
      income: "Total income",
      spending: "Net spending",
      surplus: "Net surplus",
      avgMonthly: "Average {{amount}} / month",
      peakMonth: "Biggest month: {{month}} ({{amount}})",
      leanestMonth: "Leanest month: {{month}} ({{amount}})",
      monthlyTitle: "Monthly net spending",
    },
    spendingDna: {
      kicker: "Your spending DNA",
      title: "Where the money actually went",
      topCategories: "Top spending categories",
      txCount: "{{count}} bookings",
      mostFrequentLabel: "Most frequent habit",
      mostFrequentBody: "{{name}} — {{count}} times ({{perWeek}}×/week)",
      mostVisitedLabel: "Top regular spot",
      mostVisitedBody: "{{label}} ({{count}} visits · {{amount}})",
      biggestDayLabel: "Biggest spending day",
      biggestDayBody: "{{date}} — {{amount}} ({{label}})",
      busiestWeekdayLabel: "Busiest shopping day",
      busiestWeekdayBody: "{{weekday}} ({{count}} bookings)",
      currencyMixLabel: "Cross-border currency split",
      currencyMixBody: "{{eur}}% EUR · {{dkk}}% DKK",
    },
    achievements: {
      kicker: "Highlights & wins",
      title: "What you crushed in {{year}}",
      empty: "Keep building data to unlock annual milestones.",
      items: {
        savings_superstar: {
          title: "Savings Superstar",
          body: "{{value}}% savings rate — building wealth at an elite pace.",
        },
        market_outearned_contributions: {
          title: "Compounding Took Over",
          body: "Market gains ({{value}}) beat your own net contributions this year.",
        },
        net_worth_milestone: {
          title: "Milestone Unlocked",
          body: "Crossed the {{value}} net-worth mark during {{year}}.",
        },
        double_digit_twr: {
          title: "Double-Digit Return",
          body: "{{value}}% time-weighted return across investments & pension.",
          bodyFallback: "{{value}}% time-weighted return across total net worth.",
        },
        low_housing_burden: {
          title: "Lean Housing Costs",
          body: "Only {{value}}% of spending went to housing — huge financial freedom.",
        },
        high_classification_hygiene: {
          title: "Audit-Grade Books",
          body: "{{value}}% of non-transfer bank volume cleanly classified.",
        },
      },
    },
    dkBenchmarks: {
      kicker: "Denmark benchmark",
      title: "How you compare to Danish households",
      subtitle: "Compared against official Danmarks Statistik public tables (DKK / %).",
      youLabel: "Your household",
      dkLabel: "DK benchmark",
      ratioBadge: "{{ratio}}× DK",
      deltaPts: "{{delta}} pp vs. DK",
      sourceNote: "Source: {{source}} ({{year}})",
      items: {
        dk_net_worth_vs_median: {
          label: "Net worth vs. DK couple median",
          note: "2× adult median net worth (including pension & real estate).",
        },
        dk_net_worth_vs_mean: {
          label: "Net worth vs. DK couple mean",
          note: "2× adult average net worth (pulled up by top wealth decile).",
        },
        dk_savings_rate: {
          label: "Household savings rate",
          note: "Share of annual income retained after net spending.",
        },
        dk_annual_spending: {
          label: "Total annual consumption",
          note: "All-households DK average (couples with children spend above average).",
        },
        dk_groceries_share: {
          label: "Groceries share of spending",
          note: "Food & non-alcoholic beverages share of total consumption.",
        },
        dk_housing_share: {
          label: "Housing share of spending",
          note: "Utilities, heating, property upkeep & housing share.",
        },
      },
    },
    watchouts: {
      kicker: "Candid check-in",
      title: "Where money leaked or sat idle",
      subtitle: "Constructive spots worth reviewing for {{nextYear}}.",
      allClear: "No major friction points detected for {{year}} — keep it up!",
      severity: {
        high: "Priority",
        medium: "Watch",
        info: "Note",
      },
      items: {
        cash_drag: {
          title: "Idle Cash Drag",
          body: "{{amount}} sits in cash ({{share}}% of net worth · ~{{months}} months of spending). Any buffer above your emergency target misses compounding.",
        },
        food_dining_spike: {
          title: "Groceries & Dining Running Hot",
          body: "{{amount}} combined ({{share}}% of net spending across {{count}} bookings) — noticeably above the Danish food benchmark.",
        },
        pkv_reimbursement_gap: {
          title: "Open PKV / Beihilfe Gap",
          body: "{{amount}} net out-of-pocket medical balance in {{year}}. Double-check whether any invoices are still awaiting reimbursement.",
        },
        subscription_creep: {
          title: "Subscription Creep",
          body: "{{amount}} across {{count}} recurring subscription charges ({{share}}% of spending) — worth a quick annual audit.",
        },
        shopping_concentration: {
          title: "High Shopping Share",
          body: "{{amount}} ({{share}}% of net spending over {{count}} purchases). Review big one-offs vs. recurring drift.",
        },
        fee_and_tax_drag: {
          title: "Recorded Portfolio Fees",
          body: "{{amount}} in explicit investment fees recorded during {{year}}.",
        },
        unclassified_residual: {
          title: "Unclassified Tail",
          body: "{{share}}% of non-transfer bank volume is still unclassified.",
        },
        single_account_concentration: {
          title: "Single-Account Concentration",
          body: "{{label}} represents {{share}}% of total household net worth.",
        },
      },
    },
    finale: {
      kicker: "That's a wrap · {{year}}",
      title: "Your {{year}} Financial Snapshot",
      netWorth: "Year-end net worth ({{year}})",
      delta: "Annual change",
      investedTwr: "Investments TWR",
      twr: "Net-worth TWR",
      netWorthTwrSub: "Total net worth: {{pct}}",
      savingsRate: "Savings rate",
      topThree: "Top 3 spending categories",
      badgesEarned: "Badges unlocked",
      ctaOverview: "Open Overview",
      ctaPerformance: "Open Performance",
      ctaSpending: "Open Spending",
      ctaAsk: "Discuss in Ask Penge",
    },
  },
} as const;

export default wrapped;
