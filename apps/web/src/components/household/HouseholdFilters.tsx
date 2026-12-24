import Box from "@mui/material/Box";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import MenuItem from "@mui/material/MenuItem";
import Select from "@mui/material/Select";
import Stack from "@mui/material/Stack";
import { useTranslation } from "react-i18next";

import { SegmentedControl } from "../primitives";
import type { SegmentedOption } from "../primitives";
import { TimeframeSelector } from "../TimeframeSelector";
import type {
  HouseholdFilterOptions,
  HouseholdFilters as HouseholdFilterValues,
  HouseholdGranularity,
} from "../../household/types";
import type { Timeframe, TimeframeChoice, TimeframePreset } from "../../timeframe";

const granularities = ["day", "month", "year"] as const satisfies readonly HouseholdGranularity[];

export const householdTimeframePresets: readonly TimeframePreset[] = [
  "this-month",
  "last-month",
  "this-year",
];

/** Granularity that suits a preset's length; custom ranges keep the current choice. */
export function presetGranularity(
  preset: TimeframeChoice,
  current: HouseholdGranularity,
): HouseholdGranularity {
  switch (preset) {
    case "this-month":
    case "last-month":
      return "day";
    case "this-year":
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
};

export function HouseholdFilters({
  value,
  timeframePreset,
  options,
  onChange,
  today,
}: HouseholdFiltersProps): React.JSX.Element {
  const { t } = useTranslation("household");
  const granularityOptions: readonly SegmentedOption<HouseholdGranularity>[] = granularities.map(
    (granularity) => ({ value: granularity, label: t(`filters.granularity.${granularity}`) }),
  );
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
        <TimeframeSelector
          value={timeframe}
          presets={householdTimeframePresets}
          ariaLabel={t("filters.timeframe")}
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
        <Stack
          direction="row"
          useFlexGap
          spacing={1.5}
          sx={{ alignItems: "flex-end", flexWrap: "wrap", minWidth: 0 }}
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
          <SegmentedControl
            options={granularityOptions}
            value={value.granularity}
            onChange={(granularity) => update({ ...value, granularity })}
            ariaLabel={t("filters.granularityLabel")}
          />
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
