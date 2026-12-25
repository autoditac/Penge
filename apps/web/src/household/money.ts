import { formatExactDecimal } from "../i18n/format";
import { formatMoney, parseDecimal } from "../money";

/** A source amount with every stored decimal digit, never rounded. English keeps the API
 * string as is; German groups thousands and uses a decimal comma ("-1.234,50 EUR"). */
export function formatExactSourceAmount(amount: string, currency: string): string {
  return `${formatExactDecimal(amount)} ${currency}`;
}

export function formatHouseholdSourceAmount(amount: string, currency: string): string {
  if (currency === "EUR" || currency === "DKK") {
    return formatMoney(parseDecimal(amount), currency);
  }
  return formatExactSourceAmount(amount, currency);
}

export function isHouseholdClassificationCurrency(value: string): value is "EUR" | "DKK" {
  return value === "EUR" || value === "DKK";
}

export function householdAmountSign(amount: string): -1 | 0 | 1 {
  const magnitude = amount.replace(/[+-]/g, "").replace(".", "");
  if (!/^\d+$/.test(magnitude) || /^0+$/.test(magnitude)) {
    return 0;
  }
  return amount.startsWith("-") ? -1 : 1;
}
