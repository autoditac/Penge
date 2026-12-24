/** Browser-local UI language choice: Automatic, Deutsch, or English. */

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { currentLanguage, isLanguage, languageStorageKey } from "./index";
import type { Language } from "./index";

export type LanguageChoice = "auto" | Language;

export type LanguageSetting = {
  readonly choice: LanguageChoice;
  /** What "Automatic" resolves to from the browser's preferred languages. */
  readonly browserLanguage: Language;
  readonly language: Language;
  readonly setChoice: (next: LanguageChoice) => void;
  readonly saveFailed: boolean;
};

const LanguageSettingContext = createContext<LanguageSetting>({
  choice: "auto",
  browserLanguage: "en",
  language: "en",
  setChoice: () => undefined,
  saveFailed: false,
});

/** The first supported language in the browser's preference list, else English. */
export function browserLanguage(): Language {
  if (typeof navigator === "undefined") {
    return "en";
  }
  const preferred = navigator.languages.length > 0 ? navigator.languages : [navigator.language];
  for (const tag of preferred) {
    const base = tag.split("-")[0]?.toLowerCase();
    if (isLanguage(base)) {
      return base;
    }
  }
  return "en";
}

function readStoredChoice(): LanguageChoice {
  try {
    const stored = window.localStorage.getItem(languageStorageKey);
    return isLanguage(stored) ? stored : "auto";
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    return "auto";
  }
}

export function LanguageSettingProvider({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const { i18n } = useTranslation();
  const [choice, setStoredChoice] = useState(readStoredChoice);
  const [saveFailed, setSaveFailed] = useState(false);

  const setChoice = useCallback(
    (next: LanguageChoice): void => {
      setStoredChoice(next);
      try {
        if (next === "auto") {
          window.localStorage.removeItem(languageStorageKey);
        } else {
          window.localStorage.setItem(languageStorageKey, next);
        }
        setSaveFailed(false);
      } catch (error) {
        if (!(error instanceof DOMException)) throw error;
        setSaveFailed(true);
      }
      void i18n.changeLanguage(next === "auto" ? browserLanguage() : next);
    },
    [i18n],
  );

  const language = isLanguage(i18n.resolvedLanguage) ? i18n.resolvedLanguage : currentLanguage();
  const value = useMemo(
    () => ({ choice, browserLanguage: browserLanguage(), language, setChoice, saveFailed }),
    [choice, language, setChoice, saveFailed],
  );
  return (
    <LanguageSettingContext.Provider value={value}>{children}</LanguageSettingContext.Provider>
  );
}

export function useLanguageSetting(): LanguageSetting {
  return useContext(LanguageSettingContext);
}
