# 0067 — Render Ask Penge answers as Markdown with react-markdown

- **Status:** Proposed
- **Date:** 2026-12-23
- **Deciders:** @autoditac
- **Tags:** web, security, chat

## Context and Problem Statement

Ask Penge streams model answers to the browser. Models answer in Markdown:
`**bold**`, lists, backtick code and pipe tables. The first workbench showed
the text verbatim, so answers contained literal asterisks and unreadable pipe
tables. A modern chat interface has to render that Markdown.

The answer text is untrusted model output derived from household data and
possibly from document content. Rendering it must not open an injection or
exfiltration channel: raw HTML, script, inline event handlers, `javascript:`
links and remote images (a data-leak beacon) are all unacceptable in a security
boundary that otherwise forbids arbitrary egress.

Adding a rendering library is a new dependency and needs a decision.

## Decision Drivers

- No raw HTML, script injection or remote resource loads from model output.
- Correct GFM: tables and task lists are what the model produces for balances.
- Streaming: partial Markdown is re-rendered on every flush without breaking.
- Small, maintained, MIT-licensed, and no `dangerouslySetInnerHTML`.
- Penge amounts need tabular figures and right alignment, which the renderer
  must allow us to style.

## Considered Options

1. **`react-markdown` + `remark-gfm`** — builds React elements from a Markdown
   syntax tree; does not parse raw HTML.
2. **`marked` / `markdown-it` + a sanitizer** — string-to-HTML pipeline that
   needs `dangerouslySetInnerHTML` plus DOMPurify.
3. **In-house renderer** — a small parser for the subset the model uses.
4. **Keep plain text** — status quo.

## Decision

We chose **`react-markdown` 10.1.0 with `remark-gfm` 4.0.1**, pinned exactly,
because it renders to React elements instead of an HTML string. Untrusted text
is never interpreted as markup by the browser, so there is no sanitizer to get
wrong or bypass.

The renderer is wrapped in `apps/web/src/ask-penge/AnswerMarkdown.tsx` and is
deliberately narrow:

- raw HTML is not enabled (no `rehype-raw`); it is displayed as escaped text;
- an explicit element allowlist applies, and disallowed elements are unwrapped
  to their text;
- images are never rendered. Only the alt text is kept, because loading a remote
  image URL would leak data to a third party;
- links render only for absolute `http`, `https` and `mailto` URLs, open in a
  new tab with `rel="noopener noreferrer nofollow"` and
  `referrerPolicy="no-referrer"`; relative, protocol-relative, `javascript:`
  and `data:` links become plain text;
- headings are demoted below the page `h1`;
- GFM `singleTilde` is disabled because `~` is routinely written for
  "approximately" in amounts; only `~~text~~` strikes through;
- a small remark plugin right-aligns table columns whose body cells are all
  amounts unless the author chose an alignment, so tabular figures line up.

The Ask Penge route is loaded on demand (`router.tsx`), so the parser is not
part of the main bundle.

## Consequences

### Positive

- Answers read like a modern chat: tables, lists, emphasis and code render.
- No HTML string is ever built or injected, and the allowlist plus link and
  image rules are covered by unit and browser tests with hostile input.
- Segments split at tool calls render as separate blocks instead of one
  concatenated run.

### Negative

- A new dependency tree (about 90 transitive packages, all from the `unified`
  ecosystem; both direct dependencies are MIT licensed) to keep up to date
  through Dependabot.
- About 35 kB gzip in the Ask Penge chunk, loaded only on `/ask`. The shared
  React vendor chunk matches exact package names so `react-markdown` cannot be
  pulled into the eagerly loaded bundle by a prefix match.

### Neutral

- Only the Markdown subset in the allowlist is supported. Raw HTML in an answer
  is shown as text, which is the intended behavior.
- The backend protocol is unchanged. Markdown is a presentation concern of the
  web client; MCP tools and the chat boundary are untouched.

## Alternatives in detail

### `marked` / `markdown-it` + sanitizer

Fast and popular, but they produce an HTML string. Safety then depends on a
second library (DOMPurify) and correct configuration, and the result needs
`dangerouslySetInnerHTML`. A configuration slip is an XSS in a page that holds
financial data. Rejected.

### In-house renderer

Avoids a dependency, but GFM tables, nested lists, escaping and streaming edge
cases are exactly where hand-written parsers diverge and have security bugs.
Maintaining it would be more risk than the dependency. Rejected.

### Plain text

Does not meet the requirement of a modern chat interface and leaves tables
unreadable. Rejected.

## Links

- [ADR-0053](0053-hydrafusion-chat-security-boundary.md),
  [ADR-0055](0055-isolated-multi-user-chat-runtime.md),
  [ADR-0058](0058-local-copilot-sdk-financial-analysis.md),
  [ADR-0059](0059-self-hosted-copilot-sdk-chat-container.md)
- `apps/web/src/ask-penge/AnswerMarkdown.tsx`,
  `apps/web/src/ask-penge/markdownTables.ts`
- [Ask Penge product brief](../web/ask-penge-product-brief.md)
- [react-markdown](https://github.com/remarkjs/react-markdown) and
  [remark-gfm](https://github.com/remarkjs/remark-gfm)
