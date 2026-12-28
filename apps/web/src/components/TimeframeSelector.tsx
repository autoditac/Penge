/** Preset timeframe picker with an optional custom date range (#445). */

import { useState } from "react";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import { useTranslation } from "react-i18next";

import { SegmentedControl } from "./primitives";
import type { SegmentedOption } from "./primitives";
import { isValidRange, presetTimeframe, timeframeToday } from "../timeframe";
import type { Timeframe, TimeframeChoice, TimeframePreset } from "../timeframe";

type TimeframeSelectorProps = {
  readonly value: Timeframe;
  readonly presets: readonly TimeframePreset[];
  readonly onChange: (next: Timeframe) => void;
  readonly ariaLabel: string;
  /** Anchor date for presets (YYYY-MM-DD); defaults to today. */
  readonly today?: string;
  /** Optional custom resolver for preset date bounds (e.g. completed calendar months). */
  readonly resolvePreset?: (preset: TimeframePreset, today: string) => Timeframe;
};

export function TimeframeSelector({
  value,
  presets,
  onChange,
  ariaLabel,
  today,
  resolvePreset = presetTimeframe,
}: TimeframeSelectorProps): React.JSX.Element {
  const { t } = useTranslation();
  const options: readonly SegmentedOption<TimeframeChoice>[] = [
    ...presets.map((preset) => ({ value: preset, label: t(`timeframe.${preset}`) })),
    { value: "custom", label: t("timeframe.custom") },
  ];

  return (
    <Stack spacing={1.25} sx={{ minWidth: 0, maxWidth: "100%" }}>
      <SegmentedControl
        options={options}
        value={value.preset}
        ariaLabel={ariaLabel}
        onChange={(choice) => {
          onChange(
            choice === "custom"
              ? { ...value, preset: "custom" }
              : resolvePreset(choice, today ?? timeframeToday()),
          );
        }}
      />
      {value.preset === "custom" ? (
        <CustomRange
          since={value.since}
          until={value.until}
          onChange={(range) => onChange({ preset: "custom", ...range })}
        />
      ) : null}
    </Stack>
  );
}

function CustomRange({
  since,
  until,
  onChange,
}: {
  readonly since: string;
  readonly until: string;
  readonly onChange: (range: { readonly since: string; readonly until: string }) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  // Keep partial or reversed input local so a report never queries an
  // impossible range; adopt the committed range when it changes elsewhere.
  const [committed, setCommitted] = useState({ since, until });
  const [draft, setDraft] = useState({ since, until });
  if (committed.since !== since || committed.until !== until) {
    setCommitted({ since, until });
    setDraft({ since, until });
  }

  const invalid = !isValidRange(draft.since, draft.until);
  const problem =
    draft.since === "" || draft.until === "" ? t("timeframe.bothDates") : t("timeframe.order");
  const update = (next: { readonly since: string; readonly until: string }): void => {
    setDraft(next);
    if (isValidRange(next.since, next.until)) {
      onChange(next);
    }
  };

  return (
    <Stack direction="row" useFlexGap spacing={1.5} sx={{ flexWrap: "wrap" }}>
      <TextField
        label={t("timeframe.from")}
        type="date"
        size="small"
        value={draft.since}
        error={invalid}
        onChange={(event) => update({ ...draft, since: event.target.value })}
        slotProps={{
          inputLabel: { shrink: true },
          htmlInput: { "aria-label": t("timeframe.fromDate"), max: draft.until || undefined },
        }}
      />
      <TextField
        label={t("timeframe.to")}
        type="date"
        size="small"
        value={draft.until}
        error={invalid}
        helperText={invalid ? problem : undefined}
        onChange={(event) => update({ ...draft, until: event.target.value })}
        slotProps={{
          inputLabel: { shrink: true },
          htmlInput: { "aria-label": t("timeframe.toDate"), min: draft.since || undefined },
        }}
      />
    </Stack>
  );
}
