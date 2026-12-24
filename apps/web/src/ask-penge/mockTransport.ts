import type {
  AskRequest,
  AskStreamEvent,
  AskStreamTextEvent,
  AskTransport,
  AskTransportSession,
} from "./contract";
import { ASK_STREAM_PROTOCOL_VERSION } from "./contract";

const syntheticSessionId = "synthetic-session-ask-penge";
const syntheticTimestamp = "2026-10-04T08:00:00.000Z";

const syntheticEnvelope = (sequence: number) => ({
  version: ASK_STREAM_PROTOCOL_VERSION,
  sessionId: syntheticSessionId,
  sequence,
});

const longToolName = "synthetic_get_household_transaction_detail_with_long_source_identifier";

export const defaultAskStream: ReadonlyArray<AskStreamEvent> = [
  {
    ...syntheticEnvelope(0),
    type: "tool",
    id: "tool-1",
    name: "Synthetic Penge report lookup",
    status: "started",
    detail: "Reading synthetic report metadata and its freshness window.",
    startedAt: syntheticTimestamp,
  },
  {
    ...syntheticEnvelope(1),
    type: "tool",
    id: "tool-2",
    name: longToolName,
    status: "running",
    detail: "Collecting the latest household balances and source timestamps.",
    startedAt: syntheticTimestamp,
  },
  {
    ...syntheticEnvelope(2),
    type: "text",
    id: "text-1",
    stream: "answer",
    delta:
      "I checked the latest household balances and the main risk is in the upcoming tax-planning window. The portfolio remains broadly healthy, but the pension and cash buffers still need one more review.",
    source: "assistant",
  },
  {
    ...syntheticEnvelope(3),
    type: "evidence",
    id: "evidence-1",
    title: "Net worth snapshot",
    source: "Synthetic Penge net-worth report",
    coverage: "full",
    freshness: "fresh",
    currency: "mixed",
    summary: "DKK 1.42M and EUR 194k, refreshed 18 minutes ago.",
  },
  {
    ...syntheticEnvelope(4),
    type: "evidence",
    id: "evidence-2",
    title: "synthetic_get_household_transaction_detail_with_long_evidence_identifier",
    source: "synthetic_reporting_source_with_a_very_long_unbroken_identifier",
    coverage: "partial",
    freshness: "fresh",
    currency: "EUR",
    summary:
      "Two flagged items are due before the year-end cut-off; no values were estimated from outside source data.",
  },
  {
    ...syntheticEnvelope(5),
    type: "tool",
    id: "tool-1-done",
    name: "Synthetic Penge report lookup",
    status: "complete",
    detail: "Read-only evidence lookup completed.",
  },
  {
    ...syntheticEnvelope(6),
    type: "tool",
    id: "tool-2-done",
    name: longToolName,
    status: "complete",
    detail: "Read-only evidence lookup completed.",
  },
  {
    ...syntheticEnvelope(7),
    type: "tool",
    id: "tool-3",
    name: "Synthetic Penge source coverage",
    status: "complete",
    detail:
      "Coverage is complete for the visible balances, with one partial item on tax assumptions.",
    startedAt: syntheticTimestamp,
  },
  {
    ...syntheticEnvelope(8),
    type: "text",
    id: "text-2",
    stream: "answer",
    delta: [
      "The safe next step is to review the DKK cash buffers, confirm the tax assumptions, and keep the evidence links visible before any change in the plan.",
      "",
      "**Synthetic liquidity**",
      "",
      "| Account | DKK | EUR |",
      "|---|---|---|",
      "| Checking | 183,050 | 24,529 |",
      "| Savings | 246,595 | 33,044 |",
      "| **Liquid total** | **429,645** | **57,573** |",
      "",
      "- Keep one `tax assumptions` review on the calendar.",
      "- Treat *partial* sources as open questions, not facts.",
    ].join("\n"),
    source: "assistant",
  },
  {
    ...syntheticEnvelope(9),
    type: "completion",
    id: "complete-1",
    summary: "Answer ready with fresh evidence and bounded sources.",
    coverage: "partial",
    freshness: "fresh",
    finishReason: "completed",
    assumptions: [
      "Synthetic report timestamps are treated as current for this test-only transport.",
      "No uncited value is used to fill a missing source.",
    ],
  },
] as const satisfies ReadonlyArray<AskStreamEvent>;

export const RAPID_ANSWER_CHUNK_COUNT = 12;
export const RAPID_ANSWER_INTERVAL_MS = 40;

/** Numbered synthetic deltas arriving faster than the UI's 120 ms announcement buffer.
 *
 * Each segment names its position so a screen-reader listener can detect dropped,
 * repeated, or reordered announcements without any household data.
 */
export const rapidAnswerStream: ReadonlyArray<AskStreamEvent> = [
  ...Array.from({ length: RAPID_ANSWER_CHUNK_COUNT }, (_, index): AskStreamEvent => ({
    version: ASK_STREAM_PROTOCOL_VERSION,
    sessionId: syntheticSessionId,
    sequence: index,
    type: "text",
    id: `rapid-text-${index + 1}`,
    stream: "answer",
    delta: `Segment ${index + 1} of ${RAPID_ANSWER_CHUNK_COUNT}. `,
    source: "assistant",
  })),
  {
    version: ASK_STREAM_PROTOCOL_VERSION,
    sessionId: syntheticSessionId,
    sequence: RAPID_ANSWER_CHUNK_COUNT,
    type: "completion",
    id: "rapid-complete",
    summary: "Synthetic rapid stream finished.",
    coverage: "full",
    freshness: "fresh",
    finishReason: "completed",
    assumptions: ["Synthetic announcement check only; no household data is used."],
  },
];

export const MARKDOWN_ANSWER_INTERVAL_MS = 40;

/** Synthetic stream with Markdown and hostile content for rendering checks.
 *
 * Text arrives before and after a tool call, like a model that narrates, looks
 * up evidence and then writes the answer. No household data is used.
 */
export const markdownAnswerStream: ReadonlyArray<AskStreamEvent> = [
  {
    ...syntheticEnvelope(0),
    type: "text",
    id: "markdown-text-1",
    stream: "answer",
    delta: "I'll check the source coverage first.",
    source: "assistant",
  },
  {
    ...syntheticEnvelope(1),
    type: "tool",
    id: "markdown-tool-1",
    name: "get_source_coverage",
    status: "started",
    detail: "Running an allowlisted read-only Penge evidence tool.",
    startedAt: syntheticTimestamp,
  },
  {
    ...syntheticEnvelope(2),
    type: "tool",
    id: "markdown-tool-1-done",
    name: "get_source_coverage",
    status: "complete",
    detail: "Read-only evidence lookup completed.",
  },
  {
    ...syntheticEnvelope(3),
    type: "text",
    id: "markdown-text-2",
    stream: "answer",
    delta: [
      "Here is the synthetic analysis.",
      "",
      "**Current liquidity**",
      "| Account | DKK | EUR |",
      "|---|---|---|",
      "| Checking | 100,000 | 13,400 |",
      "| Savings | 200,000 | 26,800 |",
      "| **Liquid total** | **300,000** | **40,200** |",
      "",
      "**Recommendation**",
      "- Pay in cash from liquid accounts, not from invested accounts.",
      "- Financing adds interest that idle cash rarely earns (~5% here).",
      "",
      "Use `run_scenario` for a quantified impact.",
      "",
      "Hostile content: <b>raw html</b> ![tracking pixel](https://tracker.example.test/pixel.png?x=1)",
      "[Docs](https://example.test/docs) [Unsafe](javascript:window.__askInjected=true)",
    ].join("\n"),
    source: "assistant",
  },
  {
    ...syntheticEnvelope(4),
    type: "completion",
    id: "markdown-complete",
    summary: "Synthetic Markdown stream finished.",
    coverage: "full",
    freshness: "fresh",
    finishReason: "completed",
    assumptions: [],
  },
];

/** German text for one synthetic event; omitted fields keep the English value. */
type GermanText = {
  readonly delta?: string;
  readonly name?: string;
  readonly detail?: string;
  readonly title?: string;
  readonly source?: string;
  readonly summary?: string;
  readonly assumptions?: ReadonlyArray<string>;
};

function translateEvent(event: AskStreamEvent, text: GermanText | undefined): AskStreamEvent {
  if (text === undefined) {
    return event;
  }
  switch (event.type) {
    case "text":
      return { ...event, delta: text.delta ?? event.delta };
    case "tool":
      return { ...event, name: text.name ?? event.name, detail: text.detail ?? event.detail };
    case "evidence":
      return {
        ...event,
        title: text.title ?? event.title,
        source: text.source ?? event.source,
        summary: text.summary ?? event.summary,
      };
    case "completion":
      return {
        ...event,
        summary: text.summary ?? event.summary,
        assumptions: [...(text.assumptions ?? event.assumptions)],
      };
    case "error":
      return event;
  }
}

function germanTwin(
  events: ReadonlyArray<AskStreamEvent>,
  texts: Readonly<Record<string, GermanText>>,
): ReadonlyArray<AskStreamEvent> {
  return events.map((event) => translateEvent(event, texts[event.id]));
}

const germanReportLookup = "Synthetische Penge-Berichtsabfrage";
const germanLookupCompleted = "Belegabfrage (nur lesend) abgeschlossen.";

const germanDefaultAskStream = germanTwin(defaultAskStream, {
  "tool-1": {
    name: germanReportLookup,
    detail: "Lese die synthetischen Berichtsdaten und ihren Aktualitätszeitraum.",
  },
  "tool-2": {
    detail: "Sammle die neuesten Kontostände des Haushalts und die Zeitstempel der Quellen.",
  },
  "text-1": {
    delta:
      "Ich habe die neuesten Kontostände des Haushalts geprüft. Das größte Risiko liegt im anstehenden Zeitraum für die Steuerplanung. Die Geldanlagen stehen insgesamt gut da, aber Altersvorsorge und Guthaben sollten noch einmal geprüft werden.",
  },
  "evidence-1": {
    title: "Nettovermögen im Überblick",
    source: "Synthetischer Penge-Bericht zum Nettovermögen",
    summary: "DKK 1,42 Mio. und EUR 194.000, vor 18 Minuten aktualisiert.",
  },
  "evidence-2": {
    summary:
      "Zwei markierte Posten sind vor dem Jahresabschluss fällig; kein Wert wurde außerhalb der Quelldaten geschätzt.",
  },
  "tool-1-done": { name: germanReportLookup, detail: germanLookupCompleted },
  "tool-2-done": { detail: germanLookupCompleted },
  "tool-3": {
    name: "Synthetische Penge-Quellenabdeckung",
    detail:
      "Die sichtbaren Kontostände sind vollständig abgedeckt, ein Posten bei den Steuerannahmen ist unvollständig.",
  },
  "text-2": {
    delta: [
      "Der sichere nächste Schritt: die Guthaben in DKK prüfen, die Steuerannahmen bestätigen und die Belege sichtbar lassen, bevor sich am Plan etwas ändert.",
      "",
      "**Synthetische Liquidität**",
      "",
      "| Konto | DKK | EUR |",
      "|---|---|---|",
      "| Girokonto | 183.050 | 24.529 |",
      "| Sparkonto | 246.595 | 33.044 |",
      "| **Liquide Summe** | **429.645** | **57.573** |",
      "",
      "- Eine Prüfung der `Steuerannahmen` im Kalender behalten.",
      "- *Unvollständige* Quellen als offene Fragen behandeln, nicht als Fakten.",
    ].join("\n"),
  },
  "complete-1": {
    summary: "Antwort fertig, mit aktuellen Belegen und begrenzten Quellen.",
    assumptions: [
      "Die Zeitstempel des synthetischen Berichts gelten für diesen reinen Testtransport als aktuell.",
      "Kein Wert ohne Quellenangabe ersetzt eine fehlende Quelle.",
    ],
  },
});

const germanRapidAnswerStream = germanTwin(rapidAnswerStream, {
  ...Object.fromEntries(
    Array.from({ length: RAPID_ANSWER_CHUNK_COUNT }, (_, index) => [
      `rapid-text-${index + 1}`,
      { delta: `Teil ${index + 1} von ${RAPID_ANSWER_CHUNK_COUNT}. ` },
    ]),
  ),
  "rapid-complete": {
    summary: "Synthetischer Schnell-Stream beendet.",
    assumptions: [
      "Nur eine synthetische Prüfung der Ansagen; es werden keine Haushaltsdaten verwendet.",
    ],
  },
});

const germanMarkdownAnswerStream = germanTwin(markdownAnswerStream, {
  "markdown-text-1": { delta: "Ich prüfe zuerst die Quellenabdeckung." },
  "markdown-tool-1": { detail: "Führe eine freigegebene, nur lesende Penge-Belegabfrage aus." },
  "markdown-tool-1-done": { detail: germanLookupCompleted },
  "markdown-text-2": {
    delta: [
      "Hier ist die synthetische Auswertung.",
      "",
      "**Aktuelle Liquidität**",
      "| Konto | DKK | EUR |",
      "|---|---|---|",
      "| Girokonto | 100.000 | 13.400 |",
      "| Sparkonto | 200.000 | 26.800 |",
      "| **Liquide Summe** | **300.000** | **40.200** |",
      "",
      "**Empfehlung**",
      "- Aus dem Guthaben bar zahlen, nicht aus den Geldanlagen.",
      "- Eine Finanzierung kostet Zinsen, die ungenutztes Guthaben selten einbringt (hier ~5 %).",
      "",
      "Nutze `run_scenario` für eine bezifferte Auswirkung.",
      "",
      "Schädlicher Inhalt: <b>raw html</b> ![tracking pixel](https://tracker.example.test/pixel.png?x=1)",
      "[Doku](https://example.test/docs) [Unsicher](javascript:window.__askInjected=true)",
    ].join("\n"),
  },
  "markdown-complete": { summary: "Synthetischer Markdown-Stream beendet." },
});

/** German twins of the synthetic streams, used when the request asks for German answers. */
const germanStreams = new Map<ReadonlyArray<AskStreamEvent>, ReadonlyArray<AskStreamEvent>>([
  [defaultAskStream, germanDefaultAskStream],
  [rapidAnswerStream, germanRapidAnswerStream],
  [markdownAnswerStream, germanMarkdownAnswerStream],
]);

export type MockAskTransportOptions = {
  /** Delay between consecutive synthetic events. */
  intervalMs?: number;
};

export function createMockAskTransport(
  events: ReadonlyArray<AskStreamEvent> = defaultAskStream,
  { intervalMs = 260 }: MockAskTransportOptions = {},
): AskTransport {
  return {
    start(request: AskRequest): AskTransportSession {
      // Like the live server, synthetic answers follow the requested language.
      const stream = request.language === "de" ? (germanStreams.get(events) ?? events) : events;
      let active = true;
      let index = 0;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const listeners = new Set<(event: unknown) => void>();

      const emitNext = (): void => {
        if (!active || index >= stream.length) {
          return;
        }

        const event = stream[index];
        if (event === undefined) {
          return;
        }

        index += 1;
        for (const listener of listeners) {
          listener(event);
        }

        if (index < stream.length) {
          timer = setTimeout(emitNext, intervalMs);
        }
      };

      const session: AskTransportSession = {
        stop: async () => {
          active = false;
          if (timer !== null) {
            clearTimeout(timer);
          }
        },
        close: () => {
          active = false;
          if (timer !== null) {
            clearTimeout(timer);
          }
        },
        subscribe: (callback) => {
          listeners.add(callback);
          if (request.question.trim().length > 0 && index === 0) {
            timer = setTimeout(emitNext, 0);
          }
          return () => {
            listeners.delete(callback);
          };
        },
      };

      return session;
    },
  };
}

export function buildTextEvent(delta: string): AskStreamTextEvent {
  return {
    version: ASK_STREAM_PROTOCOL_VERSION,
    sessionId: syntheticSessionId,
    sequence: 0,
    type: "text",
    id: `text-${Math.random().toString(36).slice(2, 8)}`,
    stream: "answer",
    delta,
    source: "assistant",
  };
}
