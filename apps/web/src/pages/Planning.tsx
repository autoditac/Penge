/** Planning: synthetic preview of the MCP-backed planning surface.
 *
 * Cards mirror the `answer_planning_question` MCP tool. The data here is the
 * labelled synthetic preview from `reporting.ts` until the AI review layer
 * (#210) wires live MCP calls through the Copilot SDK boundary.
 */

import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";

import { PageHeader, Panel, Pill } from "../components/primitives";
import type { Tone } from "../components/primitives";
import { demoDashboard, riskCountBySeverity } from "../reporting";
import type { PlanningQuestion, Risk } from "../reporting";

const questionTone: Record<PlanningQuestion["status"], Tone> = {
  ready: "good",
  watch: "watch",
  info: "info",
};

const questionLabel: Record<PlanningQuestion["status"], string> = {
  ready: "Looks good",
  watch: "Keep an eye on it",
  info: "Good to know",
};

const riskTone: Record<Risk["severity"], Tone> = {
  info: "info",
  warning: "watch",
  critical: "critical",
};

const riskLabel: Record<Risk["severity"], string> = {
  info: "Good to know",
  warning: "Needs attention",
  critical: "Act now",
};

export function PlanningPage(): React.JSX.Element {
  const warningCount = riskCountBySeverity(demoDashboard.risks, "warning");

  return (
    <>
      <PageHeader
        title="Planning"
        description="Our own reports always come first. The assistant only explains what they show and never makes up numbers."
        badge={<Pill tone="info">Example data — not our real numbers yet</Pill>}
      />
      <Panel
        eyebrow="Answered from our own numbers"
        title="Big questions about our future"
        actions={<Pill tone="good">Works with the assistant</Pill>}
      >
        <Typography color="text.secondary" sx={{ mb: 2 }}>
          Each card answers one big question about our plan. Later, the assistant will answer the
          same questions in plain words. We will always see what it assumed, what could go wrong and
          where the numbers come from.
        </Typography>
        {demoDashboard.planningQuestions.map((question) => (
          <QuestionCard key={question.id} question={question} />
        ))}
      </Panel>
      <Panel
        eyebrow="Things that could change our plan"
        title="Check these before we decide"
        actions={
          <Pill tone="watch">
            {warningCount} {warningCount === 1 ? "needs" : "need"} attention
          </Pill>
        }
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
  return (
    <Box
      sx={{
        py: 1.25,
        borderBottom: "1px solid",
        borderColor: "divider",
      }}
    >
      <Pill tone={questionTone[question.status]}>{questionLabel[question.status]}</Pill>
      <Typography component="h3" sx={{ fontSize: "1rem", fontWeight: 700, mt: 1, mb: 0.5 }}>
        {question.question}
      </Typography>
      <Typography color="text.secondary" sx={{ fontSize: "0.9rem", mb: 0.75 }}>
        {question.summary}
      </Typography>
      <Typography component="small" color="text.secondary" sx={{ fontSize: "0.78rem" }}>
        Based on {question.evidenceCount} {question.evidenceCount === 1 ? "source" : "sources"}
      </Typography>
    </Box>
  );
}

function RiskItem({ risk }: { readonly risk: Risk }): React.JSX.Element {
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
      <Pill tone={riskTone[risk.severity]}>{riskLabel[risk.severity]}</Pill>
      <Typography component="h3" sx={{ fontSize: "1rem", fontWeight: 700 }}>
        {risk.title}
      </Typography>
      <Typography color="text.secondary" sx={{ fontSize: "0.9rem" }}>
        {risk.nextAction}
      </Typography>
      <Typography component="small" color="text.secondary" sx={{ fontSize: "0.78rem" }}>
        Reference: {risk.code}
      </Typography>
    </Box>
  );
}
