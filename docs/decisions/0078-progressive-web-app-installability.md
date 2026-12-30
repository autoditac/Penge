# 0078 — Progressive Web App installability without offline financial caching

- **Status:** Proposed
- **Date:** 2026-12-30
- **Deciders:** @autoditac
- **Tags:** web, deploy, security

## Context and Problem Statement

The household uses Penge on Android and iOS phones and tablets in addition to
desktop browsers.
The WebUI already adapts to mobile screens with a responsive bottom navigation
bar, safe-area padding, and an `apple-touch-icon.png`, but it lacked a Web App
Manifest, 192 px / 512 px / maskable app icons, standalone mobile metadata, and
a service worker.
At the same time, the self-hosted nginx reverse proxy gates every path behind
`oauth2-proxy`, which breaks mobile Home Screen installation when Android or
iOS fetches `/manifest.webmanifest` or app icons without session cookies.

Because Penge handles private household financial data behind OAuth, adding PWA
support touches two security boundaries: what static assets may be fetched
unauthenticated at the edge, and whether the browser caches authenticated
responses locally.

## Decision Drivers

- Allow installing Penge cleanly on Android (Chrome, Firefox, Edge) and iOS /
  iPadOS (Safari "Add to Home Screen") with the Chomsky Fraktur `P` icon,
  standalone chrome, and dark/light status-bar color sync.
- Never persist private financial API responses, HTML documents, or Ask Penge
  transcripts in Service Worker Cache Storage.
- Never interfere with `oauth2-proxy` redirects, Enable Banking `/eb/callback`,
  or `/ask/api/` SSE streams.
- Keep the unauthenticated surface on the host nginx reverse proxy strictly
  limited to non-sensitive static manifest and icon files, with zero SPA
  fallback on missing files.

## Considered Options

1. **Installable network-only PWA + strict static manifest/icon edge allowlist**
   — Ship `manifest.webmanifest`, 192/512/maskable Fraktur `P` PNG icons,
   iOS/Android meta tags, dynamic `theme-color` sync, and a minimal
   network-only `sw.js` with no `fetch` listener and no `CacheStorage` usage.
   Allowlist only the 7 static manifest/icon paths outside `auth_request` in
   host nginx, and serve those paths with `try_files $uri =404` inside the
   WebUI container.
2. **Offline-first PWA with Workbox precaching and runtime API caching** —
   Cache the app shell and/or JSON responses for offline viewing.
3. **Native Android/iOS wrapper or mobile app** — Explicitly out of scope per
   `AGENTS.md`.

## Decision

We choose **Option 1: installable network-only PWA with a strict static
manifest/icon allowlist**.

- `apps/web/public/manifest.webmanifest` declares `"display": "standalone"`,
  `"orientation": "any"`, `"start_url": "/"`, `"scope": "/"`, dark theme
  colors (`#111111`), and separate `"any"` (`icon-192.png`, `icon-512.png`) and
  `"maskable"` (`icon-maskable-512.png`) icons derived from the Chomsky Fraktur
  `P` mark ([ADR-0068](0068-blackletter-wordmark-font.md)).
- `apps/web/index.html` links `/manifest.webmanifest`, enables
  `viewport-fit=cover`, sets iOS/Android web-app metadata (`Penge`,
  `apple-mobile-web-app-status-bar-style=default`), and declares
  `<meta name="theme-color">`, which `apps/web/src/theme/index.ts` keeps in
  sync with the active light (`#fafaf8`) or dark (`#111111`) theme.
- `apps/web/public/sw.js` registers only `install` (`skipWaiting`) and
  `activate` (`clients.claim`) hooks.
  It uses no `CacheStorage` and registers no `fetch` listener, so browser
  navigation, OAuth redirects, and SSE streams bypass the worker completely.
  `/sw.js` stays behind `oauth2-proxy` and is served with
  `Cache-Control: no-cache`.
- `deploy/host/penge.nginx.conf` proxies only the 7 exact static brand/manifest
  files (`manifest.webmanifest`, `favicon.svg`, `favicon.ico`,
  `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`,
  `icon-maskable-512.png`) without `auth_request`, sending
  `X-Robots-Tag: noindex, nofollow` and `X-Content-Type-Options: nosniff`.
  Inside the WebUI container (`apps/web/nginx.conf`), those exact paths use
  `try_files $uri =404` so a missing asset can never fall back to `index.html`.

## Consequences

### Positive

- Android and iOS phones and tablets install Penge as a standalone app with
  proper Fraktur `P` adaptive/touch icons and matching light/dark system bars.
- Zero private balances, transactions, or chat transcripts are ever written to
  Service Worker Cache Storage.
- Zero risk of stale cached auth redirects or broken SSE streaming in Ask
  Penge.

### Negative

- Penge requires an active network connection and valid `oauth2-proxy` session
  to open; there is no offline read mode.
- The host nginx file on self-hosted servers must be updated once from
  `deploy/host/penge.nginx.conf` so unauthenticated manifest/icon fetches
  succeed during Home Screen installation.

### Neutral

- Re-authentication cadence in standalone mode follows the host
  `oauth2-proxy` cookie lifetime configuration.

## Alternatives in detail

### Offline-first Workbox caching

Storing financial JSON or HTML in browser Cache Storage creates stale-balance
hazards and leaves private household data persisted on disk after OAuth session
expiry or sign-out.
Intercepting `fetch` requests in a service worker behind `oauth2-proxy` also
introduces subtle redirect and SSE buffering failures for minimal benefit in a
home-finance cockpit.

### Native mobile apps

Out of scope in `AGENTS.md` and unnecessary when the responsive WebUI already
serves phone and tablet viewports cleanly.

## Links

- [ADR-0068](0068-blackletter-wordmark-font.md) — Chomsky blackletter wordmark
  and Fraktur `P` mark
- `apps/web/public/manifest.webmanifest`
- `apps/web/public/sw.js`
- `apps/web/nginx.conf`
- `deploy/host/penge.nginx.conf`
- [Modern WebUI](../web/modern-webui.md)
- [Self-hosted deploy and rollback](../runbook/host-deploy.md)
