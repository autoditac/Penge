/** Browser-local display currency for converted reporting values (ADR-0065).
 *
 * Reports read the matching API leg (`*_eur` or `*_dkk`); native account and
 * transaction amounts keep their own currency. A missing conversion stays
 * missing; the other currency is never substituted.
 */

import { createContext, useCallback, useContext, useMemo, useState } from "react";

import type { Currency } from "./money";

const storageKey = "penge-webui-display-currency";

export type DisplayCurrencySetting = {
  readonly currency: Currency;
  readonly setCurrency: (next: Currency) => void;
  readonly saveFailed: boolean;
};

const DisplayCurrencyContext = createContext<DisplayCurrencySetting>({
  currency: "EUR",
  setCurrency: () => undefined,
  saveFailed: false,
});

function readStoredCurrency(): Currency {
  try {
    return window.localStorage.getItem(storageKey) === "DKK" ? "DKK" : "EUR";
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    return "EUR";
  }
}

export function DisplayCurrencyProvider({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const [currency, setStoredCurrency] = useState(readStoredCurrency);
  const [saveFailed, setSaveFailed] = useState(false);

  const setCurrency = useCallback((next: Currency): void => {
    setStoredCurrency(next);
    try {
      window.localStorage.setItem(storageKey, next);
      setSaveFailed(false);
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      setSaveFailed(true);
    }
  }, []);

  const value = useMemo(
    () => ({ currency, setCurrency, saveFailed }),
    [currency, setCurrency, saveFailed],
  );
  return (
    <DisplayCurrencyContext.Provider value={value}>{children}</DisplayCurrencyContext.Provider>
  );
}

/** The currency converted reporting values are shown in. */
export function useDisplayCurrency(): Currency {
  return useContext(DisplayCurrencyContext).currency;
}

/** The display currency together with its setter, for settings controls. */
export function useDisplayCurrencySetting(): DisplayCurrencySetting {
  return useContext(DisplayCurrencyContext);
}
