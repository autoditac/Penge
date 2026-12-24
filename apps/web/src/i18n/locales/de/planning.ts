import type { Translation } from "../../types";
import type en from "../en/planning";

const planning: Translation<typeof en> = {
  title: "Planung",
  description:
    "Unsere eigenen Berichte kommen immer zuerst. Der Assistent erklärt nur, was sie zeigen, und erfindet nie Zahlen.",
  exampleBadge: "Beispieldaten – noch nicht unsere echten Zahlen",
  questions: {
    eyebrow: "Aus unseren eigenen Zahlen beantwortet",
    title: "Große Fragen zu unserer Zukunft",
    assistant: "Funktioniert mit dem Assistenten",
    intro:
      "Jede Karte beantwortet eine große Frage zu unserem Plan. Später beantwortet der Assistent dieselben Fragen in einfachen Worten. Wir sehen dabei immer, wovon er ausgegangen ist, was schiefgehen könnte und woher die Zahlen kommen.",
    basedOn_one: "Beruht auf {{count}} Quelle",
    basedOn_other: "Beruht auf {{count}} Quellen",
  },
  risks: {
    eyebrow: "Was unseren Plan ändern könnte",
    title: "Das prüfen wir, bevor wir entscheiden",
    attention_one: "{{count}} braucht Aufmerksamkeit",
    attention_other: "{{count}} brauchen Aufmerksamkeit",
    reference: "Referenz: {{code}}",
  },
  status: {
    ready: "Sieht gut aus",
    watch: "Im Blick behalten",
    info: "Gut zu wissen",
    warning: "Braucht Aufmerksamkeit",
    critical: "Jetzt handeln",
  },
  units: {
    months_one: "{{count}} Monat",
    months_other: "{{count}} Monate",
    percent: "{{value}}\u00a0%",
  },
  demo: {
    householdLabel: "Synthetischer DK/DE-Haushalt",
    metrics: {
      netWorth: { label: "Nettovermögen", delta: "+4,8\u00a0% seit Jahresbeginn" },
      liquidityRunway: { label: "Reichweite der Rücklagen", delta: "Übergangsphase finanziert" },
      fireReadiness: { label: "FIRE-Bereitschaft", delta: "Steuerlast im Blick behalten" },
      retireYear: {
        label: "Mittleres Jahr der finanziellen Unabhängigkeit",
        delta: "Synthetisches Szenario-Paket",
      },
    },
    risks: {
      dkLagerTaxDrag: {
        title:
          "Lagerbeskatning (dänische Steuer auf Fondsgewinne, jedes Jahr, auch ohne Verkauf) kann uns in schwachen Jahren weniger Geld zum Ausgeben lassen.",
        nextAction:
          "Bevor wir ändern, wie viel wir einzahlen, vergleichen wir unser ASK (dänisches Aktiensparkonto) mit frie midler (normales Anlagekonto).",
      },
      deVorabpauschaleReview: {
        title:
          "Unsere Zahlen zur Vorabpauschale müssen wir jedes Jahr mit offiziellen Quellen abgleichen.",
        nextAction:
          "Bevor wir das Steuerjahr abschließen, aktualisieren wir den Basiszins und die Teilfreistellung.",
      },
    },
    questions: {
      canWeRetire: {
        question: "Können wir wie geplant aufhören zu arbeiten?",
        summary:
          "Unser Grundplan geht auf, solange wir die Ersparnisse für die Jahre vor dem Rentenbeginn zurücklegen.",
      },
      whatBreaksFirst: {
        question: "Was geht zuerst schief, wenn es schlecht läuft?",
        summary:
          "Wenn unsere Geldanlagen weniger wachsen als erwartet, gehen zuerst die Ersparnisse für die Jahre vor dem Rentenbeginn aus.",
      },
      howDoTaxesAffectPlan: {
        question: "Wie verändern dänische und deutsche Steuern unseren Plan?",
        summary:
          "Steuern bremsen unser Wachstum an zwei Stellen: ob wir über unser ASK (dänisches Aktiensparkonto) oder frie midler (normales Anlagekonto) anlegen, und wie Deutschland unsere Fonds besteuert.",
      },
    },
  },
};

export default planning;
