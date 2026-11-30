import { useMemo } from "react";

import { AskPengePage } from "./AskPengePage";
import {
  RAPID_ANSWER_INTERVAL_MS,
  createMockAskTransport,
  rapidAnswerStream,
} from "./mockTransport";

/** E2E-only synthetic entry; `?stream=rapid` selects the announcement-cadence stream. */
export function AskPengeE2EEntry(): React.JSX.Element {
  const transport = useMemo(
    () =>
      new URLSearchParams(window.location.search).get("stream") === "rapid"
        ? createMockAskTransport(rapidAnswerStream, { intervalMs: RAPID_ANSWER_INTERVAL_MS })
        : createMockAskTransport(),
    [],
  );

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
