/** @vitest-environment node */
import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

describe("Penge Fraktur favicon assets", () => {
  it("wires SVG, ICO, and Apple touch icons in index.html and ships valid public assets", async () => {
    const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
    expect(html).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml" />');
    expect(html).toContain('<link rel="icon" href="/favicon.ico" sizes="any" />');
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');

    const svg = await readFile(new URL("../public/favicon.svg", import.meta.url), "utf8");
    expect(svg).toContain('viewBox="0 0 64 64"');
    expect(svg).toContain("prefers-color-scheme: dark");
    expect(svg).toContain("<path ");

    const ico = await readFile(new URL("../public/favicon.ico", import.meta.url));
    // ICO header starts with 0x00 0x00 0x01 0x00.
    expect([...ico.subarray(0, 4)]).toEqual([0x00, 0x00, 0x01, 0x00]);

    const appleTouch = await readFile(new URL("../public/apple-touch-icon.png", import.meta.url));
    // PNG magic signature.
    expect([...appleTouch.subarray(0, 8)]).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
  });
});
