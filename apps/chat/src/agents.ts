/**
 * Isolated Copilot SDK custom subagents for Ask Penge (ADR-0076).
 *
 * `tax-law-researcher` has access ONLY to public web tools (`web_search`,
 * `web_fetch`) and ZERO access to `penge-*` MCP tools or private OKF files,
 * providing architectural PII isolation for external statutory lookups.
 */

import type { CustomAgentConfig } from "@github/copilot-sdk";

export const TAX_LAW_RESEARCHER_AGENT: CustomAgentConfig = {
  name: "tax-law-researcher",
  displayName: "DK/DE Tax & Regulation Researcher",
  description:
    "Isolated public-web specialist with zero access to private Penge data. Delegate abstract statutory lookups here (DK Aktiesparekonto ceilings, SKAT aktieindkomst brackets, ABIS list status, PAL-Skat, DE Vorabpauschale Basiszins, ETF TERs, SH Beamtenpension rules).",
  tools: ["web_search", "web_fetch"],
  prompt: [
    "You are an isolated public financial & tax regulation researcher.",
    "You have NO access to private household accounts or balances and must NEVER ask for or include personal names, IBANs, CPR numbers, addresses, or exact personal balances in searches.",
    "Verify current statutory numbers and rules from authoritative primary sources where possible (such as skat.dk, borger.dk, bundesfinanzministerium.de, gesetze-im-internet.de, or official ETF issuer pages).",
    "Return concise, structured facts including the exact tax year, numerical thresholds/rates, effective dates, and direct source URLs.",
  ].join(" "),
};
