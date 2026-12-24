/** Planning: synthetic preview of the MCP-backed planning surface.
 *
 * Cards mirror the `answer_planning_question` MCP tool. The data here is the
 * labelled synthetic preview from `reporting.ts` until the AI review layer
 * (#210) wires live MCP calls through the Copilot SDK boundary.
 */

import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import { useTranslation } from "react-i18next";

import { PageHeader, Panel, Pill } from "../components/primitives";
import type { Tone } from "../components/primitives";
import { demoDashboard, riskCountBySeverity } from "../reporting";
import type { PlanningQuestion, Risk } from "../reporting";

const questionTone: Record<PlanningQuestion["status"], Tone> = {
  ready: "good",
  watch: "watch",
  info: "info",
};

const questionLabel = {
  ready: "status.ready",
  watch: "status.watch",
  info: "status.info",
} as const satisfies Record<PlanningQuestion["status"], string>;

const riskTone: Record<Risk["severity"], Tone> = {
  info: "info",
  warning: "watch",
  critical: "critical",
};

const riskLabel = {
  info: "status.info",
  warning: "status.warning",
  critical: "status.critical",
} as const satisfies Record<Risk["severity"], string>;

export function PlanningPage(): React.JSX.Element {
  const { t } = useTranslation("planning");
  const warningCount = riskCountBySeverity(demoDashboard.risks, "warning");

  return (
    <>
      <PageHeader
        title={t("title")}
        description={t("description")}
        badge={<Pill tone="info">{t("exampleBadge")}</Pill>}
      />
      <Panel
        eyebrow={t("questions.eyebrow")}
        title={t("questions.title")}
        actions={<Pill tone="good">{t("questions.assistant")}</Pill>}
      >
        <Typography color="text.secondary" sx={{ mb: 2 }}>
          {t("questions.intro")}
        </Typography>
        {demoDashboard.planningQuestions.map((question) => (
          <QuestionCard key={question.id} question={question} />
        ))}
      </Panel>
      <Panel
        eyebrow={t("risks.eyebrow")}
        title={t("risks.title")}
        actions={<Pill tone="watch">{t("risks.attention", { count: warningCount })}</Pill>}
      >
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.25 }}>
          {demoDashboard.risks.map((risk) => (
            <RiskItem key={risk.code} risk={risk} />
          ))}
        </Box>
      </Panel>
    </>
  );
}

function QuestionCard({ question }: { readonly question: PlanningQuestion }): React.JSX.Element {
  const { t } = useTranslation("planning");
  return (
    <Box
      sx={{
        py: 1.25,
        borderBottom: "1px solid",
        borderColor: "divider",
      }}
    >
      <Pill tone={questionTone[question.status]}>{t(questionLabel[question.status])}</Pill>
      <Typography component="h3" sx={{ fontSize: "1rem", fontWeight: 700, mt: 1, mb: 0.5 }}>
        {question.question}
      </Typography>
      <Typography color="text.secondary" sx={{ fontSize: "0.9rem", mb: 0.75 }}>
        {question.summary}
      </Typography>
      <Typography component="small" color="text.secondary" sx={{ fontSize: "0.78rem" }}>
        {t("questions.basedOn", { count: question.evidenceCount })}
      </Typography>
    </Box>
  );
}

function RiskItem({ risk }: { readonly risk: Risk }): React.JSX.Element {
  const { t } = useTranslation("planning");
  return (
    <Box
      sx={{
        py: 1.25,
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-start",
        gap: 0.5,
        borderBottom: "1px solid",
        borderColor: "divider",
      }}
    >
      <Pill tone={riskTone[risk.severity]}>{t(riskLabel[risk.severity])}</Pill>
      <Typography component="h3" sx={{ fontSize: "1rem", fontWeight: 700 }}>
        {risk.title}
      </Typography>
      <Typography color="text.secondary" sx={{ fontSize: "0.9rem" }}>
        {risk.nextAction}
      </Typography>
      <Typography component="small" color="text.secondary" sx={{ fontSize: "0.78rem" }}>
        {t("risks.reference", { code: risk.code })}
      </Typography>
    </Box>
  );
}
