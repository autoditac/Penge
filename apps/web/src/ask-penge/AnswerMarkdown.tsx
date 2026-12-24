/** Safe Markdown rendering for assistant answers (ADR-0065).
 *
 * Model output is untrusted. `react-markdown` builds React elements from the
 * Markdown syntax tree and never parses raw HTML, so `<script>` or inline
 * handlers are shown as text. On top of that:
 *
 * - only an explicit element allowlist is rendered;
 * - images are never fetched (a remote image URL is a data-exfiltration
 *   channel), only their alt text is kept;
 * - links must be absolute http(s) or mailto URLs and open without a referrer.
 */

import { memo } from "react";
import { useTranslation } from "react-i18next";
import ReactMarkdown from "react-markdown";
import type { Components, Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import Box from "@mui/material/Box";

import { i18n } from "../i18n";
import { remarkAlignNumericColumns } from "./markdownTables";

const ALLOWED_ELEMENTS = [
  "p",
  "br",
  "strong",
  "em",
  "del",
  "code",
  "pre",
  "ul",
  "ol",
  "li",
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "a",
  "img",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "hr",
  "input",
] as const;

const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

function isSafeLink(href: string | undefined): href is string {
  if (href === undefined) {
    return false;
  }
  try {
    return SAFE_LINK_PROTOCOLS.has(new URL(href).protocol);
  } catch {
    return false;
  }
}

// Answers sit under the page's h1 and the turn labels, so they start at h3.
const headingTag = { h1: "h3", h2: "h3", h3: "h4", h4: "h5", h5: "h6", h6: "h6" } as const;

function heading(level: keyof typeof headingTag): NonNullable<Components[typeof level]> {
  const tag = headingTag[level];
  return function Heading({ node: _node, children }) {
    return <Box component={tag}>{children}</Box>;
  };
}

const components: Components = {
  a({ node: _node, href, children }) {
    if (!isSafeLink(href)) {
      return <span>{children}</span>;
    }
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        referrerPolicy="no-referrer"
      >
        {children}
      </a>
    );
  },
  img({ node: _node, alt }) {
    return alt ? <span>{alt}</span> : null;
  },
  // Wide tables and code scroll sideways. A focusable, named group lets keyboard
  // users scroll them in browsers (such as Safari) that do not focus scroll
  // containers by default. A group rather than a region, so answers with many
  // tables do not flood the landmark list.
  table({ node: _node, children }) {
    return (
      <Box
        className="answerTable answerScroll"
        tabIndex={0}
        role="group"
        aria-label={i18n.t("ask:markdown.table")}
      >
        <table>{children}</table>
      </Box>
    );
  },
  pre({ node: _node, children }) {
    return (
      <Box
        component="pre"
        className="answerScroll"
        tabIndex={0}
        role="group"
        aria-label={i18n.t("ask:markdown.code")}
      >
        {children}
      </Box>
    );
  },
  th({ node: _node, style, children }) {
    return (
      <th style={style} data-align={style?.textAlign}>
        {children}
      </th>
    );
  },
  td({ node: _node, style, children }) {
    return (
      <td style={style} data-align={style?.textAlign}>
        {children}
      </td>
    );
  },
  h1: heading("h1"),
  h2: heading("h2"),
  h3: heading("h3"),
  h4: heading("h4"),
  h5: heading("h5"),
  h6: heading("h6"),
};

const markdownOptions = {
  allowedElements: ALLOWED_ELEMENTS,
  unwrapDisallowed: true,
  components,
  // `~` is routinely used as "approximately" in amounts; only `~~x~~` strikes through.
  remarkPlugins: [[remarkGfm, { singleTilde: false }], remarkAlignNumericColumns],
} satisfies Options;

export const AnswerMarkdown = memo(function AnswerMarkdown({
  text,
}: {
  readonly text: string;
}): React.JSX.Element {
  // Subscribes the memoised answer to language changes so the table/code labels re-render.
  useTranslation("ask");
  return (
    <Box
      className="answerMarkdown"
      sx={{
        minWidth: 0,
        overflowWrap: "anywhere",
        fontSize: "0.9375rem",
        lineHeight: 1.6,
        // Block spacing comes from siblings only, so no first/last-child rules are needed.
        "& :where(p, ul, ol, blockquote, pre, hr, h3, h4, h5, h6, .answerTable)": { m: 0 },
        "& > * + *": { mt: 1.5 },
        "& > * + h3, & > * + h4, & > * + h5, & > * + h6": { mt: 2.5 },
        "& > h3 + *, & > h4 + *, & > h5 + *, & > h6 + *": { mt: 1 },
        "& h3, & h4, & h5, & h6": { fontSize: "0.9375rem", fontWeight: 650, lineHeight: 1.4 },
        "& h3": { fontSize: "1.0625rem", fontWeight: 600 },
        "& ul, & ol": { pl: 3 },
        "& li + li": { mt: 0.5 },
        "& li > * + *": { mt: 0.5 },
        "& blockquote": {
          pl: 1.5,
          borderLeft: "2px solid",
          borderColor: "divider",
          color: "text.secondary",
        },
        "& hr": { border: 0, borderTop: "1px solid", borderColor: "divider" },
        "& a": { color: "text.primary", textDecorationThickness: "1px", textUnderlineOffset: 2 },
        "& pre": {
          p: 1.5,
          overflowX: "auto",
          bgcolor: "background.default",
          border: "1px solid",
          borderColor: "divider",
          borderRadius: "3px",
          fontSize: "0.8125rem",
          lineHeight: 1.5,
        },
        "& pre code": { p: 0, border: 0, bgcolor: "transparent", fontSize: "inherit" },
        "& .answerTable": { overflowX: "auto", WebkitOverflowScrolling: "touch" },
        "& table": {
          borderCollapse: "collapse",
          width: "max-content",
          minWidth: "min(100%, 24rem)",
          maxWidth: "none",
          fontVariantNumeric: "tabular-nums",
        },
        "& th, & td": {
          px: 1.5,
          py: 0.75,
          textAlign: "left",
          verticalAlign: "top",
          borderBottom: "1px solid",
          borderColor: "divider",
          overflowWrap: "normal",
        },
        "& th": { color: "text.secondary", fontSize: "0.8125rem", fontWeight: 500 },
        "& th:first-of-type, & td:first-of-type": { pl: 0 },
        "& [data-align='right']": { whiteSpace: "nowrap" },
      }}
    >
      <ReactMarkdown {...markdownOptions}>{text}</ReactMarkdown>
    </Box>
  );
});
