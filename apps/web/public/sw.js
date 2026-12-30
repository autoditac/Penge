// Minimal network-only service worker for PWA installability (ADR-0078).
// Financial data and HTML responses are intentionally never cached in
// Cache Storage, and no fetch listener is registered so OAuth redirects
// and SSE streams bypass the worker completely.

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});
