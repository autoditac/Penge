# Modern WebUI

The modern WebUI is a reporting-first React application in `apps/web`.
It is the cockpit for deterministic household reporting, planning workflows,
and explanation-first AI surfaces.

Since the app-shell upgrade (issue #203) it is a real application: routed
surfaces, live data from the FastAPI read API (ADR-0035), ECharts
visualisations, and a dark/light design system. The frontend stack choices
are recorded in ADR-0036.

## Product principles

1. Classical reports are primary.
   Net worth, cashflow, taxes, liquidity, and readiness must come from typed
   data products or simulation outputs.
2. AI explains; it does not invent numbers.
   Assistant answers must reference MCP tool output, assumptions, risks,
   limitations, and source documents.
3. EUR and DKK remain first-class currencies.
   Converted reporting values follow one display currency that the reader
   picks in the settings menu ([ADR-0065](../decisions/0065-global-display-currency.md)).
   A missing conversion stays missing; it is never filled from the other
   currency. Native account amounts keep their own currency.
4. Demo data is synthetic.
   Never copy real balances, counterparties, statements, or salaries into
   frontend fixtures.

## Surfaces

Page sections stay in one column at every screen size. Navigation and controls
adapt to the available space, and tables keep their columns for comparison.

- **Overview** — household net worth shows one total and one trend in the
  display currency. A timeframe selector next to the page title offers
  **This year** (default), **Last 3 months**, **This month**, **Last month**,
  and **Custom**. It sets the period for both the trend and the tracked-account
  balances and changes; allocation stays a current snapshot.
  The trend requests `valuation=chart` ([ADR-0070](../decisions/0070-chart-valuation-between-statements.md))
  and `require_complete_eur` or `require_complete_dkk` for the
  selected currency, so monthly-reported positions (Nordnet, PFA, real estate)
  move smoothly between statements while a day with any non-zero account
  balance missing that conversion stays a gap. Tooltips mark estimated points
  and show the reported statement value next to the estimate. The headline total, the percentage
  change, and its dotted baseline always use reported statement values.
  The percentage starts at the first complete observation after the latest
  incomplete day, with its date shown. Gaps stay empty and
  isolated observations remain visible. The total and conversion coverage are
  computed together from the same reporting snapshot. A missing latest
  value, a zero baseline or fewer than two observations leave the change unavailable.
  The total sits above the chart, followed by tracked accounts and then allocation.
  Allocation groups balances by asset kind, currency or entity.
  It pairs a slim donut (converted total in the centre) with a
  table that doubles as its legend. A caption states that totals and shares
  include only balances converted to the display currency. Grouped by asset
  kind, the donut uses the household categories below with one fixed colour
  each; by currency or entity, each category gets its own colour from
  the 8-colour theme palette by rank, and any categories beyond that are grouped as
  "Other". **Tracked accounts** defaults to the display currency. Select **Account currency**
  to switch both balances and changes to each account's own currency.
  The browser remembers this choice separately from the display currency.
  Accounts are sorted into household categories, in this order: Cash
  (`checking`, `savings`), Investment funds (`aktiedepot`, `aktiesparekonto`),
  Private pension (`ratepension`, `livrente`, `aldersopsparing`), Real estate,
  and Other. The API order is kept within a category. Each category is its own
  list under a small heading with a dot in its donut colour, and its rows share
  a soft wash of that colour that fades out to the right
  ([ADR-0066](../decisions/0066-overview-kind-groups.md)).
  Each category heading shows the category's summed balance and change,
  always in the display currency because a sum cannot mix account currencies.
  The sum shows a dash when any member's balance or comparison balance is
  unknown in that currency; it is never a partial sum.
  The trend chart draws a dotted baseline at the value the change is measured
  from and a dot on the latest day; both are omitted when that value is
  unavailable. Headings, the total and the donut centre use an installed serif
  (Iowan Old Style, Charter or Georgia); nothing is downloaded.
  Each account shows its latest balance in the selected period, and the
  absolute change compares it with the balance on the period's first day
  (`/accounts/overview?compare_to=`), using each date's own converted value.
  The column header names the period, and the balance date too when the
  period ends before today.
  A missing conversion appears as a dash, never as a native amount.
  The import timestamp is the newest source-row creation time across transactions,
  holding snapshots, and account documents; re-importing rows that already
  exist does not advance it. Each account also shows the date its balance
  last changed (`balance_changed_on`: the latest `mart_net_worth_daily` day
  whose account-currency balance differs from the previous day). Accounts
  render as compact aligned rows (name, provider, original source `kind`,
  owner, balance, and change over the period); each row is a native disclosure
  that reveals the masked IBAN, currency, import timestamp, and
  balance-change date. For reporting, `opsparingskonto` is grouped
  with `savings`; the canonical account kind remains unchanged for connector
  and audit use (ADR-0048).
- **Performance** — dashboard v2 (#204, #206): KPI header (net worth,
  month-over-month delta, liquid share), a timeframe selector (This month,
  Last month, This year, Last 12 months (default), All, or Custom) that bounds
  the net-worth trend with drawdown shading and max-drawdown KPI, TWR index
  lines per account or asset class with optional benchmark overlay
  (normalized price index, native currency — growth-shape comparison only),
  household TWR/MWR summary cards (display-currency leg, with an error note
  when its FX coverage is missing), contribution-vs-growth decomposition,
  recorded-fee drag per year, monthly cashflow with rolling 3-month savings
  rate, reporting-kind weights over time with drift vs documented target
  weights (`src/config/targets.ts`), and per-account / per-reporting-kind
  drill-down. All converted values follow the display currency.
  Fee drag and the savings rate keep their own fixed windows.
  Every daily series loads all API pages, so long or custom ranges are never
  cut short. Net-worth totals (KPI header, trend, fee-drag denominator)
  request completeness for the selected currency. A value whose non-zero
  native amount lacks that conversion is never counted as zero: trend,
  drawdown, account and asset-class lines show a gap, that day's weights and
  the latest drift are unavailable, the month's cashflow bar is blank, and the
  rolling savings rate is unavailable for windows that include it. A year with
  an unconverted fee shows no fee total or drag. Month over month is
  unavailable when the latest or previous month-end total is incomplete; it
  never falls back to a neighbouring day. Liquid share is unavailable when an
  allocation slice has no converted value and otherwise covers converted
  balances only. A TWR index line stops when a valuation or flow lacks the
  selected conversion; only days with known zero capital carry the level
  forward.
  Historical weights and drill-down use the same reporting-kind
  categories as current allocation, including combining `opsparingskonto`
  with `savings`. The trend line, drawdown series and max-drawdown figure,
  asset-class weight chart, and drill-down
  lines use `valuation=chart` ([ADR-0070](../decisions/0070-chart-valuation-between-statements.md),
  [ADR-0072](../decisions/0072-in-transit-transfer-chart-bridge.md))
  with estimated tooltips so verified in-transit bank transfers do not produce
  false drawdown cliffs, while the KPI header, drift table, drill-down latest
  column, returns, and fee drag stay on reported statement values. Returns
  methodology lives in the
  [returns engine docs](../analytics/returns.md) (ADR-0039).

  ![Performance dashboard v1 rendering synthetic demo data](img/performance-dashboard-v1.png)

- **Spending** — household income and expense report. One global filter bar
  governs every block on `/household/report` (headline cashflow, cash flow over
  time, expense drivers, income breakdown, and transaction drilldowns). Its
  timeframe selector always displays the active inclusive date range and offers
  **This month**, **Last month**, **Last 3 months** (default: last 3 completed
  calendar months), **This year**, **Last 12 months** (last 12 completed
  calendar months), and **Custom**; **This month** and **Last month** default
  to daily trend buckets while multi-month presets default to monthly buckets,
  and the `Daily | Monthly | Yearly` granularity selector sits in the **Cash
  flow over time** header. A 1-click **Hide PKV & Beihilfe** toggle in the
  global filter bar defaults to on when the seeded PKV & Beihilfe subcategory
  exists, passing `exclude_category_id` consistently to summary, categories,
  drivers, and drilldowns. Opening a trend period selects **Custom** with that
  period's dates (the compact **Review period** dropdown lists only periods
  with activity); a category drilldown keeps the timeframe. Prior equal-length
  comparison bars and deltas are shown only when `history_start` covers the
  full preceding window. Amounts follow the display currency; an incomplete
  conversion shows a labelled known subtotal. The unified **What is driving
  expenses?** panel pairs each category's selected-period **Total** with its
  monthly pace, 12-month median and P25–P75 normal range, single-booking
  one-off flags, expandable subcategories (such as Transport → Car / Train /
  Bike), 12-month sparklines, and a clickable **Unclassified expenses** row
  that links straight to unclassified review under **Transactions**, while the
  compact **Income breakdown** table shows non-zero income categories plus an
  **Unclassified income** row so headline totals reconcile transparently. Under
  **Reimbursements** (`/household/reimbursements`), pass-through medical
  categories (such as PKV & Beihilfe) can be tracked cumulatively and by
  calendar year, comparing gross expenses against payer-grouped reimbursements,
  running open advance, and reimbursement rate. Under **Transactions**, every
  row exposes an inline category dropdown offering sign-compatible active
  categories (expense categories for debits; income and refund expense
  categories for credits) and non-category treatments (own-account transfer,
  excluded, unclassified), saving audited single-transaction corrections while
  preserving existing merchant identity evidence, links, and revision checks.
- **Imports** — guided import wizard (#208) over the staged import-sessions
  API (#207). Three keyboard-accessible steps: upload (drop zone or file
  picker, source auto-detection with manual override, optional entity name),
  review (per-row validation badges for ok/duplicate/error, inline field
  editing with server-side revalidation, exclude/include toggles, commit
  gate while error rows remain), and a commit summary with loader counts.
  A history panel lists past sessions with status and lets staged sessions
  be resumed or discarded. Nothing is written to the warehouse before the
  confirm step; commits reuse the existing connector loaders and are
  idempotent (ADR-0037). In demo mode the whole flow runs against the
  deterministic in-memory store (`src/demo/importsStore.ts`).
  The review step carries the AI layer (#210): "Suggest mappings (AI)"
  proxies the MCP `suggest_import_mapping` tool through
  `POST /imports/{id}/suggestions` (ADR-0038), renders per-row chips
  with field, value, confidence, and reason, and offers per-chip
  accept/reject plus a confidence-threshold bulk accept. Accepted
  values are stored as row `mappings` with `suggested_by`/`accepted_at`
  provenance and an "AI mapped" badge; rejections stay local. When the
  endpoint answers 503 (no `PENGE_MCP_SUGGEST_COMMAND` configured) the
  wizard says so and falls back to manual review.
- **Ask Penge** — fail-closed evidence-first workbench for the private chat
  backend in #346 ([ADR-0075](../decisions/0075-ask-penge-portfolio-tools-and-web-search.md)
  replaces the former static `/planning` preview tab with clickable starter
  questions on the empty Ask Penge screen, and redirects `/planning` to `/ask`).
  The route consumes a strict `1.0` zod-validated event envelope for ordered
  text, sanitized tool activity, evidence, completion, and typed errors behind
  an injectable transport.
  Text deltas are buffered before they appear in the transcript.
  A separate, persistent screen-reader live region announces each new chunk
  without repeating the transcript, while terminal completion flushes remaining
  text and exposes typed assumptions and limits.
  Retry or reconnect resends the last submitted question rather than the editable draft.
  It keeps GitHub account linkage separate from model availability, rejects
  unknown major contracts and extra event fields, never persists transcripts,
  and does not call finance endpoints directly.
  The page is a modern chat surface in Penge's own styling: one centered
  column, clickable starter questions before the first turn, each question as
  its own turn, answers as unframed Markdown prose,
  and a composer pinned to the bottom (above the navigation bar on mobile)
  that turns into a stop button while an answer streams.
  Text before and after a tool call renders as separate blocks, tool activity
  collapses to "Used N evidence tools", and evidence is an inline per-turn
  **Sources** disclosure that summarizes how many sources need attention.
  Answer Markdown is rendered with an allowlist, never as raw HTML, with no
  image fetching and a restricted link policy ([ADR-0067](../decisions/0067-ask-penge-answer-markdown.md)).
  Each question is answered on its own and the transcript stays in the browser
  for the lifetime of the page.
  Production enables the fetch-stream adapter only when
  `VITE_PENGE_CHAT_BASE_URL` is set to a same-origin base path. The adapter reads
  GitHub linkage, the backend feature gate, and exact `hydrafusion` availability
  from `GET <base>/v1/auth/status`. The page keeps the chrome minimal: starter
  questions when empty, then only the transcript and the composer, with no model
  or provider branding. One line under the composer says why asking is blocked (connecting,
  not set up, turned off, sign-in needed or expired, model unavailable) with
  the single action that unblocks it (**Retry**, **Sign in**, **Sign in again**),
  and **Sign out** sits next to **New chat**. It never derives identity or
  entitlement in the browser. In `isolated` OAuth mode (`authMode` omitted or
  `"oauth"`), `model.id` must be `"hydrafusion"`, linking navigates to
  `<base>/oauth/github/start`, and linked or expired accounts can be unlinked
  without reauthorization using `DELETE <base>/v1/auth/github`. In explicit
  local owner mode (`authMode: "local"`, [ADR-0058](../decisions/0058-local-copilot-sdk-financial-analysis.md)),
  the workbench accepts the configured Copilot SDK model ID (`"auto"` or any
  selected model), asks the owner to sign in with `gh auth login` without
  OAuth redirect actions, and connects over Vite's same-origin `/ask/api/`
  loopback proxy via `just chat-local` + `just web-ui-ask-local`. Bounded
  questions (maximum 8,000 characters) stream from `POST <base>/v1/chat`; the
  optional body field `language` (`"en"` or `"de"`) selects the answer language.
  Concurrent status refreshes
  cannot overwrite a newer unlink result. Unlink requests cannot overlap, and
  a successful unlink is followed by a status refresh. A failed unlink keeps
  asking paused, ignores status refreshes, and offers **Retry sign-out**, which
  repeats the unlink rather than only refreshing status. The notice text is a
  persistent polite live region, so availability changes are announced. Status and unlink each
  have a 15-second deadline that covers the response body. A timeout uses the
  existing error and retry controls rather than leaving the workbench loading.
  User cancellation stops
  local updates immediately and calls `POST <base>/v1/chat/stop` only after a
  server session ID is observed and no terminal event has arrived.
  Stop after a terminal event closes locally without contacting the removed
  server session or publishing an unverified completion.
  A strict `{ "status": "cancelling" }` response is required for acknowledgement.
  The stream stays open until confirmation or a
  15-second deadline, avoiding a race with server disconnect cleanup; an
  unconfirmed stop is identified as a cancellation failure, not a stream
  protocol error.
  Browser journeys explicitly clear `VITE_PENGE_CHAT_BASE_URL` in the E2E server
  environment so local chat configuration cannot activate the live adapter.
  Missing configuration keeps the production route disabled, exposes no
  simulated OAuth success, and permits no model fallback.
  Chat limits can come from the backend's session capacity or an upstream quota.
  The alert asks users to let active answers finish or wait before retrying,
  without assuming a Copilot outage.
  Exact-model errors refresh server-derived availability before another request
  is enabled. If that refresh is rate-limited while a session finishes, asking
  stays disabled and **Retry** lets the user check again. A rejected
  stream cannot show a completion summary or ready badge,
  although validated partial answer text remains visible. Only completed answers
  with full, fresh evidence receive success styling; partial, stale, and
  cancelled results remain warnings. Each source identifies the
  currencies actually present in that source.
  The incremental SSE parser handles chunk boundaries and CRLF/LF/CR framing;
  incomplete, malformed, out-of-order, cross-session, and post-terminal events
  fail closed. Terminal events are delivered only after a clean stream end;
  a stream that remains open for 15 seconds after its terminal event is treated
  as interrupted.
  Non-success HTTP responses fall back to their status if the bounded error
  body does not finish within three seconds.
  The chat request waits up to 30 seconds for headers and up to 135 seconds
  without data before a terminal event.
  Both timeouts report an interruption with **Reconnect**, not cancellation.
  **Reconnect** uses the same identity, model, and service readiness gates
  as **Send**.
  Synthetic streams are available only through injected transports in tests.
  The fixed #346 protocol requires contiguous per-session sequence numbers,
  stable session/event IDs, and no events after a terminal completion/error;
  contract adaptation remains isolated in `src/ask-penge/contract.ts`.

### Manual screen-reader check for streamed answers

Answer text is buffered for 120 ms; each flush replaces the single node in the
visually hidden polite `role="log"` "Answer updates" region with only the new
text. Browser journeys prove each segment is added exactly once and in order;
they cannot prove that a screen reader _speaks_ every replaced node. Record that
separately with a human listener, using synthetic data only:

1. Run `just web-ui-ask-harness` (optional port argument; default `5175`).
   It builds the e2e-only harness in demo mode, calls no API or chat backend,
   and serves it on loopback without deploying.
2. Open `http://127.0.0.1:5175/ask/e2e?stream=rapid` with a screen reader
   running, for example Orca with Firefox or Chromium on Linux, NVDA with
   Firefox or Chrome on Windows, or VoiceOver with Safari on macOS.
3. Tab to the **Ask Penge** message box, type any question, press Enter, and do
   not move focus while the stream runs.
   The harness sends twelve numbered deltas, `Segment 1 of 12.` to
   `Segment 12 of 12.`, every 40 ms, so roughly three segments share each
   120 ms announcement.
4. Pass if every number from 1 to 12 is heard once, in order, with no
   repetition of earlier answer text and no transcript re-read. Note any
   skipped or repeated numbers, delayed or batched speech, and interruptions.
5. Record the screen reader, browser, OS, versions, and result in the PR.
   Without the `stream=rapid` query, the harness plays the default synthetic
   evidence stream; `stream=markdown` plays a stream with Markdown tables,
   a tool call between two text segments, and hostile HTML, image and link
   content for checking the renderer.

## Design system (ADR-0045)

Since the visual redesign (issue #271) the WebUI is built on
[MUI Core](https://mui.com/material-ui/) with a fully custom Penge theme —
see [ADR-0045](../decisions/0045-mui-core-webui-design-system.md) for the
toolkit decision, alternatives considered, and why MUI X Data Grid was
deliberately left out of scope. MUI is a component and interaction
foundation only; the visual language stays Penge's own.

- **Tokens**: `src/theme/tokens.ts` defines neutral charcoal and paper
  surfaces, an achromatic control accent, semantic finance colors (gain /
  loss / neutral), and distinct chart palettes for dark and light themes.
  Financial figures use tabular numerals. `src/theme/muiTheme.ts` builds
  both themes, wires the dark/light toggle, and respects
  `prefers-reduced-motion`. `styles.css` uses the same values for
  class-based markup rendered before React mounts.
- **Shell**: `src/shell/AppShell.tsx` uses a compact horizontal text
  navigation on wide screens. On narrow screens, Overview, Performance,
  and Spending remain directly reachable in a bottom bar, with secondary
  destinations in a labelled More menu. Freshness, demo status, refresh,
  and theme controls remain available across breakpoints. A settings button
  in the header opens **Display currency** (EUR or DKK, stored in the browser),
  **Language** (Automatic, Deutsch, English; see below) and **Data sources**
  (Imports, Connections); their routes are unchanged.
- **Primitives**: `src/components/primitives.tsx` provides the shared
  building blocks used by every page: `PageHeader`, `Panel` (a flat,
  ruled section with title, supporting label, and actions), `MetricCard`/`KpiCard`,
  `Pill` (status/tone chip), `SegmentedControl` (range and view-mode
  switches), `LoadingState`/`ErrorState`/`EmptyState`, and
  `TableScroll` (a horizontally scrollable wrapper that keeps dense tables
  from overflowing the viewport on mobile). `src/components/TimeframeSelector.tsx`
  pairs timeframe presets with a validated custom date range.
- **Notifications**: `src/components/Notifications.tsx` exposes a
  `NotificationsProvider` / `useNotify()` pair that queues toast messages
  (MUI `Snackbar` + `Alert`) for background actions such as import commits.
- **Pages**: Overview, Performance, Imports, Connections, and Planning all
  consume the primitives above instead of bespoke section markup. Existing
  data contracts, TanStack Query hooks, and demo fixtures are unchanged —
  this was a presentation-layer migration, not a data-layer one.
- **Testing**: `apps/web/tests/*.test.tsx` (Vitest + Testing Library, jsdom
  environment via a `@vitest-environment jsdom` docblock per file) cover
  the primitives, `AppShell` responsive behaviour, and the notifications
  queue. Existing `*.test.ts` unit tests for data/transform logic are
  unaffected.

## Language and formats (ADR-0069)

The WebUI is available in English and German
([ADR-0069](../decisions/0069-web-ui-translation-i18next.md)).

- **Choosing the language**: a German browser (any `de-*` in
  `navigator.languages` ahead of English) gets German; every other browser gets
  English. **Settings → Language** can pin Deutsch or English for this browser
  (`localStorage` key `penge-webui-language`); **Automatic** removes the pin
  and names the language it resolves to. `<html lang>` follows the choice.
  Switching remounts the routed pages; state that must survive it, such as Ask
  Penge's sign-out guard, lives in providers above the router.
- **Texts**: `src/i18n/` holds the i18next setup and one file per area
  namespace (`common`, `shell`, `overview`, `performance`, `household`,
  `imports`, `connections`, `ask`, `planning`) under `locales/en` and
  `locales/de`. Keys are type-checked, German files must contain exactly the
  English keys, and `tests/i18n.test.ts` checks placeholders and markup.
  Every new visible string needs both languages.
- **Formats**: `src/i18n/format.ts` provides cached `Intl` formatters —
  `en-DK` in English (`€1,250,819`, ISO dates) and `de-DE` in German
  (`1.250.819 €`, `46,9 %`, `29.04.2026`). Chart time axes use ECharts' German
  locale; chart tooltips without their own formatter get German separators
  (`EChart.tsx`), and MUI's own control texts ("Öffnen", "Leeren") use MUI's
  `deDE` theme locale. Stored decimals shown as is (source amounts, imported
  holding quantities and values) keep every digit and only swap separators
  (`formatExactDecimal`: `1234.5` → `1.234,5`). Currency codes never change with the language. Typed split and
  payment-detail amounts accept one decimal comma (`-12,50`); thousands
  separators are still rejected.
- **Data stays as stored**: account, merchant and counterparty names, renamed
  categories, server error details and audit texts are not translated.
  Account and instrument kinds get readable names in both languages
  (`src/accountKinds.ts`); unknown kinds show their identifier. Default
  spending categories show a German name only while they keep their seeded id
  and default English name (`src/household/defaultCategories.ts`); saving an
  untouched default keeps the stored English name.
- **Ask Penge** sends the UI language with each question, and the chat runtime
  asks the model to answer in German for `de` (see the response language
  amendment in [ADR-0055](../decisions/0055-isolated-multi-user-chat-runtime.md)).
- **Tests** render in English by default (`tests/setup-dom.ts`); Playwright
  pins `en-US`, and `e2e/german.spec.ts` covers a German browser and the
  manual switch.

## Architecture

- **Routing**: React Router v7 (library mode); all surfaces share the
  `AppShell` layout (responsive navigation, theme toggle, freshness banner).
- **Data layer**: TanStack Query v5 hooks in `src/api/queries.ts` over a
  typed fetch client (`src/api/client.ts`).
- **Contract**: `pnpm --filter @penge/web generate:api` regenerates
  `src/api/schema.d.ts` from the committed `docs/api/openapi.json`
  (`just web-ui-openapi-client`). zod schemas in `src/api/schemas.ts`
  validate every response at runtime and are type-checked against the
  generated types; CI fails when the generated client drifts.
- **Money**: Decimal values arrive as JSON strings (ADR-0035) and are
  converted to floats only at the display/chart edge (`src/money.ts`).
- **Charts**: tree-shaken Apache ECharts core behind the in-repo `<EChart>`
  wrapper with the SVG renderer.
- **States**: uniform loading, error (with retry and `just api-dev` hint),
  and empty states for every data panel.
- **Demo mode**: `VITE_PENGE_DEMO=true` serves deterministic synthetic
  fixtures (`src/demo/fixtures.ts`) through dynamic import; the production
  path always reads the API. A "Demo data" badge marks the mode.
- **Installable PWA (Android & iOS)**: Penge ships a Web App Manifest
  (`public/manifest.webmanifest`), 192 px / 512 px / maskable Chomsky Fraktur
  `P` icons, `viewport-fit=cover` + iOS standalone metadata, dynamic
  `<meta name="theme-color">` syncing with light/dark mode, and a minimal
  network-only Service Worker (`public/sw.js`) with no `CacheStorage` usage and
  no `fetch` interception ([ADR-0078](../decisions/0078-progressive-web-app-installability.md)).
  Financial data is never cached offline.

## AI integration direction

The stable boundary is MCP.
The WebUI can call MCP tools through a backend wrapper, and a future GitHub
Copilot SDK agent can use those same typed tools for multi-step workflows.

### Chat product truth and feature gate

The [Ask Penge product truth and surface brief](ask-penge-product-brief.md)
defines the app-scoped behavior and accessibility contract.
The #345 harness is synthetic. It does not establish whether any particular
user can run the exact Copilot Fusion model `hydrafusion`.
Production remains disabled under the [chat acceptance gates](../runbook/chat.md).
Each household member must use that person's own GitHub/Copilot identity and
credentials; shared household credentials are unsupported.

Good first AI features:

- explain the current dashboard;
- compare two deterministic scenarios;
- summarize risks and missing assumptions;
- draft a planning memo with evidence links;
- suggest the next stress scenarios to run.

Out of scope for the first WebUI:

- free-form financial advice;
- autonomous assumption changes;
- direct LLM reads of raw statements or raw account data;
- hidden calculations that are not reproduced by deterministic code.

## Local development

End-to-end with live mart data (requires the warehouse from `compose.yaml`):

```bash
just api-dev       # FastAPI read API on 127.0.0.1:8000
just web-ui-dev    # Vite dev server on 127.0.0.1:5173
```

Without a database:

```bash
VITE_PENGE_DEMO=true just web-ui-dev
```

For quality gates:

```bash
just web-ui-build
just web-ui-test
just web-ui-lint
just web-ui-openapi-client   # regenerate the typed API client
```
