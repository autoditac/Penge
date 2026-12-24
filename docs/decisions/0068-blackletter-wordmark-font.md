# 0068 — Bundle the Chomsky blackletter font for the wordmark

- **Status:** Proposed
- **Date:** 2026-12-24
- **Deciders:** @autoditac
- **Tags:** web

## Context and Problem Statement

The owners asked for the Penge wordmark to read "The Penge", set like the
nameplate of The New York Times.
Penge is a private household app used by two people, and the request is a
deliberate stylistic choice for its masthead.

The Times nameplate is custom lettering and a registered trademark.
No licensable font reproduces it exactly, and copying the artwork would infringe it.
Until now the web UI used only installed system fonts and downloaded no font files.
Adding one is a new external dependency and needs a decision.

## Decision Drivers

- Match the newspaper-nameplate look the owners asked for.
- Use only openly licensed type; never copy proprietary lettering.
- Serve everything from Penge's own origin: no font CDN, no CSP change, no
  third-party request that could reveal usage.
- Keep the cost to one small file used only by the wordmark.

## Considered Options

1. **Chomsky** — an SIL Open Font License 1.1 blackletter font drawn after the
   Times masthead, bundled with the web app.
2. **UnifrakturCook or UnifrakturMaguntia** — OFL blackletter fonts on Google
   Fonts, in a more historical fraktur style.
3. **Installed system fonts only** — no blackletter is reliably installed on
   phones and desktops.

## Decision

We chose **Chomsky** (release `v2.3`, `Chomsky.woff2`, SHA-256
`6d9f3d8686fef32b07a3770e0fcf2e987398a09610976dfc55e07aa0f18058a2`).
The unmodified file lives in `apps/web/src/assets/fonts/` next to its
`OFL.txt`. `styles.css` declares it with `@font-face` and `font-display: block`,
so the wordmark never flashes in a fallback face, and Vite fingerprints it into
the build.
Only `.wordmark` uses it, at regular weight with `font-synthesis: none`;
headings and figures keep the installed serif stack.

## Consequences

### Positive

- The masthead looks like the nameplate the owners asked for, without copying
  the Times artwork.
- The font is served from Penge's own origin and is covered by the existing
  `default-src 'self'` Content Security Policy.

### Negative

- Every first page load downloads about 60 KB more, and the wordmark is
  invisible until the font arrives (at most the browser's block period).
- Upgrading the font is a manual file replacement; record the new release and
  checksum here when it happens.

### Neutral

- The font file embeds its copyright and the full OFL text in its name table,
  so the copy browsers download carries its license, as OFL 1.1 requires.
  The license notice is in [`docs/licenses/chomsky.md`](../licenses/chomsky.md).

## Alternatives in detail

### UnifrakturCook or UnifrakturMaguntia

Both are OFL-licensed, but their historical fraktur shapes read as a German
broadsheet rather than the Times nameplate the owners named.

### Installed system fonts only

No blackletter face ships with common phone and desktop systems, so the
wordmark would fall back to a plain serif.

## Links

- [Chomsky repository](https://github.com/ctrlcctrlv/chomsky), release `v2.3`
- [SIL Open Font License 1.1](https://openfontlicense.org/)
- `apps/web/src/styles.css` (`@font-face` and `.wordmark`)
- `apps/web/DESIGN.md` (Typography)
