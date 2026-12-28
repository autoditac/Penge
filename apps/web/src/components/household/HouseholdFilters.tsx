import Box from "@mui/material/Box";
import FormControl from "@mui/material/FormControl";
import FormControlLabel from "@mui/material/FormControlLabel";
import InputLabel from "@mui/material/InputLabel";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import Stack from "@mui/material/Stack";
import Switch from "@mui/material/Switch";
import Typography from "@mui/material/Typography";
import { useTranslation } from "react-i18next";

import { TimeframeSelector } from "../TimeframeSelector";
import type {
  HouseholdFilterOptions,
  HouseholdFilters as HouseholdFilterValues,
  HouseholdGranularity,
} from "../../household/types";
import { displayIsoDate } from "../../i18n/format";
import { timeframeRange } from "../../timeframe";
import type { Timeframe, TimeframeChoice, TimeframePreset } from "../../timeframe";

export const householdTimeframePresets: readonly TimeframePreset[] = [
  "this-month",
  "last-month",
  "last-3-months",
  "this-year",
  "last-12-months",
];

/** Resolve inclusive calendar bounds for Spending Report presets.
 *
 * `last-3-months` and `last-12-months` use completed calendar months ending on
 * the last day of the prior month so partial-month timing never skews totals
 * or median comparisons.
 */
export function householdPresetRange(
  preset: TimeframePreset,
  today: string,
): { readonly since: string; readonly until: string } {
  if (preset === "last-3-months" || preset === "last-12-months") {
    const year = Number(today.slice(0, 4));
    const month = Number(today.slice(5, 7)); // 1-based
    const span = preset === "last-12-months" ? 12 : 3;
    const endDate = new Date(Date.UTC(year, month - 1, 0));
    const startDate = new Date(
      Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth() - span + 1, 1),
    );
    return {
      since: startDate.toISOString().slice(0, 10),
      until: endDate.toISOString().slice(0, 10),
    };
  }
  return timeframeRange(preset, today);
}

/** Granularity that suits a preset's length; custom ranges keep the current choice. */
export function presetGranularity(
  preset: TimeframeChoice,
  current: HouseholdGranularity,
): HouseholdGranularity {
  switch (preset) {
    case "this-month":
    case "last-month":
      return "day";
    case "last-3-months":
    case "this-year":
    case "last-12-months":
      return "month";
    default:
      return current;
  }
}

type HouseholdFiltersProps = {
  readonly value: HouseholdFilterValues;
  readonly timeframePreset: TimeframeChoice;
  readonly options: HouseholdFilterOptions;
  readonly onChange: (next: HouseholdFilterValues, preset: TimeframeChoice) => void;
  /** Anchor date for presets (YYYY-MM-DD); defaults to today. */
  readonly today?: string;
  /** Whether to render the 1-click PKV & Beihilfe exclusion toggle. */
  readonly showPkvToggle?: boolean | undefined;
  readonly hidePkv?: boolean | undefined;
  readonly onHidePkvChange?: ((hide: boolean) => void) | undefined;
};

export function HouseholdFilters({
  value,
  timeframePreset,
  options,
  onChange,
  today,
  showPkvToggle = false,
  hidePkv = false,
  onHidePkvChange,
}: HouseholdFiltersProps): React.JSX.Element {
  const { t } = useTranslation("household");
  const update = (next: HouseholdFilterValues): void => onChange(next, timeframePreset);
  const timeframe: Timeframe = {
    preset: timeframePreset,
    since: value.since,
    until: value.until,
  };

  return (
    <Box
      component="form"
      aria-label={t("filters.label")}
      onSubmit={(event) => event.preventDefault()}
    >
      <Stack spacing={1.5} sx={{ minWidth: 0 }}>
        <Stack
          direction={{ xs: "column", md: "row" }}
          spacing={1.5}
          sx={{
            minWidth: 0,
            maxWidth: "100%",
            alignItems: { md: "center" },
            justifyContent: "space-between",
            flexWrap: "wrap",
          }}
        >
          <TimeframeSelector
            value={timeframe}
            presets={householdTimeframePresets}
            ariaLabel={t("filters.timeframe")}
            resolvePreset={(preset, anchor) => ({
              preset,
              ...householdPresetRange(preset, anchor),
            })}
            {...(today === undefined ? {} : { today })}
            onChange={(next) =>
              onChange(
                {
                  ...value,
                  since: next.since,
                  until: next.until,
                  granularity: presetGranularity(next.preset, value.granularity),
                },
                next.preset,
              )
            }
          />
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}
            data-testid="household-active-range"
          >
            {t("filters.activeRange", {
              since: displayIsoDate(value.since),
              until: displayIsoDate(value.until),
            })}
          </Typography>
        </Stack>
        <Stack
          direction="row"
          useFlexGap
          spacing={1.5}
          sx={{ alignItems: "center", flexWrap: "wrap", minWidth: 0 }}
        >
          <FilterSelect
            id="household-account-filter"
            label={t("filters.accounts")}
            options={options.accounts}
            value={value.accountIds}
            onChange={(accountIds) => update({ ...value, accountIds })}
          />
          <FilterSelect
            id="household-member-filter"
            label={t("filters.members")}
            options={options.householdMembers}
            value={value.entityIds}
            onChange={(entityIds) => update({ ...value, entityIds })}
          />
          <FormControl size="small" sx={{ minWidth: 180 }}>
            <InputLabel id="household-category-filter-label">{t("filters.category")}</InputLabel>
            <Select
              labelId="household-category-filter-label"
              id="household-category-filter"
              label={t("filters.category")}
              value={value.categoryId ?? ""}
              onChange={(event) =>
                update({
                  ...value,
                  categoryId: event.target.value === "" ? null : event.target.value,
                })
              }
            >
              <MenuItem value="">{t("filters.allCategories")}</MenuItem>
              {options.categories.map((category) => (
                <MenuItem key={category.id} value={category.id}>
                  {category.label}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
          {showPkvToggle && onHidePkvChange !== undefined ? (
            <FormControlLabel
              control={
                <Switch
                  size="small"
                  checked={hidePkv}
                  onChange={(_event, checked) => onHidePkvChange(checked)}
                />
              }
              label={t("filters.hidePkv")}
              sx={{ ml: 0 }}
            />
          ) : null}
        </Stack>
      </Stack>
    </Box>
  );
}

function FilterSelect({
  id,
  label,
  options,
  value,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly options: readonly { readonly id: string; readonly label: string }[];
  readonly value: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
}): React.JSX.Element {
  return (
    <FormControl size="small" sx={{ minWidth: 180 }}>
      <InputLabel id={`${id}-label`}>{label}</InputLabel>
      <Select
        id={id}
        labelId={`${id}-label`}
        multiple
        label={label}
        value={[...value]}
        onChange={(event) => {
          const nextValue = event.target.value;
          onChange(typeof nextValue === "string" ? nextValue.split(",") : nextValue);
        }}
        renderValue={(selected) =>
          options
            .filter((option) => selected.includes(option.id))
            .map((option) => option.label)
            .join(", ")
        }
      >
        {options.map((option) => (
          <MenuItem key={option.id} value={option.id}>
            {option.label}
          </MenuItem>
        ))}
      </Select>
    </FormControl>
  );
}
