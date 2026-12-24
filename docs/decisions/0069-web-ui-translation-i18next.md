# 0069 — Translate the web UI with i18next

- **Status:** Proposed
- **Date:** 2026-12-24
- **Deciders:** @autoditac
- **Tags:** web

## Context and Problem Statement

The web UI was English only: every label was a hard-coded string, and numbers
and dates were always formatted with the `en-DK` locale.
The household is German and Danish, and the owners asked for the whole UI in
German whenever the browser prefers German. They also asked for a manual
language choice, German number and date formats, German names for the default
spending categories, and Ask Penge answers in German.

Translating the UI needs a way to keep the English and German texts in step,
choose the language, and format numbers and dates for that language.

## Decision Drivers

- Every visible text exists in both languages; a missing translation fails the
  build or the tests instead of shipping silently.
- The browser's preferred language decides by default; an explicit choice
  saved in this browser overrides it.
- Nothing is fetched at runtime: translations ship in the bundle, so the
  Content Security Policy and offline behaviour do not change.
- English output stays exactly as before, so existing tests and muscle memory
  keep working.
- Amounts keep their currency; only the number style changes with the language.

## Considered Options

1. **i18next with react-i18next and the browser language detector** — the
   most widely used JavaScript translation library, with plurals,
   interpolation, nested keys and typed keys through TypeScript declaration
   merging.
2. **A small in-house typed dictionary** — no dependency; plurals and language
   detection written by hand with `Intl.PluralRules`.
3. **FormatJS / react-intl** — ICU message syntax and rich formatting, with
   heavier message syntax for a two-language app.

## Decision

We chose **i18next** (`i18next` 27.2.16, `react-i18next` 18.0.4,
`i18next-browser-languagedetector` 8.3.2, all MIT), as the owners asked.

- Resources are bundled per area namespace in
  `apps/web/src/i18n/locales/{en,de}/`. English is the source of truth; each
  German file is typed `Translation<typeof en>`, so a missing or extra key is a
  compile error, and `tests/i18n.test.ts` checks that both languages share the
  same placeholders and markup.
- `i18next.d.ts` types `t()` keys, so a misspelled key does not compile.
- Detection order is the explicit choice saved under `penge-webui-language` in
  local storage, then the browser's `navigator.languages`. Regional variants
  (`de-AT`, `de-CH`) resolve to German; every other language falls back to
  English. Detection results are never saved, so "Automatic" keeps following
  the browser.
- Settings offers Automatic, Deutsch and English. Switching remounts the routed
  tree so every label, chart and formatter is rebuilt for the new language.
  State that must survive the switch lives in providers above the router, for
  example Ask Penge's sign-out guard, so a failed or pending sign-out keeps
  asking paused.
- `src/i18n/format.ts` gives cached `Intl` formatters: `en-DK` for English (as
  before) and `de-DE` for German. Calendar dates in running text stay ISO in
  English and use `29.04.2026` in German. Chart time axes use ECharts' bundled
  German locale, and chart tooltips without their own formatter get German
  separators. MUI's built-in button labels and tooltips use MUI's bundled
  `deDE` theme locale. Stored decimals shown verbatim keep every digit and
  only swap separators in German (`1234.5` → `1.234,5`). Typed amounts accept one decimal comma (`-12,50`), never
  thousands separators.
- Default spending categories keep their stored English names. The UI shows a
  German name only while a category still has its seeded id and default name,
  so a renamed category always shows the owners' own name.
- Ask Penge sends the UI language with each question
  (`{ "question": …, "language": "en" | "de" }`), and the chat backend asks the
  model to answer in that language.

## Consequences

### Positive

- The UI follows the browser language with no setup, and each person can pin a
  language per browser.
- Translations cannot drift silently: types and a catalogue test guard them.
- Numbers and dates read naturally in each language.

### Negative

- Three new runtime dependencies (about 50 KB minified) and a second copy of
  every text to maintain; every new visible string needs both languages.
- API error details and server-generated explanations stay English, because
  they come from the backend.

### Neutral

- Danish is not supported yet; a Danish browser shows English. Adding a
  language means adding one folder of namespace files.
- Tests render in English by default; German behaviour is tested explicitly.

## Links

- `apps/web/src/i18n/` (setup, resources, formatting, language setting)
- `apps/web/DESIGN.md` (Language)
- `docs/web/modern-webui.md` (Language and formats)
- Chat answer language:
  [ADR-0055 response language amendment](0055-isolated-multi-user-chat-runtime.md)
