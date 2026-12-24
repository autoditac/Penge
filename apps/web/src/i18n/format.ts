/** Locale-aware number and date formatting for the active UI language.
 *
 * English keeps the established `en-DK` conventions; German uses `de-DE`.
 * Formatters are cached per locale and option set, so call sites can format
 * inside render without rebuilding `Intl` objects.
 */

import { currentLanguage } from "./index";

/** The `Intl` locale for the active UI language. */
export function formatLocale(): string {
  return currentLanguage() === "de" ? "de-DE" : "en-DK";
}

const numberFormats = new Map<string, Intl.NumberFormat>();
const dateFormats = new Map<string, Intl.DateTimeFormat>();

export function numberFormat(options: Intl.NumberFormatOptions = {}): Intl.NumberFormat {
  const locale = formatLocale();
  const key = `${locale}|${JSON.stringify(options)}`;
  let format = numberFormats.get(key);
  if (format === undefined) {
    format = new Intl.NumberFormat(locale, options);
    numberFormats.set(key, format);
  }
  return format;
}

export function dateTimeFormat(options: Intl.DateTimeFormatOptions = {}): Intl.DateTimeFormat {
  const locale = formatLocale();
  const key = `${locale}|${JSON.stringify(options)}`;
  let format = dateFormats.get(key);
  if (format === undefined) {
    format = new Intl.DateTimeFormat(locale, options);
    dateFormats.set(key, format);
  }
  return format;
}

const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;

/** A calendar date (YYYY-MM-DD) as shown in running text and status lines.
 *
 * English keeps the ISO form the UI has always shown; German shows
 * `29.04.2026`. Anything that is not a plain calendar date is returned as is.
 */
export function displayIsoDate(iso: string): string {
  if (currentLanguage() !== "de" || !isoDatePattern.test(iso)) {
    return iso;
  }
  return dateTimeFormat({
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${iso}T00:00:00Z`));
}
