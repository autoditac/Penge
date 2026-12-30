/** @vitest-environment node */
import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";
import { z } from "zod";

const ManifestIconSchema = z.object({
  src: z.string().startsWith("/"),
  sizes: z.string().regex(/^\d+x\d+$/),
  type: z.literal("image/png"),
  purpose: z.enum(["any", "maskable"]),
});

const ManifestSchema = z.object({
  id: z.literal("/"),
  name: z.string().min(1),
  short_name: z.string().min(1),
  description: z.string().min(1),
  start_url: z.literal("/"),
  scope: z.literal("/"),
  display: z.literal("standalone"),
  orientation: z.literal("any"),
  background_color: z.string().regex(/^#[0-9a-f]{6}$/),
  theme_color: z.string().regex(/^#[0-9a-f]{6}$/),
  icons: z.array(ManifestIconSchema).min(3),
});

function pngDimensions(bytes: Buffer): { width: number; height: number } {
  // PNG magic signature + IHDR chunk dimensions at offsets 16..24.
  expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(bytes.subarray(12, 16).toString("ascii")).toBe("IHDR");
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

describe("PWA manifest, icons, service worker, and container nginx config", () => {
  it("wires manifest and mobile standalone meta tags in index.html", async () => {
    const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
    expect(html).toContain('content="width=device-width, initial-scale=1.0, viewport-fit=cover"');
    expect(html).toContain('<meta name="theme-color" content="#111111" />');
    expect(html).toContain('<meta name="apple-mobile-web-app-capable" content="yes" />');
    expect(html).toContain('<meta name="mobile-web-app-capable" content="yes" />');
    expect(html).toContain(
      '<meta name="apple-mobile-web-app-status-bar-style" content="default" />',
    );
    expect(html).toContain('<meta name="apple-mobile-web-app-title" content="Penge" />');
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
  });

  it("ships a valid manifest and matching PNG icons for Android and iOS", async () => {
    const raw = await readFile(new URL("../public/manifest.webmanifest", import.meta.url), "utf8");
    const manifest = ManifestSchema.parse(JSON.parse(raw));

    const expectedIcons = [
      { src: "/icon-192.png", width: 192, height: 192, purpose: "any" },
      { src: "/icon-512.png", width: 512, height: 512, purpose: "any" },
      { src: "/icon-maskable-512.png", width: 512, height: 512, purpose: "maskable" },
    ] as const;

    for (const expected of expectedIcons) {
      const entry = manifest.icons.find(
        (icon) => icon.src === expected.src && icon.purpose === expected.purpose,
      );
      expect(entry).toBeDefined();
      expect(entry?.sizes).toBe(`${expected.width}x${expected.height}`);

      const bytes = await readFile(new URL(`../public${expected.src}`, import.meta.url));
      expect(pngDimensions(bytes)).toEqual({ width: expected.width, height: expected.height });
    }
  });

  it("ships a network-only service worker that never caches financial data or intercepts fetches", async () => {
    const sw = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
    expect(sw).toContain('addEventListener("install"');
    expect(sw).toContain('addEventListener("activate"');
    expect(sw).not.toMatch(/caches\b/);
    expect(sw).not.toMatch(/addEventListener\(["']fetch["']/);
  });

  it("serves manifest and sw.js uncached and prevents index.html fallback on static icons", async () => {
    const nginx = await readFile(new URL("../nginx.conf", import.meta.url), "utf8");
    expect(nginx).toContain("location = /manifest.webmanifest");
    expect(nginx).toContain("default_type application/manifest+json;");
    expect(nginx).toContain("location = /sw.js");
    expect(nginx).toContain('add_header Cache-Control "no-cache" always;');
    expect(nginx).toContain("try_files $uri =404;");
  });

  it("applies safe-area insets to the shared header and main shell bounds", async () => {
    const shell = await readFile(new URL("../src/shell/AppShell.tsx", import.meta.url), "utf8");
    expect(shell).toContain("env(safe-area-inset-left, 0px)");
    expect(shell).toContain("env(safe-area-inset-right, 0px)");
    expect(shell).toContain("env(safe-area-inset-top, 0px)");
    expect(shell).toContain("env(safe-area-inset-bottom, 0px)");
  });
});
