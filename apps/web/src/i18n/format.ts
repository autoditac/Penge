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

const exactDecimalPattern = /^([+-]?)(\d+)(?:\.(\d+))?$/;

/** A plain decimal string ("-1234.50") with every digit kept, never rounded.
 *
 * English returns it unchanged. German swaps the separators ("-1.234,50"), so a
 * dot is never read as a German thousands separator. Anything that is not a
 * plain decimal is returned as is.
 */
export function formatExactDecimal(value: string): string {
  const match = exactDecimalPattern.exec(value);
  if (currentLanguage() !== "de" || match === null) {
    return value;
  }
  const [, sign, integer = "0", fraction] = match;
  const grouped = numberFormat({ maximumFractionDigits: 0 }).format(BigInt(integer));
  return `${sign === "-" ? "-" : ""}${grouped}${fraction === undefined ? "" : `,${fraction}`}`;
}

/** A chart tooltip value in the active language, with every digit ECharts would show.
 *
 * ECharts' default tooltip always writes English separators ("1,234.5"); this is
 * the same value with the active language's separators instead.
 */
export function formatChartTooltipValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map(formatChartTooltipValue).join(" · ");
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? formatExactDecimal(String(value)) : "-";
  }
  if (typeof value === "string") {
    return value.trim() === "" ? "-" : formatExactDecimal(value);
  }
  return value === null || value === undefined ? "-" : String(value);
}
