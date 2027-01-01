import type { Translation } from "../../types";
import type en from "../en/wrapped";

const wrapped: Translation<typeof en> = {
  pageTitle: "Penge Wrapped",
  eyebrow: "Jahresrückblick",
  yearLabel: "Jahr",
  modeStory: "Story",
  modeSummary: "Alle Karten",
  prev: "Zurück",
  next: "Weiter",
  replay: "Nochmal",
  slideCounter: "{{current}} / {{total}}",
  keyboardHint: "Mit ← / → Tasten oder Wischen navigieren",
  loading: "Dein Penge Wrapped wird zusammengestellt…",
  empty: "Für {{year}} liegen noch keine Jahresdaten vor.",
  months: ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"],
  weekdays: ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"],
  assetClasses: {
    investments: "Wertpapiere",
    real_estate: "Immobilien",
    pension: "Altersvorsorge",
    cash: "Guthaben",
  },
  slides: {
    hero: {
      kicker: "Euer Vermögensjahr · {{year}}",
      title: "Ende {{year}} lag euer Nettovermögen bei",
      deltaLine: "{{delta}} ({{pct}}) seit {{startDate}}",
      peakLine: "Jahreshöchststand: {{peak}} am {{peakDate}}",
      coverageLine:
        "{{days}} Tage erfasst · {{txCount}} Bankbuchungen · {{classifiedPct}} % klassifiziert",
    },
    wealthEngine: {
      kicker: "Der Vermögensmotor",
      title: "Was euer Vermögen bewegt hat",
      contributions: "Netto-Einzahlungen",
      marketGain: "Marktwertzuwachs",
      investedTwrBadge: "Anlage-TWR (Wertpapiere & Pension): {{pct}}",
      twrBadge: "Gesamtvermögen-TWR: {{pct}}",
      marketMonthsHighlight:
        "Der Markt hat so viel verdient wie {{months}} Monate eurer gesamten Haushaltsausgaben.",
      bestAccountLabel: "Top-Performer {{year}}",
      bestAccountTwr: "{{pct}} TWR · Jahresendstand {{value}}",
      assetMixTitle: "Vermögensverteilung zum Jahresende",
    },
    cashflow: {
      kicker: "Cashflow & Sparrhythmus",
      title: "Ihr habt {{pct}} eures Einkommens gespart",
      titleNoRate: "Euer Cashflow {{year}}",
      income: "Gesamteinnahmen",
      spending: "Nettoausgaben",
      surplus: "Überschuss",
      avgMonthly: "Im Schnitt {{amount}} / Monat",
      peakMonth: "Teuerster Monat: {{month}} ({{amount}})",
      leanestMonth: "Sparsamster Monat: {{month}} ({{amount}})",
      monthlyTitle: "Monatliche Nettoausgaben",
    },
    spendingDna: {
      kicker: "Eure Ausgaben-DNA",
      title: "Wohin das Geld wirklich floss",
      topCategories: "Top-Ausgabenkategorien",
      txCount: "{{count}} Buchungen",
      mostFrequentLabel: "Häufigste Gewohnheit",
      mostFrequentBody: "{{name}} — {{count}}× ({{perWeek}}×/Woche)",
      mostVisitedLabel: "Stammplatz Nr. 1",
      mostVisitedBody: "{{label}} ({{count}} Besuche · {{amount}})",
      biggestDayLabel: "Teuerster Einzeltag",
      biggestDayBody: "{{date}} — {{amount}} ({{label}})",
      busiestWeekdayLabel: "Aktivster Einkaufstag",
      busiestWeekdayBody: "{{weekday}} ({{count}} Buchungen)",
      currencyMixLabel: "Währungsmix DE / DK",
      currencyMixBody: "{{eur}} % EUR · {{dkk}} % DKK",
    },
    achievements: {
      kicker: "Highlights & Errungenschaften",
      title: "Was {{year}} richtig stark lief",
      empty: "Mit weiteren Jahresdaten werden hier eure Meilensteine freigeschaltet.",
      items: {
        savings_superstar: {
          title: "Spar-Champion",
          body: "{{value}} % Sparquote — ihr baut Vermögen im Spitzentempo auf.",
        },
        market_outearned_contributions: {
          title: "Zinseszins übernimmt",
          body: "Der Marktwertzuwachs ({{value}}) hat eure eigenen Einzahlungen übertroffen.",
        },
        net_worth_milestone: {
          title: "Meilenstein geknackt",
          body: "Im Jahr {{year}} die {{value}}-Marke beim Nettovermögen überschritten.",
        },
        double_digit_twr: {
          title: "Zweistellige Rendite",
          body: "{{value}} % zeitgewichtete Rendite auf Wertpapiere & Altersvorsorge.",
          bodyFallback: "{{value}} % zeitgewichtete Rendite über das gesamte Nettovermögen.",
        },
        low_housing_burden: {
          title: "Schlanke Wohnkosten",
          body: "Nur {{value}} % der Ausgaben für Wohnen — ein riesiger Freiheitshebel.",
        },
        high_classification_hygiene: {
          title: "Glasklare Bücher",
          body: "{{value}} % des Bankvolumens (ohne Transfers) sauber klassifiziert.",
        },
      },
    },
    dkBenchmarks: {
      kicker: "Dänemark-Vergleich",
      title: "So steht ihr im DK-Haushaltsvergleich",
      subtitle: "Vergleich mit offiziellen Tabellen von Danmarks Statistik (DKK / %).",
      youLabel: "Euer Haushalt",
      dkLabel: "DK-Referenz",
      ratioBadge: "{{ratio}}× DK",
      deltaPts: "{{delta}} Pp. vs. DK",
      sourceNote: "Quelle: {{source}} ({{year}})",
      items: {
        dk_net_worth_vs_median: {
          label: "Nettovermögen vs. DK-Paar-Median",
          note: "2× Erwachsenen-Median-Nettovermögen (inkl. Pension & Immobilie).",
        },
        dk_net_worth_vs_mean: {
          label: "Nettovermögen vs. DK-Paar-Schnitt",
          note: "2× Erwachsenen-Durchschnitt (nach oben gezogen durch Spitzenvermögen).",
        },
        dk_savings_rate: {
          label: "Haushalts-Sparquote",
          note: "Anteil des Jahreseinkommens, der nach Nettoausgaben übrig bleibt.",
        },
        dk_annual_spending: {
          label: "Jährlicher Gesamtverbrauch",
          note: "DK-Durchschnitt aller Haushalte (Paare mit Kind liegen darüber).",
        },
        dk_groceries_share: {
          label: "Lebensmittel-Anteil an Ausgaben",
          note: "Anteil für Lebensmittel & alkoholfreie Getränke am Gesamtverbrauch.",
        },
        dk_housing_share: {
          label: "Wohnkosten-Anteil an Ausgaben",
          note: "Anteil für Nebenkosten, Energie, Instandhaltung & Wohnen.",
        },
      },
    },
    watchouts: {
      kicker: "Ehrlicher Realitäts-Check",
      title: "Wo Geld liegen blieb oder weglief",
      subtitle: "Konstruktive Hebel, die sich für {{nextYear}} lohnen.",
      allClear: "Für {{year}} wurden keine kritischen Baustellen erkannt — weiter so!",
      severity: {
        high: "Fokus",
        medium: "Im Blick",
        info: "Hinweis",
      },
      items: {
        cash_drag: {
          title: "Hoher Cash-Bestand (Cash-Drag)",
          body: "{{amount}} liegen als Guthaben ({{share}} % vom Nettovermögen · ~{{months}} Monatsausgaben). Alles oberhalb eures Notgroschens verpasst Rendite.",
        },
        food_dining_spike: {
          title: "Lebensmittel & Ausgehen auf Top-Niveau",
          body: "Zusammen {{amount}} ({{share}} % der Nettoausgaben in {{count}} Buchungen) — spürbar über dem dänischen Lebensmittel-Anteil.",
        },
        pkv_reimbursement_gap: {
          title: "Offene PKV- / Beihilfe-Differenz",
          body: "{{amount}} Netto-Vorleistung im Bereich PKV/Beihilfe in {{year}}. Prüft kurz, ob noch Rechnungen zur Erstattung offen sind.",
        },
        subscription_creep: {
          title: "Viele laufende Abos",
          body: "{{amount}} verteilt auf {{count}} Abo-Buchungen ({{share}} % der Ausgaben) — ein kurzer Jahres-Check lohnt sich.",
        },
        shopping_concentration: {
          title: "Hoher Shopping-Anteil",
          body: "{{amount}} ({{share}} % der Nettoausgaben über {{count}} Käufe). Kurz trennen: geplante Anschaffungen vs. laufender Drift.",
        },
        fee_and_tax_drag: {
          title: "Erfasste Depotgebühren",
          body: "{{amount}} an expliziten Wertpapiergebühren wurden in {{year}} verbucht.",
        },
        unclassified_residual: {
          title: "Unklassifizierter Rest",
          body: "{{share}} % des Bankvolumens (ohne Transfers) sind noch nicht zugeordnet.",
        },
        single_account_concentration: {
          title: "Konzentration auf ein Konto",
          body: "{{label}} macht {{share}} % des gesamten Haushalts-Nettovermögens aus.",
        },
      },
    },
    finale: {
      kicker: "Das war {{year}}",
      title: "Euer {{year}} auf einen Blick",
      netWorth: "Nettovermögen Ende {{year}}",
      delta: "Jahreszuwachs",
      investedTwr: "Anlage-TWR",
      twr: "Gesamtvermögen-TWR",
      netWorthTwrSub: "Gesamtvermögen: {{pct}}",
      savingsRate: "Sparquote",
      topThree: "Top-3-Ausgabenkategorien",
      badgesEarned: "Freigeschaltete Erfolge",
      ctaOverview: "Zur Übersicht",
      ctaPerformance: "Zur Rendite",
      ctaSpending: "Zu Ausgaben",
      ctaAsk: "Mit Frag Penge besprechen",
    },
  },
};

export default wrapped;
