/** Calendar timeframe presets shared by the reporting surfaces (#445). */

import { demoMode } from "./api/client";
import { calendarMonthsAgo } from "./transforms";

export type TimeframePreset =
  "this-month" | "last-month" | "this-year" | "last-3-months" | "last-12-months" | "all";

export type TimeframeChoice = TimeframePreset | "custom";

/** An inclusive calendar range (YYYY-MM-DD) and the choice that produced it. */
export type Timeframe = {
  readonly preset: TimeframeChoice;
  readonly since: string;
  readonly until: string;
};

export const timeframeLabels: Readonly<Record<TimeframeChoice, string>> = {
  "this-month": "This month",
  "last-month": "Last month",
  "this-year": "This year",
  "last-3-months": "Last 3 months",
  "last-12-months": "Last 12 months",
  all: "All",
  custom: "Custom",
};

/** The last day of the synthetic demo history in `src/demo/fixtures.ts`. */
export const DEMO_TODAY = "2026-04-29";

// "All" reaches back a century, matching the previous Performance range.
const ALL_HISTORY_MONTHS = 1200;

const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;

/** A calendar date in the viewer's timezone as YYYY-MM-DD. */
export function localIsoDate(date: Date = new Date()): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** The date presets are anchored to; demo mode uses the end of its fixed history. */
export function timeframeToday(): string {
  return demoMode ? DEMO_TODAY : localIsoDate();
}

/** Inclusive range for a preset, relative to `today` (YYYY-MM-DD). */
export function timeframeRange(
  preset: TimeframePreset,
  today: string,
): { readonly since: string; readonly until: string } {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  switch (preset) {
    case "this-month":
      return { since: `${today.slice(0, 7)}-01`, until: today };
    case "last-month": {
      const firstOfLastMonth = new Date(Date.UTC(year, month - 2, 1));
      const lastOfLastMonth = new Date(Date.UTC(year, month - 1, 0));
      return {
        since: firstOfLastMonth.toISOString().slice(0, 10),
        until: lastOfLastMonth.toISOString().slice(0, 10),
      };
    }
    case "this-year":
      return { since: `${today.slice(0, 4)}-01-01`, until: today };
    case "last-3-months":
      return { since: calendarMonthsAgo(today, 3), until: today };
    case "last-12-months":
      return { since: calendarMonthsAgo(today, 12), until: today };
    case "all":
      return { since: calendarMonthsAgo(today, ALL_HISTORY_MONTHS), until: today };
  }
}

export function presetTimeframe(preset: TimeframePreset, today: string): Timeframe {
  return { preset, ...timeframeRange(preset, today) };
}

/** True for two well-formed dates where the start is not after the end. */
export function isValidRange(since: string, until: string): boolean {
  return isoDatePattern.test(since) && isoDatePattern.test(until) && since <= until;
}

/** Human description of a timeframe for panel captions. */
export function describeTimeframe(timeframe: Timeframe): string {
  if (timeframe.preset === "custom") {
    return `${timeframe.since} to ${timeframe.until}`;
  }
  return timeframeLabels[timeframe.preset];
}
