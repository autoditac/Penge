/**
 * Deterministic Copilot SDK session hooks for privacy and financial answer quality.
 *
 * See ADR-0076:
 *   - `onPreToolUse`: enforces PII and URL guards on `web_search` / `web_fetch`
 *     before execution so personal identifiers cannot leak in search queries or URLs.
 *   - `onPostToolUse`: adds a concise grounding reminder for Penge MCP data outputs.
 */

import type { SessionHooks } from "@github/copilot-sdk";

import type { ChatConfig } from "./config.js";
import { isAllowedCopilotWebTool, isAllowedPublicWebUrl } from "./webGuard.js";

const IBAN_PATTERN =
  /\b[A-Z]{2}\d{2}(?:[A-Z0-9]{11,30}|(?:[ -][A-Z0-9]{4}){2,7}[ -][A-Z0-9]{1,4})\b/i;
const DK_CPR_PATTERN = /\b(?:0[1-9]|[12]\d|3[01])(?:0[1-9]|1[0-2])\d{2}-\d{4}\b/;
const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const LONG_DIGITS_PATTERN = /\b\d{8,}\b/;
const ISIN_PATTERN = /\b[A-Z]{2}[A-Z0-9]{10}\b/g;

export interface PiiInspectionResult {
  readonly sensitive: boolean;
  readonly reason?: string;
}

/**
 * Checks whether a web query or URL string contains likely personal identifiers
 * (IBAN, Danish CPR, email address, or 8+ digit account/policy numbers), while
 * allowing legitimate public security ISINs such as `IE00BJ5JNY98`.
 */
export function inspectWebInputForPii(value: string): PiiInspectionResult {
  if (IBAN_PATTERN.test(value)) {
    return { sensitive: true, reason: "IBAN detected in web lookup input" };
  }
  if (DK_CPR_PATTERN.test(value)) {
    return { sensitive: true, reason: "Danish CPR number detected in web lookup input" };
  }
  if (EMAIL_PATTERN.test(value)) {
    return { sensitive: true, reason: "email address detected in web lookup input" };
  }
  const withoutIsins = value.replace(ISIN_PATTERN, "");
  if (LONG_DIGITS_PATTERN.test(withoutIsins)) {
    return {
      sensitive: true,
      reason: "long numeric identifier (8+ digits) detected in web lookup input",
    };
  }
  return { sensitive: false };
}

function collectStrings(
  value: unknown,
  path: string,
  out: Array<{ key: string; text: string }>,
  depth = 0,
): void {
  if (depth > 6 || out.length >= 64) return;
  if (typeof value === "string") {
    out.push({ key: path, text: value });
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStrings(item, path, out, depth + 1);
    }
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      collectStrings(v, k.toLowerCase(), out, depth + 1);
    }
  }
}

export function buildSessionHooks(config: ChatConfig): SessionHooks {
  return {
    onPreToolUse: (input) => {
      if (!isAllowedCopilotWebTool(input.toolName)) {
        return;
      }
      const strings: Array<{ key: string; text: string }> = [];
      collectStrings(input.toolArgs, "", strings);
      for (const entry of strings) {
        if (
          entry.key === "url" ||
          entry.text.startsWith("http://") ||
          entry.text.startsWith("https://")
        ) {
          const verdict = isAllowedPublicWebUrl(entry.text, config.publicAppOrigin);
          if (!verdict.allowed) {
            return {
              permissionDecision: "deny",
              permissionDecisionReason: `Blocked web lookup URL: ${verdict.reason}`,
            };
          }
        }
        const pii = inspectWebInputForPii(entry.text);
        if (pii.sensitive) {
          return {
            permissionDecision: "deny",
            permissionDecisionReason: `Blocked web lookup for privacy: ${pii.reason}`,
          };
        }
      }
      return { permissionDecision: "allow" };
    },
    onPostToolUse: (input) => {
      if (
        input.toolName.startsWith("penge-query_") ||
        input.toolName === "penge-get_source_coverage"
      ) {
        return {
          additionalContext:
            "Keep exact as_of dates, state any partial/stale coverage explicitly, and report monetary amounts in both EUR and DKK.",
        };
      }
      return;
    },
  };
}
