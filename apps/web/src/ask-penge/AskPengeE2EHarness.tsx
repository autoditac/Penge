import { useMemo } from "react";

import { AskPengePage } from "./AskPengePage";
import {
  MARKDOWN_ANSWER_INTERVAL_MS,
  RAPID_ANSWER_INTERVAL_MS,
  createMockAskTransport,
  markdownAnswerStream,
  rapidAnswerStream,
} from "./mockTransport";

/** E2E-only synthetic entry; `?stream=rapid` selects the announcement-cadence stream and
 * `?stream=markdown` the Markdown and hostile-content stream. */
export function AskPengeE2EEntry(): React.JSX.Element {
  const transport = useMemo(() => {
    const stream = new URLSearchParams(window.location.search).get("stream");
    if (stream === "rapid") {
      return createMockAskTransport(rapidAnswerStream, { intervalMs: RAPID_ANSWER_INTERVAL_MS });
    }
    if (stream === "markdown") {
      return createMockAskTransport(markdownAnswerStream, {
        intervalMs: MARKDOWN_ANSWER_INTERVAL_MS,
      });
    }
    return createMockAskTransport();
  }, []);

  return (
    <AskPengePage
      authState="linked"
      modelAvailable
      featureEnabled
      serviceState="ready"
      transport={transport}
    />
  );
}
