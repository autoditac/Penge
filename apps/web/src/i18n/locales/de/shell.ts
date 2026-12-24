import type { Translation } from "../../types";
import type en from "../en/shell";

const shell: Translation<typeof en> = {
  nav: {
    overview: "Übersicht",
    performance: "Rendite",
    spending: "Ausgaben",
    planning: "Planung",
    ask: "Frag Penge",
    imports: "Importe",
    connections: "Verbindungen",
    primary: "Hauptnavigation",
    primaryMobile: "Hauptnavigation (mobil)",
    more: "Mehr",
    moreCurrent: "Mehr, {{page}}",
    morePages: "Weitere Seiten",
  },
  theme: {
    toLight: "Zum hellen Design wechseln",
    toDark: "Zum dunklen Design wechseln",
  },
  demo: {
    long: "Demodaten",
    short: "Demo",
  },
  settings: {
    label: "Einstellungen",
    current: "Einstellungen, {{page}}",
    displayCurrency: "Anzeigewährung",
    currencySaveFailed: "Dieser Browser konnte die Währung nicht speichern.",
    language: "Sprache",
    languageAuto: "Automatisch ({{language}})",
    languageSaveFailed: "Dieser Browser konnte die Sprache nicht speichern.",
    dataSources: "Datenquellen",
  },
  languages: {
    en: "English",
    de: "Deutsch",
  },
  freshness: {
    checking: "Prüfe Daten…",
    checkingShort: "Prüfe…",
    unreachable: "Lese-API nicht erreichbar",
    empty: "Noch keine Auswertungen",
    asOf: "Daten vom {{date}}",
  },
};

export default shell;
