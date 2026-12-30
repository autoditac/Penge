/** Translation catalogue parity, language detection, and German formatting.
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { accountKindLabel, assetClassLabel } from "../src/accountKinds";
import { i18n } from "../src/i18n";
import { localizeChartOption } from "../src/components/EChart";
import { displayIsoDate } from "../src/i18n/format";
import { browserLanguage } from "../src/i18n/languageSetting";
import type { TooltipComponentOption } from "echarts/components";
import type { EChartOption } from "../src/components/EChart";
import { formatExactSourceAmount, formatHouseholdSourceAmount } from "../src/household/money";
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

  it("never names a Trans placeholder after an HTML void element", () => {
    // Trans parses <link>…</link> as a childless void element and drops its text.
    const voidElements = new Set(
      "area base br col embed hr img input link meta param source track wbr".split(" "),
    );
    for (const [key, text] of Object.keys(en).flatMap((namespace) =>
      entries(en[namespace as keyof typeof en] as Catalog, `${namespace}:`),
    )) {
      for (const [, tag = ""] of text.matchAll(/<\/?(\w+)/g)) {
        expect(voidElements.has(tag.toLowerCase()), `${key} uses <${tag}>`).toBe(false);
      }
    }
  });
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
    expect(assetClassLabel("security")).toBe("Securities");
    await i18n.changeLanguage("de");
    expect(accountKindLabel("checking")).toBe("Girokonto");
    expect(accountKindLabel("ratepension")).toBe("Ratepension");
    expect(assetClassLabel("fund")).toBe("Fonds");
    expect(assetClassLabel("security")).toBe("Wertpapiere");
    expect(accountKindLabel("opsparingskonto")).toBe("opsparingskonto");
    expect(assetClassLabel("crypto")).toBe("crypto");
  });
});

describe("exact source amounts", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("keeps every stored digit, in German number style when German", async () => {
    expect(formatExactSourceAmount("-12.50", "EUR")).toBe("-12.50 EUR");
    await i18n.changeLanguage("de");
    expect(formatExactSourceAmount("-12.50", "EUR")).toBe("-12,50 EUR");
    expect(formatExactSourceAmount("-0.01", "DKK")).toBe("-0,01 DKK");
    expect(formatExactSourceAmount("1234567.891", "EUR")).toBe("1.234.567,891 EUR");
    expect(formatExactSourceAmount("not-a-number", "EUR")).toBe("not-a-number EUR");
  });

  it("formats foreign-currency household amounts exactly too", async () => {
    expect(formatHouseholdSourceAmount("1234.5", "USD")).toBe("1234.5 USD");
    await i18n.changeLanguage("de");
    expect(formatHouseholdSourceAmount("1234.5", "USD")).toBe("1.234,5 USD");
  });
});

describe("chart tooltips", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  const tooltipOf = (option: EChartOption): TooltipComponentOption => {
    const { tooltip } = localizeChartOption(option);
    if (tooltip === undefined || Array.isArray(tooltip)) {
      throw new Error("expected a single tooltip");
    }
    return tooltip;
  };

  it("leaves English chart options untouched", () => {
    const option: EChartOption = { tooltip: { trigger: "axis" } };
    expect(localizeChartOption(option)).toBe(option);
  });

  it("gives German tooltips German separators with every digit ECharts shows", async () => {
    await i18n.changeLanguage("de");
    const valueFormatter = tooltipOf({ tooltip: { trigger: "axis" } }).valueFormatter;

    expect(valueFormatter?.(1234567.891, 0)).toBe("1.234.567,891");
    expect(valueFormatter?.(-0.5, 0)).toBe("-0,5");
    expect(valueFormatter?.(null, 0)).toBe("-");
  });

  it("keeps a chart's own tooltip formatters in German", async () => {
    await i18n.changeLanguage("de");
    const own = (): string => "own";

    expect(tooltipOf({ tooltip: { valueFormatter: own } }).valueFormatter).toBe(own);
    expect(tooltipOf({ tooltip: { formatter: own } }).valueFormatter).toBeUndefined();
  });
});
