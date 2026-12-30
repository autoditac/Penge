/** Progressive Web App helpers: browser chrome theme-color sync and SW registration. */

import { paletteTokens } from "./theme/tokens";
import type { ThemeMode } from "./theme/tokens";

/** Keeps `<meta name="theme-color">` aligned with the active Penge theme so
 * mobile browser bars and standalone PWA status bars match light/dark mode. */
export function syncThemeColor(theme: ThemeMode): void {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta !== null) {
    meta.setAttribute("content", paletteTokens[theme].background);
  }
}

/** Registers the minimal network-only service worker in production builds.
 * Registration is best-effort so private browsing or restricted WebViews
 * never prevent the app from booting. */
export function registerServiceWorker(isProduction: boolean = import.meta.env.PROD): void {
  if (!isProduction || typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return;
  }

  const register = (): void => {
    void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      // Service worker registration is optional enhancement only.
    });
  };

  if (document.readyState === "complete") {
    register();
  } else {
    window.addEventListener("load", register, { once: true });
  }
}
