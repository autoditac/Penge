import type { Translation } from "../../types";
import type en from "../en/performance";

const performance: Translation<typeof en> = {
  title: "Rendite",
  description:
    "Entwicklung des Nettovermögens, zeit- und geldgewichtete Rendite, Vergleich mit einem Vergleichsindex, Sparquote und Gebührenbelastung aus den Analyse-Tabellen (ADR-0039).",
  timeframeSection: "Zeitraum",
  timeframeLabel: "Zeitraum der Rendite",
  kpi: {
    section: "Kennzahlen",
    loadLabel: "Kennzahlen",
    netWorth: "Nettovermögen",
    monthOverMonth: "Zum Vormonat",
    monthOverMonthDetail: "ggü. dem letzten Monatsende, {{currency}}",
    liquidShare: "Liquider Anteil",
    liquidShareDetail:
      "Giro + Sparen + Geldanlage, Anteil der in {{currency}} umgerechneten Kontostände",
  },
  trend: {
    loadLabel: "Verlauf des Nettovermögens",
    eyebrow: "Verlauf — {{timeframe}}",
    title: "Entwicklung des Nettovermögens",
    netWorthSeries: "Nettovermögen ({{currency}})",
    drawdownSeries: "Rückgang ({{currency}})",
    maxDrawdown: "Größter Rückgang",
    maxDrawdownDetail: "{{currency}}-Verlauf, vom bisherigen Höchststand",
    chartLabel: "Zoombarer Verlauf des Nettovermögens in {{currency}} mit schattiertem Rückgang",
    estimatedTag: "geschätzt",
    reportedValue: "Berichtsstand: {{value}}",
    estimatedNote:
      "Zwischen monatlichen Berichten schätzt die Linie Veränderungen bei seltener aktualisierten Konten. Rückgang und alle Kennzahlen nutzen gemeldete Stände.",
  },
  savings: {
    loadLabel: "Zahlungsflüsse",
    eyebrow: "Sparquote — letzte 24 Monate",
    title: "Monatliche Eingänge/Ausgänge und gleitende Sparquote ({{currency}})",
    inflowSeries: "Eingänge ({{currency}})",
    outflowSeries: "Ausgänge ({{currency}})",
    rateSeries: "Sparquote (gleitend über {{months}} Monate)",
    latestRate: "Quote {{month}}",
    latestRateDetail: "gleitend über {{months}} Monate",
    chartLabel: "Monatliche Zahlungsflüsse als Balken und gleitende Sparquote in {{currency}}",
    footnote:
      "Monate mit einer Buchung ohne Umrechnung in {{currency}} bleiben leer, und die gleitende Quote ist für Zeitfenster mit solchen Monaten nicht verfügbar.",
  },
  drift: {
    loadLabel: "Verlauf der Aufteilung",
    eyebrow: "Abweichung der Aufteilung — {{timeframe}}, {{currency}}",
    title: "Gewichtung der Anlagearten im Zeitverlauf",
    chartLabel: "Gewichtung der Anlagearten im Zeitverlauf, {{currency}}",
    kindColumn: "Anlageart",
    currentColumn: "Aktuell",
    targetColumn: "Ziel",
    driftColumn: "Abweichung",
    footnote:
      "Die Ziele sind dokumentierte Planungswerte (<code>src/config/targets.ts</code>) und noch keine gespeicherte Haushaltseinstellung.",
    estimatedFootnote:
      "Zwischen monatlichen Berichten schätzen die Diagrammanteile Veränderungen bei seltener aktualisierten Konten; die Tabellenwerte bleiben gemeldete Stände.",
  },
  drilldown: {
    eyebrow: "Details — {{timeframe}}, {{currency}}",
    title: "Kontostände je Konto und je Anlageart",
    dimensionLabel: "Aufschlüsselung der Details",
    loadLabel: "Kontostände",
    chartLabelAccount: "Kontostände im Zeitverlauf je Konto, {{currency}}",
    chartLabelKind: "Kontostände im Zeitverlauf je Anlageart, {{currency}}",
    accountColumn: "Konto",
    kindColumn: "Anlageart",
    latestColumn: "Aktuell ({{currency}})",
    estimatedFootnote:
      "Zwischen monatlichen Berichten schätzen die Linien Veränderungen bei seltener aktualisierten Konten; die Tabellenwerte bleiben gemeldete Stände.",
  },
  scope: {
    kind: "Anlageart",
    account: "Konten",
  },
  returns: {
    eyebrow: "Rendite — {{timeframe}}, {{currency}}",
    title: "Zeitgewichtete Rendite (Index, Start = 100)",
    scopeLabel: "Aufschlüsselung der Rendite",
    benchmarkFallback: "Vergleichsindex",
    footnote:
      "Zeitgewichtete Rendite (TWR) nach ADR-0039: tägliche Faktoren werden verkettet, externe Zahlungen zu Tagesbeginn herausgerechnet. Vergleichsindizes sind Kursindizes in der Originalwährung des Wertpapiers — nur für den Vergleich des Wachstumsverlaufs, Währungseffekte sind nicht herausgerechnet.",
    benchmarkPicker: "Vergleichsindex",
    noBenchmark: "keiner",
    summaryLabel: "Rendite des Haushalts im Überblick",
    twr: "TWR ({{currency}})",
    windowDays_one: "Zeitraum von {{count}} Tag",
    windowDays_other: "Zeitraum von {{count}} Tagen",
    twrAnnualized: "TWR p. a.",
    twrAnnualizedDetail: "{{currency}}, nur Zeiträume ab 30 Tagen",
    mwr: "MWR / XIRR",
    mwrDetail: "{{currency}}, geldgewichtet, p. a.",
    loadLabel: "Rendite",
    benchmarkSeries: "{{name}} (Kursindex)",
    chartLabelAccount:
      "Index der zeitgewichteten Rendite je Konto, {{currency}}, optional mit Vergleichsindex",
    chartLabelKind:
      "Index der zeitgewichteten Rendite je Anlageart, {{currency}}, optional mit Vergleichsindex",
  },
  contribution: {
    loadLabel: "Aufteilung in Einzahlungen und Wertzuwachs",
    flowsSeries: "Einzahlungen (kumuliert)",
    growthSeries: "Wertzuwachs am Markt (kumuliert)",
    eyebrow: "Einzahlungen und Wertzuwachs — {{timeframe}}, {{currency}}",
    title: "Was das Nettovermögen bewegt hat",
    split: "Aufteilung im Zeitraum",
    splitDetail: "externe Zahlungen und Wertzuwachs am Markt seit Beginn des Zeitraums",
    unavailable: "Nicht verfügbar",
    chartLabel: "Kumulierte externe Zahlungen und kumulierter Wertzuwachs am Markt, {{currency}}",
  },
  fees: {
    loadLabel: "Gebührenbelastung",
    eyebrow: "Gebührenbelastung — letzte 5 Jahre",
    title: "Erfasste Gebühren pro Jahr",
    emptyLabel: "Gebühren",
    yearColumn: "Jahr",
    feesColumn: "Gebühren ({{currency}})",
    dragColumn: "Belastung",
    footnote:
      "Gebühren, wie sie in den Umsätzen erfasst sind (ausdrückliche Gebührenbuchungen plus Gebührenspalten von Wertpapiergeschäften). Die Belastung sind die Gebühren eines Jahres geteilt durch das durchschnittliche vollständige Nettovermögen ({{currency}}) dieses Jahres — ein Planungswert, keine TER. Ein Jahr mit einer Gebühr ohne Umrechnung in {{currency}} zeigt weder Summe noch Belastung.",
  },
};

export default performance;
