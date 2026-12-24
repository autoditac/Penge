/** Translation catalogue parity, language detection, and German formatting.
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { accountKindLabel, assetClassLabel } from "../src/accountKinds";
import { i18n } from "../src/i18n";
import { displayIsoDate } from "../src/i18n/format";
import { browserLanguage } from "../src/i18n/languageSetting";
import { de, en } from "../src/i18n/resources";
import { formatMoney, formatShare, formatSignedMoney } from "../src/money";

type Catalog = { readonly [key: string]: string | Catalog };

function entries(catalog: Catalog, prefix = ""): [string, string][] {
  return Object.entries(catalog).flatMap(([key, value]) =>
    typeof value === "string"
      ? [[`${prefix}${key}`, value] as [string, string]]
      : entries(value, `${prefix}${key}.`),
  );
}

function tokens(text: string): string[] {
  const placeholders = text.match(/\{\{\s*[\w.]+\s*\}\}/g) ?? [];
  const tags = text.match(/<\/?\w+\s*\/?>/g) ?? [];
  return [...placeholders, ...tags].map((token) => token.replace(/\s+/g, "")).sort();
}

function mockBrowserLanguages(languages: readonly string[]): void {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(languages);
  vi.spyOn(navigator, "language", "get").mockReturnValue(languages[0] ?? "");
}

describe("translation catalogues", () => {
  it.each(Object.keys(en) as (keyof typeof en)[])(
    "German %s has every English key with the same placeholders and markup",
    (namespace) => {
      const english = new Map(entries(en[namespace] as Catalog));
      const german = new Map(entries(de[namespace] as Catalog));
      expect([...german.keys()].sort()).toEqual([...english.keys()].sort());
      for (const [key, text] of english) {
        const translated = german.get(key) ?? "";
        expect(translated.trim(), `${namespace}:${key}`).not.toBe("");
        expect(tokens(translated), `${namespace}:${key}`).toEqual(tokens(text));
      }
    },
  );
});

describe("language detection", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    await i18n.changeLanguage("en");
  });

  it.each([
    [["de-DE", "en-US"], "de"],
    [["de-AT"], "de"],
    [["da-DK", "de-DE"], "de"],
    [["fr-FR"], "en"],
    [["en-GB", "de-DE"], "en"],
  ] as const)("resolves browser languages %j to %s", async (languages, expected) => {
    mockBrowserLanguages(languages);
    await i18n.changeLanguage();
    expect(i18n.resolvedLanguage).toBe(expected);
    expect(browserLanguage()).toBe(expected);
  });

  it("prefers a language saved in this browser over the browser preference", async () => {
    mockBrowserLanguages(["de-DE"]);
    window.localStorage.setItem("penge-webui-language", "en");
    await i18n.changeLanguage();
    expect(i18n.resolvedLanguage).toBe("en");
  });
});

describe("locale-aware formatting", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("keeps the established English formats", () => {
    expect(formatMoney(1250819, "EUR")).toBe("€1,250,819");
    expect(displayIsoDate("2026-04-29")).toBe("2026-04-29");
  });

  it("formats money, shares and dates the German way", async () => {
    await i18n.changeLanguage("de");
    expect(formatMoney(1250819, "EUR")).toBe("1.250.819\u00a0€");
    expect(formatSignedMoney(-420, "DKK")).toBe("-420\u00a0DKK");
    expect(formatShare(0.469)).toBe("46,9\u00a0%");
    expect(displayIsoDate("2026-04-29")).toBe("29.04.2026");
    expect(displayIsoDate("2026-04-29T10:00:00Z")).toBe("2026-04-29T10:00:00Z");
  });
});

describe("kind labels", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("names known account and instrument kinds and keeps unknown ones as stored", async () => {
    expect(accountKindLabel("real_estate")).toBe("Real estate");
    await i18n.changeLanguage("de");
    expect(accountKindLabel("checking")).toBe("Girokonto");
    expect(accountKindLabel("ratepension")).toBe("Ratepension");
    expect(assetClassLabel("fund")).toBe("Fonds");
    expect(accountKindLabel("opsparingskonto")).toBe("opsparingskonto");
    expect(assetClassLabel("crypto")).toBe("crypto");
  });
});
