import { currentLanguage } from "../i18n";
import { dateTimeFormat, displayIsoDate, numberFormat } from "../i18n/format";

/** A server timestamp as shown in household status lines.
 *
 * English keeps the raw ISO timestamp the UI has always shown; German shows
 * the local date and time (`03.10.2026, 11:00`). Plain calendar dates go through
 * `displayIsoDate`; values that do not parse are returned as is.
 */
export function displayHouseholdTimestamp(iso: string): string {
  if (currentLanguage() !== "de") {
    return iso;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    return displayIsoDate(iso);
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return dateTimeFormat({
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

/** A count in household prose: unformatted in English (as before), grouped in German. */
export function displayHouseholdCount(value: number): string {
  return currentLanguage() === "de" ? numberFormat().format(value) : String(value);
}
