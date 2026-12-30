/** Display names for account `reporting_kind` and instrument `kind` identifiers. */

import { i18n } from "./i18n";

const knownAccountKinds = [
  "checking",
  "savings",
  "investment",
  "aktiedepot",
  "aktiesparekonto",
  "ratepension",
  "livrente",
  "aldersopsparing",
  "pension",
  "real_estate",
] as const;

const knownAssetClasses = [
  "cash",
  "fund",
  "etf",
  "stock",
  "security",
  "bond",
  "pension",
  "real_estate",
] as const;

function isOneOf<T extends string>(values: readonly T[], value: string): value is T {
  return (values as readonly string[]).includes(value);
}

/** The account kind's name in the active UI language; unknown kinds are shown as stored. */
export function accountKindLabel(kind: string): string {
  return isOneOf(knownAccountKinds, kind) ? i18n.t(`common:accountKinds.${kind}`) : kind;
}

/** The instrument kind's name in the active UI language; unknown kinds are shown as stored. */
export function assetClassLabel(kind: string): string {
  return isOneOf(knownAssetClasses, kind) ? i18n.t(`common:assetClasses.${kind}`) : kind;
}
