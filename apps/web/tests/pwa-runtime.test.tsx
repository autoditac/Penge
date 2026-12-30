/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

import { registerServiceWorker, syncThemeColor } from "../src/pwa";
import { paletteTokens } from "../src/theme/tokens";

describe("PWA runtime helpers", () => {
  afterEach(() => {
    document.head.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("syncs meta[name=theme-color] to dark and light palette backgrounds", () => {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.content = "#000000";
    document.head.appendChild(meta);

    syncThemeColor("light");
    expect(meta.getAttribute("content")).toBe(paletteTokens.light.background);

    syncThemeColor("dark");
    expect(meta.getAttribute("content")).toBe(paletteTokens.dark.background);
  });

  it("is a safe no-op when meta[name=theme-color] is absent", () => {
    expect(() => syncThemeColor("dark")).not.toThrow();
  });

  it("registers /sw.js only in production builds", () => {
    const register = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { register },
    });

    registerServiceWorker(false);
    expect(register).not.toHaveBeenCalled();

    registerServiceWorker(true);
    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith("/sw.js", { scope: "/" });
  });

  it("swallows service worker registration failures gracefully", async () => {
    const register = vi.fn().mockRejectedValue(new Error("blocked"));
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { register },
    });

    expect(() => registerServiceWorker(true)).not.toThrow();
    await Promise.resolve();
    expect(register).toHaveBeenCalledTimes(1);
  });
});
