---
name: Penge WebUI
description: A precise, compact ledger for understanding household finances.
colors:
  graphite: "#111111"
  graphite-raised: "#1c1c1c"
  graphite-inset: "#090909"
  paper: "#fafaf8"
  paper-raised: "#ffffff"
  paper-inset: "#f1f1ee"
  text-dark: "#f5f5f4"
  text-light: "#191919"
  muted-dark: "#adadad"
  muted-light: "#5c5c5a"
  accent-dark: "#f2f2f0"
  accent-light: "#20201f"
  gain-dark: "#62dbb0"
  gain-light: "#006944"
  watch-dark: "#f2bc70"
  watch-light: "#854b08"
  critical-dark: "#ff7589"
  critical-light: "#ac2440"
typography:
  display:
    fontFamily: '"Iowan Old Style", Charter, "Bitstream Charter", "Sitka Text", Cambria, Georgia, serif'
    fontSize: "2.25rem"
    fontWeight: 400
    lineHeight: 1.15
    letterSpacing: "-0.01em"
  wordmark:
    fontFamily: 'Chomsky, "Iowan Old Style", Charter, "Bitstream Charter", "Sitka Text", Cambria, Georgia, serif'
    fontSize: "2.75rem"
    fontWeight: 400
    letterSpacing: "0"
  title:
    fontFamily: '"Iowan Old Style", Charter, "Bitstream Charter", "Sitka Text", Cambria, Georgia, serif'
    fontSize: "1.375rem"
    fontWeight: 400
    lineHeight: 1.25
  body:
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: 1.45
rounded:
  flat: "0"
  base: "1px"
  row: "2px"
  panel: "3px"
  container: "3.5px"
  control: "4px"
  alert: "6px"
spacing:
  compact: "8px"
  standard: "16px"
components:
  button-primary:
    backgroundColor: "{colors.accent-dark}"
    textColor: "#151515"
    rounded: "{rounded.control}"
  nav-active:
    textColor: "{colors.text-dark}"
---

## Overview

### Creative North Star

The Working Ledger.

Penge turns household reporting into a readable ledger: native-currency values,
their timelines, accounts, and provenance stay together. The interface favors
quiet surfaces and compact, aligned information over stacks of oversized cards.
It reads like a well-set financial page: serif headings and headline figures,
light paper, generous space between sections, and hairline rules doing the work
that boxes would otherwise do.
Its visual identity belongs to Penge; Nordic finance products inform clarity and
density, never their branding or page composition.

Color is reserved for plotted series and meaningful financial states. Neutral
controls keep attention on the numbers, while lightweight dividers organize
sections without making each section feel like a separate tile.

### Key Characteristics

- Compact financial information with tabular figures.
- Dark graphite and light paper themes with matching semantic states.
- Flat sections, restrained radii, and consistent line icons.

## Colors

Both themes share semantic roles; values change with the selected mode.

### Primary

- **Quiet highlight** (#f2f2f0 dark, #20201f light): Achromatic control emphasis and focus.

### Secondary

- **Ledger teal** (#50dbc7 dark, #007568 light): Positive DKK-series and chart emphasis.

### Tertiary

- **Series palette**: Distinct muted hues identify chart series and categories, not decoration.

### Neutral

- **Graphite** (#111111): Dark page background.
- **Raised graphite** (#1c1c1c): Dark raised surfaces and mobile navigation.
- **Paper** (#fafaf8): Light page background.
- **White paper** (#ffffff): Light raised surfaces.
- **Primary text** (#f5f5f4 dark, #191919 light): Main labels and values.
- **Muted text** (#adadad dark, #5c5c5a light): Secondary labels and context.
- **Divider** (rgba(255,255,255,0.10) dark, rgba(0,0,0,0.12) light): Structural rules.

### Named Rules

**The Evidence-First Color Rule.** Use color to distinguish data series and
meaningful states; don't add colorful decoration to neutral controls.

## Typography

**Display Font:** installed editorial serif (Iowan Old Style, Charter, Bitstream
Charter, Sitka Text, Cambria, Georgia, then any serif); never downloaded
**Wordmark Font:** Chomsky, a bundled OFL blackletter nameplate face
([ADR-0068](../../docs/decisions/0068-blackletter-wordmark-font.md)); the only
downloaded font, used exclusively for the nameplate wordmark and derived Fraktur
`P` favicon (`public/favicon.svg`, `favicon.ico`, `apple-touch-icon.png`)
**Body Font:** system UI stack
**Label/Mono Font:** system UI stack for labels; monospace only for code and
machine-like identifiers.

### Hierarchy

- **Display** (serif 400, 2.25rem / 1.875rem on phones, 1.15): Route heading.
- **Figure** (serif 400, 2.75rem / 2.25rem on phones): The one headline amount
  on a page, with lining tabular numerals.
- **Wordmark** (Chomsky 400, 2.75rem / 2rem below 680px / 1.75rem below 400px):
  "The Penge" nameplate in the navigation shell; never wraps.
- **Title** (serif 400, 1.375rem / 1.25rem on phones, 1.25): Section and panel headings.
- **Body** (400, 0.9375rem, 1.5): Explanations and ordinary content.
- **Label** (500, 0.8125rem, 1.45): Controls, metadata, and table headings.

### Named Rules

**The Measure Rule.** Use tabular numerals for money, dates, and other values
that readers compare across rows or time.

**The Serif Is For Reading Rule.** The serif sets headings and headline figures.
Controls, labels, row values and chart text stay in the system UI stack.

## Layout

The shell keeps a single horizontal text navigation at wider viewports and
switches to three direct destinations plus a More menu below 680px. Keep
page content in one column at every viewport width. Align the header and
content within a centred 80rem shell. Keep phone gutters compact and grow
them to 4rem on desktop before adding equal outer margins. Stack related charts,
metrics and panels in reading order rather than moving them into a sidebar.
On Overview, the total precedes the trend, then accounts, then the allocation
donut and its table. Keep controls and tabular rows aligned horizontally.

## Elevation & Depth

The system is flat by default. Page background and occasional raised surfaces
provide tonal grouping; borders and hairlines carry most structure. Shadows are
not part of the resting visual language.

### Named Rules

**The Rule, Not Card Rule.** Use a divider to group repeated reporting sections;
reserve filled surfaces for controls or states that need separation.

## Shapes

Panels are square-edged and introduced by a fine top rule in muted text colour.
Repeated rows use
1–2px corners; compact containers use 3–3.5px. Buttons and inputs use 4px,
while alerts may use 6px. Avoid large pill-like radii on content surfaces.

## Components

### Buttons

- **Shape:** 4px corners.
- **Primary:** Achromatic accent with a clearly contrasting label.
- **Hover / Focus:** Subtle tonal change; retain a visible 2px focus outline.
- **Icon controls:** Use the shared compact line-icon family and an accessible name.

### Chips

- **Style:** Compact text with a restrained semantic tone.
- **State:** Color communicates status, not an interactive selection by itself.

### Cards / Containers

- **Corner Style:** Flat panels; 3–3.5px containers only where separation is needed.
- **Background:** Page background by default; raised neutral for anchored mobile navigation.
- **Shadow Strategy:** No resting shadow.
- **Border:** Fine divider rules between sections and repeated rows.
- **Internal Padding:** Compact; leave more space between sections than within rows.

### Inputs / Fields

- **Style:** Neutral background, visible border, and 4px corners.
- **Focus:** Visible 2px outline with sufficient contrast.
- **Error / Disabled:** Semantic error color; disabled controls remain visibly disabled.

### Navigation

Wide navigation is a single row of text links with a thin active underline.
Mobile navigation uses three icon-and-label destinations and a More menu for
secondary routes. Active text and underline indicate the current location.

### Financial overview

Overview pairs one serif total in the display currency with its trend.
The trend is a single fine line over a fill that fades into the paper. A dotted
baseline marks the value the headline change is measured from, and a ringed dot
marks the latest day. Value labels sit inside the plot above hairline gridlines,
and the time axis reads by month or week, never by crowded days.
Accounts are grouped under small serif headings with a colour dot. Each group's
rows share one soft wash of the group's donut colour that fades out to the right,
with hairline separators in the same hue. A remembered display-currency /
Account currency control switches balances and monthly changes together. Native
currency and freshness stay in the disclosure. The allocation table doubles as
the donut's legend.
One timeframe control beside the page title sets the period for the trend and
the account list: each account shows its balance at the end of the period and
its change since the period's first day, and each group heading sums both in
the display currency. Allocation stays a current snapshot.

### Plain language

Penge is written for the two people who own the money, not for financial
professionals. Say "our savings" and "can we stop working when we planned?",
not "liquidity" or "retirement timeline". Official tax and product terms
(lagerbeskatning, ASK, ratepension, Vorabpauschale, Teilfreistellung) stay
as they are, because they are what our tax papers say, and get a short
explanation in brackets the first time they appear in a block.
Status chips use words ("Looks good", "Needs attention"), never internal codes.

### Language

Every visible text exists in English and German
([ADR-0069](../../docs/decisions/0069-web-ui-translation-i18next.md)). The
browser's preferred language decides; Settings can pin Deutsch or English for
this browser. German copy uses the informal "du" for instructions and
"wir/unser" for household statements, in the same plain register as the
English. Numbers, money and dates follow the language (`1.250.819 €`,
`29.04.2026` in German); currency codes never change. Names that come from data
(accounts, merchants, renamed categories) are shown as stored. German labels
run longer, so controls must wrap or truncate gracefully rather than assume
English widths.

### Ask Penge

The chat is the whole page: transcript and composer, no model or provider
branding, no intro panel. Whatever blocks asking is one quiet line under the
composer with the one action that unblocks it.

## Do's and Don'ts

### Do

- **Do** identify the currency of each amount and keep native account values accessible.
- **Do** use tabular figures and align balances for scanning.
- **Do** preserve a visible demo label, freshness, refresh, and theme controls.
- **Do** use line icons with clear meanings and accessible labels.

### Don't

- **Don't** use oversized rounded cards as the default page structure.
- **Don't** make color the only carrier of financial meaning.
- **Don't** imitate another provider's brand, copy, or page composition. The one
  deliberate exception is the owners' newspaper-style "The Penge" nameplate,
  set in an openly licensed font rather than copied lettering (ADR-0068).
- **Don't** shorten financial amounts to make them fit.
