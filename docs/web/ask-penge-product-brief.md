# Ask Penge product truth and surface brief

## Product truth

Ask Penge is a private, evidence-first explanation surface over deterministic
Penge reports and typed MCP tools.
It is not a calculator of record, transaction editor, autonomous financial
adviser, general-purpose agent, or public chat product.
Numbers remain authoritative only when reproduced by the reporting, tax, or
simulation code that emitted the cited evidence.

The first release supports two separately authorized household actors.
Each person links that person's own GitHub account and Copilot entitlement.
Accounts, credentials, quota, sessions, and SDK storage are never shared.

Copilot Fusion is experimental and has no fallback.
When the exact `hydrafusion` model ID is unavailable to the current linked
identity, the surface is disabled and explains the external entitlement gate.
One household member's successful check never enables the other member:
entitlement is keyed to the Penge actor, linked GitHub identity, and exact
model ID.

## Surface

The route extends the incumbent AppShell and MUI theme; it does not redesign
the cockpit.
It is laid out like a modern assistant chat (the GitHub Copilot Chat and agent
panel pattern) in Penge's own styling: a single centered reading column, the
question as its own right-aligned turn, the answer as unframed prose under a
"Penge" label, and one composer pinned to the bottom of the screen.
On mobile the composer sits above the navigation bar.
Both layouts preserve EUR and DKK context and current freshness indicators.

The chat is the whole page: the transcript and the composer, with no model or
provider branding, no status line and no empty-state panel.
The page title is visually hidden; "New chat" (once a conversation exists) and
"Sign out" are quiet text actions above the transcript.
Service and sign-in states (connecting, not set up, turned off, sign-in needed
or expired, model unavailable) are one line under the composer with the single
action that unblocks them.

Each question is answered on its own: the backend receives the single
question, not the earlier turns, and the conversation is kept in the browser
only for the lifetime of the page.
The UI says so under the composer and never implies memory it does not have.

Each assistant turn may render, in stream order:

- answer text as Markdown (see below), split into separate blocks wherever the
  model called a tool, so narration before a tool call and the answer after it
  are never joined into one run of text;
- grouped, sanitized tool activity without raw arguments or raw tool JSON,
  open while a tool runs and collapsed to "Used N evidence tools" afterwards;
  protocol 1.0 carries no tool-call id, so several calls of one tool are one
  row with counts ("2 calls: 1 complete, 1 failed"), never a status per call;
  when text separates calls of one tool whose results arrived while several were
  unfinished, every block with that tool shows the counts for the whole answer
  and its summary says "results unclear" instead of placing the failure in one block;
- a "Sources" disclosure with evidence references, coverage, freshness and
  currency, summarized as "N sources" plus how many need attention;
- the completion summary, assumptions, and limitations;
- stop (in the composer), retry, reconnect, copy answer, link, unlink, and
  reauthenticate actions;
- explicit unavailable-model, disabled, rate-limit, timeout, cancellation,
  stale/missing-data, missing-FX, and interrupted-session states.

It must never render chain-of-thought, OAuth material, raw finance rows, raw
statements, arbitrary SQL, filesystem paths, or MCP diagnostics.

### Answer Markdown

Models answer in Markdown, so answers are rendered with `react-markdown` and
`remark-gfm` ([ADR-0067](../decisions/0067-ask-penge-answer-markdown.md)).
Model output is untrusted, so the renderer is deliberately narrow:

- raw HTML is never parsed; it is shown as text;
- only an explicit element allowlist renders (paragraphs, emphasis, code, lists,
  quotes, headings, links, GFM tables and task lists);
- images are never fetched, because a remote image URL leaks data to a third
  party; only the alt text is kept;
- links must be absolute `http`, `https` or `mailto` URLs and open in a new tab
  with `noopener noreferrer nofollow` and no referrer; anything else is plain text;
- headings are demoted below the page `h1`;
- a lone `~` stays literal because answers use it for "approximately".

Tables scroll horizontally inside the answer column instead of widening the
page, and a column whose cells are all amounts is right-aligned with tabular
figures unless the model chose an alignment.

## Interaction and accessibility contract

- Stream updates are buffered before announcement to avoid a noisy live region;
  the `Answer updates` log announces each answer chunk once, and chunks that
  are flushed in the same render (for example around tool calls) are announced
  together in one node rather than dropping all but the last.
- A persistent, visually hidden `Answer status` region announces each answer's
  outcome (ready, needs review, stopped, interrupted, or the error) with its
  summary, so readers who stay in the composer hear when an answer is done.
- The transcript is a labelled list of turns, one per question. Tool activity
  and sources are disclosure buttons with `aria-expanded`.
- Tables and code blocks that scroll sideways are focusable, named groups so
  keyboard users can scroll them in every browser.
- Enter sends, Shift+Enter inserts a line break, and Ctrl/Cmd+Enter also sends.
  Enter is ignored while an input method editor is composing and inserts a line
  break on touch devices.
- The send button becomes a stop button while an answer streams. A keyboard
  user on either button stays in the composer: focus moves to the replacement
  button, or to the message box when Send is disabled. The same applies after a
  suggested question, Retry or Reconnect starts a new answer. Pointer and touch
  presses leave focus alone so a touch keyboard does not open mid-answer.
  Retry and copy
  live in the turn footer, reconnect appears on an interrupted last turn.
- The transcript follows the stream only while the reader is at the bottom;
  scrolling up pauses following.
- All controls are keyboard reachable with visible focus.
- Reduced-motion preferences disable nonessential streaming animation.
- Touch targets, contrast, zoom, viewport, and virtual-keyboard behavior meet
  the repository's WCAG 2.2 AA target.

## Versioned backend contract

Issue #343 consumes a versioned event contract from issue #346.
At minimum it needs ordered delta, sanitized tool/evidence, completion,
cancellation, and typed error events plus stable session/event identifiers.
The UI must reject unknown major versions.

The landed `issue-344-v1` MCP registration contract specifies `_meta` plus 16
tools.
The separate synthetic stdio test proves the exact 17-name registration set
using the production tool factory; the SDK harness configures only the 16 model
tools and makes no live model call.
Registration does not authorize model exposure: the transaction search and
detail tools require owner acceptance of the proposed ADR-0005 amendment.
Production and complete-source claims remain blocked until that gate clears
under [ADR-0053](../decisions/0053-hydrafusion-chat-security-boundary.md)
and the selected contract is independently verified.
Only tools in the resulting policy-compliant allowlist may be model-accessible;
`_meta` remains protocol-only.
The UI may advertise complete Penge grounding only when the backend reports the
approved contract version and renders the source-coverage evidence returned by
`get_source_coverage`.

## Current availability

The #345 harness is synthetic and makes no model call.
The token-safe 2026-10-04 model-list check did not return `hydrafusion`, so the
production feature remains disabled, independently of the unresolved
transaction-level privacy gate.
