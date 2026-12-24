/** Navigation shell: top bar, mobile navigation, settings menu, freshness. */
const shell = {
  nav: {
    overview: "Overview",
    performance: "Performance",
    spending: "Spending",
    planning: "Planning",
    ask: "Ask Penge",
    imports: "Imports",
    connections: "Connections",
    primary: "Primary",
    primaryMobile: "Primary (mobile)",
    more: "More",
    moreCurrent: "More, {{page}}",
    morePages: "More pages",
  },
  theme: {
    toLight: "Switch to light theme",
    toDark: "Switch to dark theme",
  },
  demo: {
    long: "Demo data",
    short: "Demo",
  },
  settings: {
    label: "Settings",
    current: "Settings, {{page}}",
    displayCurrency: "Display currency",
    currencySaveFailed: "This browser could not save your currency preference.",
    language: "Language",
    languageAuto: "Automatic ({{language}})",
    languageSaveFailed: "This browser could not save your language preference.",
    dataSources: "Data sources",
  },
  languages: {
    en: "English",
    de: "Deutsch",
  },
  freshness: {
    checking: "Checking data…",
    checkingShort: "Checking…",
    unreachable: "Read API unreachable",
    empty: "Marts are empty",
    asOf: "Data as of {{date}}",
  },
} as const;

export default shell;
