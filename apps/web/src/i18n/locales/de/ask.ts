import type { Translation } from "../../types";
import type en from "../en/ask";

const ask: Translation<typeof en> = {
  page: {
    title: "Frag Penge",
    history: "Verlauf",
    newChat: "Neuer Chat",
    signOut: "Abmelden",
    transcript: "Gesprächsverlauf",
    answerUpdates: "Neues in der Antwort",
    answerStatus: "Status der Antwort",
  },
  history: {
    title: "Gespräche",
    close: "Verlauf schließen",
    loading: "Lade Gespräche…",
    empty: "Noch keine gespeicherten Gespräche.",
    loadFailed: "Gesprächsverlauf konnte nicht geladen werden.",
    deleteFailed: "Gespräch konnte nicht gelöscht werden.",
    deleteAction: "Gespräch {{title}} löschen",
    messages_one: "{{count}} Nachricht",
    messages_other: "{{count}} Nachrichten",
  },
  suggestions: {
    heading: "Frag Penge",
    lead: "Stell Fragen zu Konten, Depot, Ausgaben, Altersvorsorge oder aktuellen DK/DE-Steuerregeln.",
    groupLabel: "Vorgeschlagene Fragen",
    items: {
      netWorthYtd: {
        title: "Nettovermögen dieses Jahr",
        prompt:
          "Wie hat sich unser Nettovermögen in diesem Jahr in EUR und DKK entwickelt, und welche Konten haben den größten Beitrag geleistet?",
      },
      portfolioPerformance: {
        title: "Depot & Rendite",
        prompt:
          "Zeig unsere aktuellen Positionen bei Nordnet, PFA und Growney sowie die zeitgewichtete Rendite (TWR) in diesem Jahr.",
      },
      spendingDrivers: {
        title: "Ausgaben & Überschuss",
        prompt:
          "Was waren unsere größten Ausgabenkategorien und laufenden Kostentreiber in den letzten 3 Monaten, und wie hoch war unser Überschuss?",
      },
      pfaPension: {
        title: "PFA-Rente & Projektion",
        prompt:
          "Fasse unsere PFA-Altersvorsorge zusammen: Stand, PAL-Skat, jährliche Kosten (ÅOK/ÅOP) und projizierte Auszahlungen ab 2045.",
      },
      dkDeTaxCheck: {
        title: "DK/DE-Steuercheck",
        prompt:
          "Prüfe unsere Bestände anhand der aktuellen dänischen Aktiesparekonto-Grenze, Lagerbeskatning-Regeln und deutschen Vorabpauschale.",
      },
      idleCash: {
        title: "Liquidität & Bargeldreserve",
        prompt:
          "Wie viel Liquidität liegt aktuell auf allen Bank- und Verrechnungskonten in EUR und DKK, und wie viele Monate Haushaltsausgaben deckt das ab?",
      },
    },
  },
  notice: {
    notSetUp: "Frag Penge ist hier nicht eingerichtet.",
    connecting: "Verbinde…",
    unreachable: "Frag Penge ist nicht erreichbar.",
    turnedOff: "Frag Penge ist auf dem Server ausgeschaltet.",
    signInNotSetUp: "Die Anmeldung ist auf dem Server nicht eingerichtet.",
    localSignIn: "Melde dich mit gh auth login an und versuche es dann erneut.",
    localSignInExpired:
      "Deine Anmeldung ist abgelaufen. Melde dich mit gh auth login an und versuche es dann erneut.",
    signIn: "Melde dich an, um Fragen zu stellen.",
    expired: "Deine Anmeldung ist abgelaufen.",
    unavailable: "Frag Penge ist gerade nicht verfügbar.",
    ready: "Gespräche werden für dein Konto gespeichert und als Kontext für Rückfragen genutzt.",
    signInAction: "Anmelden",
    signInAgainAction: "Erneut anmelden",
  },
  live: {
    configInvalid: "Die Chat-Einstellungen von Frag Penge sind ungültig.",
    unreachable: "Frag Penge ist nicht erreichbar, daher sind Fragen gerade pausiert.",
    signOutFailed: "Die Abmeldung wurde nicht abgeschlossen, daher sind Fragen gerade pausiert.",
    retrySignOut: "Abmelden erneut versuchen",
  },
  composer: {
    placeholder: "Frag nach Kontoständen, Planung oder Abdeckung der Belege",
    label: "Frag Penge",
    stop: "Stoppen",
    sendTooltip: "Senden (Enter)",
    send: "Senden",
    hint: "Enter sendet, Umschalt+Enter fügt eine Zeile ein.",
  },
  turn: {
    youAsked: "Deine Frage:",
    working: "Penge arbeitet…",
    copied: "Kopiert",
    copy: "Antwort kopieren",
    cancelled:
      "Antwort abgebrochen. Die Teilantwort und ihre Quellen bleiben sichtbar, bis du es erneut versuchst.",
    interrupted:
      "Verbindung unterbrochen. Verbinde dich neu, um eine neue, begrenzte Sitzung zu starten.",
    interruptedBlocked:
      "Verbindung unterbrochen. Verbinde dich neu, sobald dein Konto und der Chat-Dienst bereit sind.",
    notPersisted: "Es wurde kein Verlauf gespeichert.",
    reconnect: "Neu verbinden",
  },
  status: {
    streaming: "Antwort wird geschrieben",
    incomplete: "Antwort unvollständig",
    ready: "Antwort fertig",
    needsReview: "Antwort bitte prüfen",
    stopped: "Antwort gestoppt",
    interrupted: "Antwort unterbrochen",
  },
  errorTitles: {
    localSignInRequired: "Lokale Anmeldung nötig",
    signInExpired: "Anmeldung abgelaufen",
    unavailable: "Frag Penge ist gerade nicht verfügbar",
    rateLimit: "Chat-Limit erreicht",
    interrupted: "Verbindung unterbrochen",
    dataMissing: "Benötigte Quelldaten fehlen",
    missingFx: "Belege für den EUR/DKK-Wechselkurs fehlen",
    toolTimeout: "Belegabfrage hat zu lange gedauert",
    cancelUnconfirmed: "Abbruch konnte nicht bestätigt werden",
    unsupportedStream: "Antwort in unbekanntem Format",
  },
  localErrors: {
    cancelUnconfirmed:
      "Der Server konnte den Abbruch nicht bestätigen. Die lokale Verbindung wurde geschlossen; verbinde dich neu, bevor du wieder fragst.",
    unsupportedStream:
      "Die Antwort passt nicht zum Protokoll 1.0 von Frag Penge. Verbinde dich neu, sobald das Backend aktualisiert ist.",
  },
  tools: {
    using_one: "Führe {{count}} Belegabfrage aus…",
    using_other: "Führe {{count}} Belegabfragen aus…",
    used_one: "{{count}} Belegabfrage ausgeführt",
    used_other: "{{count}} Belegabfragen ausgeführt",
    unclear: "Ergebnis unklar",
    groupStatus: {
      interrupted: "unterbrochen",
      running: "läuft",
      complete: "fertig",
      failed: "fehlgeschlagen",
      partlyFailed: "teilweise fehlgeschlagen",
    },
    counts: {
      complete: "{{count}} fertig",
      failed: "{{count}} fehlgeschlagen",
      interrupted: "{{count}} unterbrochen",
      running: "{{count}} laufend",
    },
    callsAnswerWide:
      "{{calls}} Aufrufe in dieser Antwort: {{counts}}. Die Ergebnisse lassen sich nicht einzelnen Aufrufen zuordnen.",
    calls: "{{calls}} Aufrufe: {{counts}}",
    names: {
      query_net_worth: "Nettovermögen abfragen",
      query_cashflow: "Einnahmen und Ausgaben abfragen",
      query_positions: "Positionen abfragen",
      query_returns: "Renditen abfragen",
      query_investment_transactions: "Wertpapierumsätze abfragen",
      query_pfa_policy: "PFA-Altersvorsorge abfragen",
      query_household_report: "Haushaltsbericht abfragen",
      search_household_transactions: "Umsätze des Haushalts suchen",
      get_household_transaction_detail: "Umsatzdetails abrufen",
      get_household_taxonomy_summary: "Kategorienübersicht abrufen",
      get_household_rule_summary: "Regelübersicht abrufen",
      get_household_merchant_summary: "Händlerübersicht abrufen",
      get_merchant_reference_status: "Status der Händlerreferenz abrufen",
      search_merchant_reference: "Händlerreferenz suchen",
      get_source_coverage: "Quellenabdeckung prüfen",
      compute_tax_year: "Steuerjahr berechnen",
      run_scenario: "Szenario durchrechnen",
      answer_planning_question: "Planungsfrage beantworten",
      search_documents: "Dokumente durchsuchen",
      list_knowledge_concepts: "Haushaltswissen (OKF) durchsuchen",
      read_knowledge_concept: "Haushaltswissen (OKF) lesen",
      suggest_import_mapping: "Importzuordnung vorschlagen",
      web_search: "Websuche",
      web_fetch: "Webseite abrufen",
      skill: "Finanz-Skill laden",
      task: "Isolierte Steuerrecherche",
    },
  },
  sources: {
    summary_one: "{{count}} Quelle",
    summary_other: "{{count}} Quellen",
    attention_one: "{{count}} braucht Aufmerksamkeit",
    attention_other: "{{count}} brauchen Aufmerksamkeit",
    allGood: "alle aktuell, vollständig abgedeckt",
    label: "Quellen der Antwort",
    coverage: {
      full: "vollständig",
      partial: "unvollständig",
      missing: "fehlt",
    },
    freshness: {
      fresh: "aktuell",
      stale: "veraltet",
      missing: "fehlt",
    },
    mixedCurrency: "gemischt",
    assumptions: "Annahmen und Grenzen",
  },
  markdown: {
    table: "Tabelle",
    code: "Code",
  },
  errors: {
    baseUrlEmpty: "Die Chat-Adresse von Frag Penge ist leer.",
    baseUrlCrossOrigin:
      "Die Chat-Adresse von Frag Penge muss denselben Ursprung wie diese App verwenden.",
    authStatusFailed: "Der Anmeldestatus von Frag Penge konnte nicht geladen werden.",
    unlinkFailed: "Das GitHub-Konto konnte nicht getrennt werden.",
    streamIncomplete: "Die Antwort brach mitten in einem Ereignis ab.",
    idleTimeout:
      "Die Verbindung zu Frag Penge liefert keine Daten mehr. Verbinde dich neu, um es noch einmal zu versuchen.",
    terminalClose:
      "Die Antwort wurde nach dem letzten Ereignis nicht beendet. Verbinde dich neu, um es noch einmal zu versuchen.",
    startTimeout:
      "Frag Penge hat nicht rechtzeitig geantwortet. Verbinde dich neu, um es noch einmal zu versuchen.",
    bodyUnavailable: "Die Antwort von Frag Penge war nicht verfügbar.",
    endedEarly: "Die Verbindung zu Frag Penge endete, bevor die Antwort fertig war.",
    interrupted:
      "Die Verbindung zu Frag Penge wurde unterbrochen. Verbinde dich neu, um es noch einmal zu versuchen.",
    stopFailed: "Der Server hat den Abbruch bei Frag Penge nicht bestätigt.",
    modelUnavailable:
      "Das Antwortmodell ist für dieses Konto nicht verfügbar. Versuche es später noch einmal.",
    authExpired: "Deine Anmeldung ist abgelaufen. Melde dich erneut an, um weiterzumachen.",
    authUnverified:
      "Deine Anmeldung konnte nicht bestätigt werden. Melde dich erneut an, um weiterzumachen.",
    rateLimit:
      "Lass laufende Antworten erst fertig werden oder warte kurz, bevor du es erneut versuchst.",
    toolTimeout: "Die Belegabfrage hat zu lange gedauert; die Antwort wurde nicht fertig.",
    couldNotStart: "Der Dienst von Frag Penge konnte diese Antwort nicht starten.",
  },
};

export default ask;
