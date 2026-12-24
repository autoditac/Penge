import { currentLanguage } from "../i18n";
import { numberFormat } from "../i18n/format";
import { formatMoney, parseDecimal } from "../money";

const exactDecimalPattern = /^([+-]?)(\d+)(?:\.(\d+))?$/;

/** A source amount with every stored decimal digit, never rounded. English keeps the API
 * string as is; German groups thousands and uses a decimal comma ("-1.234,50 EUR"). */
export function formatExactSourceAmount(amount: string, currency: string): string {
  const match = exactDecimalPattern.exec(amount);
  if (currentLanguage() !== "de" || match === null) {
    return `${amount} ${currency}`;
  }
  const [, sign, integer = "0", fraction] = match;
  const grouped = numberFormat({ maximumFractionDigits: 0 }).format(BigInt(integer));
  return `${sign === "-" ? "-" : ""}${grouped}${fraction === undefined ? "" : `,${fraction}`} ${currency}`;
}

export function formatHouseholdSourceAmount(amount: string, currency: string): string {
  if (currency === "EUR" || currency === "DKK") {
    return formatMoney(parseDecimal(amount), currency);
  }
  return `${amount} ${currency}`;
}

export function isHouseholdClassificationCurrency(value: string): value is "EUR" | "DKK" {
  return value === "EUR" || value === "DKK";
}
