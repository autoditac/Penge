import type { Translation } from "../../types";
import type en from "../en/common";

const common: Translation<typeof en> = {
  actions: {
    retry: "Erneut versuchen",
    close: "Schließen",
  },
  accountKinds: {
    checking: "Girokonto",
    savings: "Sparkonto",
    investment: "Geldanlage",
    aktiedepot: "Aktiedepot",
    aktiesparekonto: "Aktiesparekonto (ASK)",
    ratepension: "Ratepension",
    livrente: "Livrente",
    aldersopsparing: "Aldersopsparing",
    pension: "Altersvorsorge",
    real_estate: "Immobilien",
  },
  assetClasses: {
    cash: "Guthaben",
    fund: "Fonds",
    etf: "ETFs",
    stock: "Aktien",
    security: "Wertpapiere",
    bond: "Anleihen",
    pension: "Altersvorsorge",
    real_estate: "Immobilien",
  },
  states: {
    loading: "Lade {{label}}…",
    loadFailed: "Laden fehlgeschlagen: {{label}}.",
    loadFailedHint:
      "Starte die Lese-API mit <cmd>just api-dev</cmd> oder setze <env>VITE_PENGE_DEMO=true</env> für synthetische Demodaten.",
    empty:
      "Noch keine Daten für {{label}}. Starte einen Import und einen dbt-Build, um die Auswertungen zu füllen.",
  },
  timeframe: {
    "this-month": "Dieser Monat",
    "last-month": "Letzter Monat",
    "this-year": "Dieses Jahr",
    "last-3-months": "Letzte 3 Monate",
    "last-12-months": "Letzte 12 Monate",
    all: "Alles",
    custom: "Eigener Zeitraum",
    range: "{{since}} bis {{until}}",
    from: "Von",
    to: "Bis",
    fromDate: "Startdatum",
    toDate: "Enddatum",
    bothDates: "Gib beide Daten ein.",
    order: "Das Startdatum muss vor dem Enddatum liegen oder gleich sein.",
  },
  refresh: {
    action: "Auswertungen aktualisieren",
    pending: "Auswertungen werden aktualisiert",
    pendingShort: "Aktualisiere…",
    building: "Auswertungen werden berechnet und geprüft",
    buildingProgress: "Auswertungen werden berechnet und geprüft…",
    done: "Auswertungen aktualisiert (Stand {{completedAt}}).",
  },
  apiErrors: {
    emptyPage:
      "Die Penge-API lieferte bei {{offset}} von {{total}} eine leere Seite für {{label}}.",
    unreachable: "Die Penge-API unter {{url}} ist nicht erreichbar: {{cause}}",
    httpStatus: "Die Penge-API antwortete mit {{status}} für {{path}}.",
    invalidJson: "Die Antwort der Penge-API für {{path}} ist kein gültiges JSON: {{cause}}",
    schemaMismatch:
      "Die Antwort der Penge-API für {{path}} passt nicht zum erwarteten Format: {{cause}}",
  },
};

export default common;
