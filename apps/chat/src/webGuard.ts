/**
 * Privacy and SSRF guard for Copilot SDK built-in web tools in local owner mode.
 *
 * See ADR-0075: when enabled in single-owner local mode, only HTTPS public web
 * lookups (`web_fetch`, `web_search`) are allowed alongside allowlisted Penge
 * MCP tools. Private/local hosts, IP literals, non-HTTPS schemes, credentials,
 * sandbox bypasses, the Penge app origin itself, and obvious PII (IBAN, CPR)
 * in URLs are always rejected.
 */

export const COPILOT_WEB_TOOLS = ["web_fetch", "web_search"] as const;
export type CopilotWebToolName = (typeof COPILOT_WEB_TOOLS)[number];

/**
 * Isolated built-in Copilot SDK tools used in local mode to invoke domain
 * skills (`skill`) and the isolated web-only subagent (`task`).
 */
export const COPILOT_LOCAL_AGENT_TOOLS = ["skill", "task"] as const;
export type CopilotLocalAgentToolName = (typeof COPILOT_LOCAL_AGENT_TOOLS)[number];

/**
 * Built-in Copilot SDK tools that remain explicitly excluded even when web
 * lookup and domain skills are enabled in local mode.
 */
export const COPILOT_BLOCKED_BUILTIN_TOOLS = [
  "bash",
  "read_bash",
  "stop_bash",
  "list_bash",
  "glob",
  "grep",
  "create",
  "edit",
  "view",
  "read_agent",
  "list_agents",
  "write_agent",
  "ask_user",
  "task_complete",
  "exit_plan_mode",
  "send_inbox",
  "context_board",
] as const;

export function isAllowedLocalBuiltInTool(toolName: string, webSearchEnabled: boolean): boolean {
  if (COPILOT_LOCAL_AGENT_TOOLS.some((allowed) => allowed === toolName)) {
    return true;
  }
  return webSearchEnabled && isAllowedCopilotWebTool(toolName);
}

const INTERNAL_SUFFIXES = [
  ".local",
  ".internal",
  ".lan",
  ".localhost",
  ".home.arpa",
  ".localdomain",
  ".corp",
  ".intranet",
] as const;

const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const NUMERIC_HOST = /^(?:0x[0-9a-f]+|\d+)$/i;
const IBAN_IN_URL = /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/i;
const DK_CPR_IN_URL = /\b(?:0[1-9]|[12]\d|3[01])(?:0[1-9]|1[0-2])\d{2}-\d{4}\b/;

export function isAllowedCopilotWebTool(toolName: string): toolName is CopilotWebToolName {
  return COPILOT_WEB_TOOLS.some((allowed) => allowed === toolName);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export type PublicWebUrlVerdict =
  | { readonly allowed: true; readonly hostname: string }
  | { readonly allowed: false; readonly reason: string };

export function isAllowedPublicWebUrl(
  rawUrl: string,
  publicAppOrigin?: string,
): PublicWebUrlVerdict {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: "malformed URL" };
  }

  if (parsed.protocol !== "https:") {
    return { allowed: false, reason: "only HTTPS URLs are allowed" };
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return { allowed: false, reason: "embedded URL credentials are forbidden" };
  }

  const hostname = parsed.hostname.trim().toLowerCase().replace(/\.+$/, "");
  if (
    hostname === "" ||
    hostname === "localhost" ||
    !hostname.includes(".") ||
    hostname.includes(":") ||
    hostname.startsWith("[") ||
    IPV4_LITERAL.test(hostname) ||
    NUMERIC_HOST.test(hostname)
  ) {
    return { allowed: false, reason: "non-public or literal-IP hostname is forbidden" };
  }

  if (INTERNAL_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    return { allowed: false, reason: "private/internal domain suffix is forbidden" };
  }

  if (publicAppOrigin !== undefined) {
    try {
      const appHost = new URL(publicAppOrigin).hostname.trim().toLowerCase().replace(/\.+$/, "");
      if (appHost !== "" && (hostname === appHost || hostname.endsWith(`.${appHost}`))) {
        return { allowed: false, reason: "loopback to Penge application origin is forbidden" };
      }
    } catch {
      // Ignore unparseable publicAppOrigin here; ChatConfigSchema validates it separately.
    }
  }

  const inspectedPath = safeDecode(`${parsed.pathname}${parsed.search}${parsed.hash}`);
  if (IBAN_IN_URL.test(inspectedPath) || DK_CPR_IN_URL.test(inspectedPath)) {
    return { allowed: false, reason: "URL appears to contain personal financial identifiers" };
  }

  return { allowed: true, hostname };
}
