import { i18n } from "./i18n";
import { numberFormat } from "./i18n/format";

export type Currency = "DKK" | "EUR";

export type MetricTone = "good" | "watch" | "critical" | "info";

export type DashboardMetric = {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly unit: Currency | "months" | "percent" | "year";
  readonly deltaLabel: string;
  readonly tone: MetricTone;
  readonly evidence: string;
};

export type TimelinePoint = {
  readonly year: number;
  readonly netWorthDkk: number;
  readonly liquidDkk: number;
  readonly pensionDkk: number;
};

export type Risk = {
  readonly code: string;
  readonly severity: "info" | "warning" | "critical";
  readonly title: string;
  readonly nextAction: string;
};

export type PlanningQuestion = {
  readonly id:
    | "can_we_retire"
    | "what_breaks_first"
    | "how_do_taxes_affect_plan"
    | "which_assumptions_matter"
    | "which_scenarios_should_we_test";
  readonly question: string;
  readonly status: "ready" | "watch" | "info";
  readonly summary: string;
  readonly evidenceCount: number;
};

export type DashboardData = {
  readonly generatedAt: string;
  readonly householdLabel: string;
  readonly metrics: readonly DashboardMetric[];
  readonly timeline: readonly TimelinePoint[];
  readonly risks: readonly Risk[];
  readonly planningQuestions: readonly PlanningQuestion[];
};

// Display text is read through getters so the synthetic example follows the active UI language.
export const demoDashboard: DashboardData = {
  generatedAt: "2026-05-17T18:00:00.000Z",
  get householdLabel() {
    return i18n.t("planning:demo.householdLabel");
  },
  metrics: [
    {
      id: "net-worth",
      get label() {
        return i18n.t("planning:demo.metrics.netWorth.label");
      },
      value: 8_740_000,
      unit: "DKK",
      get deltaLabel() {
        return i18n.t("planning:demo.metrics.netWorth.delta");
      },
      tone: "good",
      evidence: "analytics_marts.mart_net_worth_daily",
    },
    {
      id: "liquidity-runway",
      get label() {
        return i18n.t("planning:demo.metrics.liquidityRunway.label");
      },
      value: 54,
      unit: "months",
      get deltaLabel() {
        return i18n.t("planning:demo.metrics.liquidityRunway.delta");
      },
      tone: "good",
      evidence: "penge.sim.balance_sheet",
    },
    {
      id: "fire-readiness",
      get label() {
        return i18n.t("planning:demo.metrics.fireReadiness.label");
      },
      value: 82,
      unit: "percent",
      get deltaLabel() {
        return i18n.t("planning:demo.metrics.fireReadiness.delta");
      },
      tone: "watch",
      evidence: "penge.sim.readiness",
    },
    {
      id: "retire-year",
      get label() {
        return i18n.t("planning:demo.metrics.retireYear.label");
      },
      value: 2034,
      unit: "year",
      get deltaLabel() {
        return i18n.t("planning:demo.metrics.retireYear.delta");
      },
      tone: "info",
      evidence: "penge.sim.household_scenarios",
    },
  ],
  timeline: [
    { year: 2026, netWorthDkk: 8_740_000, liquidDkk: 1_450_000, pensionDkk: 4_300_000 },
    { year: 2027, netWorthDkk: 9_180_000, liquidDkk: 1_610_000, pensionDkk: 4_610_000 },
    { year: 2028, netWorthDkk: 9_710_000, liquidDkk: 1_760_000, pensionDkk: 4_980_000 },
    { year: 2029, netWorthDkk: 10_260_000, liquidDkk: 1_880_000, pensionDkk: 5_360_000 },
    { year: 2030, netWorthDkk: 10_880_000, liquidDkk: 2_020_000, pensionDkk: 5_790_000 },
    { year: 2031, netWorthDkk: 11_470_000, liquidDkk: 2_180_000, pensionDkk: 6_210_000 },
  ],
  risks: [
    {
      code: "dk-lager-tax-drag",
      severity: "warning",
      get title() {
        return i18n.t("planning:demo.risks.dkLagerTaxDrag.title");
      },
      get nextAction() {
        return i18n.t("planning:demo.risks.dkLagerTaxDrag.nextAction");
      },
    },
    {
      code: "de-vorabpauschale-review",
      severity: "info",
      get title() {
        return i18n.t("planning:demo.risks.deVorabpauschaleReview.title");
      },
      get nextAction() {
        return i18n.t("planning:demo.risks.deVorabpauschaleReview.nextAction");
      },
    },
  ],
  planningQuestions: [
    {
      id: "can_we_retire",
      get question() {
        return i18n.t("planning:demo.questions.canWeRetire.question");
      },
      status: "ready",
      get summary() {
        return i18n.t("planning:demo.questions.canWeRetire.summary");
      },
      evidenceCount: 4,
    },
    {
      id: "what_breaks_first",
      get question() {
        return i18n.t("planning:demo.questions.whatBreaksFirst.question");
      },
      status: "watch",
      get summary() {
        return i18n.t("planning:demo.questions.whatBreaksFirst.summary");
      },
      evidenceCount: 5,
    },
    {
      id: "how_do_taxes_affect_plan",
      get question() {
        return i18n.t("planning:demo.questions.howDoTaxesAffectPlan.question");
      },
      status: "watch",
      get summary() {
        return i18n.t("planning:demo.questions.howDoTaxesAffectPlan.summary");
      },
      evidenceCount: 6,
    },
  ],
};

export function formatMetricValue(metric: DashboardMetric): string {
  const roundedValue = Math.round(metric.value);
  switch (metric.unit) {
    case "DKK":
    case "EUR":
      return `${numberFormat().format(roundedValue)} ${metric.unit}`;
    case "months":
      return i18n.t("planning:units.months", { count: roundedValue });
    case "percent":
      return i18n.t("planning:units.percent", { value: numberFormat().format(roundedValue) });
    case "year":
      return `${roundedValue}`;
  }
}

export function liquidityShare(point: TimelinePoint): number {
  if (point.netWorthDkk <= 0) {
    return 0;
  }
  return point.liquidDkk / point.netWorthDkk;
}

export function riskCountBySeverity(risks: readonly Risk[], severity: Risk["severity"]): number {
  return risks.filter((risk) => risk.severity === severity).length;
}

export function buildMcpQuestionPayload(questions: readonly PlanningQuestion[]): {
  readonly plan_id: "synthetic_household";
  readonly questions: readonly PlanningQuestion["id"][];
} {
  return {
    plan_id: "synthetic_household",
    questions: questions.map((question) => question.id),
  };
}
