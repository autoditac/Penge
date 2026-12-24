import type { Translation } from "../../types";
import type en from "../en/connections";

const connections: Translation<typeof en> = {
  page: {
    title: "Bankverbindungen",
    description:
      "Verbinde eine Bank über Enable Banking, erteile die Freigabe einmal und synchronisiere dann bei Bedarf. Eine Freigabe gilt etwa 180 Tage; erneuere sie auf der Karte der Verbindung, wenn sie abläuft — die Verbindung behält ihre Konten und ihren Verlauf.",
  },
  disabled: {
    title: "Bankverbindungen sind in dieser Installation deaktiviert.",
    body: "Der Signaturschlüssel für Enable Banking ist hier nicht eingerichtet. Binde den Schlüssel ein und setze <code>ENABLEBANKING_APPLICATION_ID</code> + <code>ENABLEBANKING_KEY_PATH</code> in der API, oder setze <code>VITE_PENGE_DEMO=true</code> für einen Rundgang mit Beispieldaten.",
  },
  link: {
    eyebrow: "1 · Freigabe starten",
    title: "Bank verbinden",
    banksLabel: "Banken",
    bank: "Bank",
    belongsTo: "Gehört zu",
    belongsToPlaceholder: "z. B. Alex",
    detailOnlySuffix: " · nur Details",
    starting: "Starte…",
    startConsent: "Freigabe starten",
    paypalNote:
      "PayPal liefert nur Zahlungsdetails. Das Guthaben und die Zahlungen werden nicht als Haushalts-Cashflow erfasst; nicht zugeordnete Details müssen geprüft und einer Girokonto-Buchung zugeordnet werden, bevor sie zählen. PayPal wurde in dieser Installation noch nicht live freigegeben, daher sind der verfügbare Verlauf und die Händlerdetails noch nicht überprüft.",
    instructions:
      "Öffne die Freigabe-URL, melde dich bei der Bank an (SCA) und kopiere dann den <code>code</code> (und <code>state</code>) von der Rückrufseite in Schritt 2.",
    openConsentPage: "Freigabeseite öffnen",
    state: "state",
    validUntil: "gültig bis",
  },
  authorize: {
    notifyAuthorized: "{{bank}} ist freigegeben. Du kannst die Verbindung unten synchronisieren.",
    eyebrow: "2 · Rückrufcode bestätigen",
    title: "Freigabe abschließen",
    code: "Code",
    codePlaceholder: "?code=-Wert aus dem Rückruf",
    state: "State (optional)",
    statePlaceholder: "?state=-Wert",
    authorizing: "Bestätige…",
    authorize: "Bestätigen",
  },
  list: {
    title: "Verbindungen",
    label: "Verbindungen",
    demoData: "Demodaten",
    empty:
      "Noch keine Bankverbindungen. Starte oben eine Freigabe, um dein erstes Konto zu verbinden.",
  },
  card: {
    notifyPaymentDetails_one:
      "{{count}} Zahlungsdetail synchronisiert; es wurden keine Buchungen oder Kontostände hinzugefügt.",
    notifyPaymentDetails_other:
      "{{count}} Zahlungsdetails synchronisiert; es wurden keine Buchungen oder Kontostände hinzugefügt.",
    notifyImported: "{{transactions}} und {{snapshots}} importiert.",
    transactions_one: "{{count}} Umsatz",
    transactions_other: "{{count}} Umsätze",
    snapshots_one: "{{count}} Kontostand",
    snapshots_other: "{{count}} Kontostände",
    detailOnly: "nur Details",
    account: "Konto",
    noAccounts: "Noch keine Konten freigegeben.",
    lastSync: "Zuletzt synchronisiert",
    validUntil: "Gültig bis",
    syncing: "Synchronisiere…",
    syncDetails: "Details synchronisieren",
    syncNow: "Jetzt synchronisieren",
    restartConsent: "Freigabe neu starten",
    renewConsent: "Freigabe erneuern",
  },
  statuses: {
    authorized: "freigegeben",
    linking: "wird verbunden",
    expired: "abgelaufen",
    error: "Fehler",
  },
  syncStatuses: {
    ok: "ok",
    error: "Fehler",
  },
  psuTypes: {
    personal: "privat",
    business: "geschäftlich",
  },
  renew: {
    title: "Freigabe erneuern · {{bank}}",
    body: "Die Verbindung von {{entity}} behält ihre Konten und ihren Umsatzverlauf. Starte eine neue Freigabe, melde dich bei der Bank an und füge dann den <code>code</code> von der Rückrufseite ein.",
    notifyRenewed: "{{bank}} wurde erneuert. Synchronisiere jetzt, um neue Umsätze zu importieren.",
    stateHint: "State <code>{{state}}</code> wird für dich ausgefüllt.",
    cancel: "Abbrechen",
  },
  errorDetail: {
    summary: "Letzter Fehler in <code>{{step}}</code>",
    at: "am {{time}}",
  },
  demoErrors: {
    unknownProvider: "Unbekannter Anbieter: {{provider}}",
    connectionNotFound: "Verbindung nicht gefunden",
    noPending: "Keine offene Verbindung zum Bestätigen",
  },
};

export default connections;
