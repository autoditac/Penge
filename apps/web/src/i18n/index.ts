/** WebUI translation setup (ADR-0069).
 *
 * All resources are bundled, so initialisation is synchronous and nothing is
 * fetched at runtime. The language comes from an explicit choice saved in this
 * browser, otherwise from the browser's preferred languages; anything that is
 * not German falls back to English. Detection results are never written back,
 * so "Automatic" keeps following the browser.
 */

import i18n from "i18next";
import LanguageDetector from "i18next-browser-languagedetector";
import { initReactI18next } from "react-i18next";

import { namespaces, resources } from "./resources";

export const supportedLanguages = ["en", "de"] as const;
export type Language = (typeof supportedLanguages)[number];

export const languageStorageKey = "penge-webui-language";

export function isLanguage(value: unknown): value is Language {
  return supportedLanguages.some((language) => language === value);
}

/** The active UI language, falling back to English before initialisation. */
export function currentLanguage(): Language {
  const resolved = i18n.resolvedLanguage;
  return isLanguage(resolved) ? resolved : "en";
}

function syncDocumentLanguage(): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = currentLanguage();
  }
}

void i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources,
    ns: namespaces,
    defaultNS: "common",
    fallbackLng: "en",
    supportedLngs: supportedLanguages,
    nonExplicitSupportedLngs: true,
    load: "languageOnly",
    initAsync: false,
    // React escapes rendered text; i18next must not escape it a second time.
    interpolation: { escapeValue: false },
    detection: {
      order: ["localStorage", "navigator"],
      lookupLocalStorage: languageStorageKey,
      caches: [],
    },
    react: { useSuspense: false },
  });

syncDocumentLanguage();
i18n.on("languageChanged", syncDocumentLanguage);

export { i18n };
