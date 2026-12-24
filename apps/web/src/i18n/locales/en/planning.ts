/** Planning page and its synthetic example dashboard. */
const planning = {
  title: "Planning",
  description:
    "Our own reports always come first. The assistant only explains what they show and never makes up numbers.",
  exampleBadge: "Example data — not our real numbers yet",
  questions: {
    eyebrow: "Answered from our own numbers",
    title: "Big questions about our future",
    assistant: "Works with the assistant",
    intro:
      "Each card answers one big question about our plan. Later, the assistant will answer the same questions in plain words. We will always see what it assumed, what could go wrong and where the numbers come from.",
    basedOn_one: "Based on {{count}} source",
    basedOn_other: "Based on {{count}} sources",
  },
  risks: {
    eyebrow: "Things that could change our plan",
    title: "Check these before we decide",
    attention_one: "{{count}} needs attention",
    attention_other: "{{count}} need attention",
    reference: "Reference: {{code}}",
  },
  status: {
    ready: "Looks good",
    watch: "Keep an eye on it",
    info: "Good to know",
    warning: "Needs attention",
    critical: "Act now",
  },
  units: {
    // English has always said "months", even for a single month.
    months_one: "{{count}} months",
    months_other: "{{count}} months",
    percent: "{{value}}%",
  },
  demo: {
    householdLabel: "Synthetic DK/DE household",
    metrics: {
      netWorth: { label: "Net worth", delta: "+4.8% year to date" },
      liquidityRunway: { label: "Liquidity runway", delta: "Bridge phase funded" },
      fireReadiness: { label: "FIRE readiness", delta: "Watch tax drag" },
      retireYear: { label: "Median FI year", delta: "Synthetic scenario pack" },
    },
    risks: {
      dkLagerTaxDrag: {
        title:
          "Lagerbeskatning (Danish yearly tax on fund gains, even unsold) can leave us less cash to spend in weak years.",
        nextAction:
          "Before changing how much we pay in, compare our ASK (share savings account) with frie midler (normal investment account).",
      },
      deVorabpauschaleReview: {
        title:
          "Our Vorabpauschale (German yearly advance tax on funds) figures need checking against official sources every year.",
        nextAction:
          "Before we close the tax year, update the Basiszins (Germany's yearly base rate) and Teilfreistellung (the tax-free share of fund income).",
      },
    },
    questions: {
      canWeRetire: {
        question: "Can we stop working when we planned?",
        summary:
          "Our base plan works, as long as we keep the savings for the years before our pensions start set aside.",
      },
      whatBreaksFirst: {
        question: "What goes wrong first if things go badly?",
        summary:
          "If our investments grow less than expected, the savings for the years before our pensions start run out first.",
      },
      howDoTaxesAffectPlan: {
        question: "How do Danish and German taxes change our plan?",
        summary:
          "Taxes slow our growth in two places: whether we invest through our ASK (Danish share savings account) or frie midler (normal investment account), and how Germany taxes our funds.",
      },
    },
  },
} as const;

export default planning;
