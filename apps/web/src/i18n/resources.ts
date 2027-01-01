/** Bundled translation resources: one namespace per UI area, English and German. */

import deAsk from "./locales/de/ask";
import deCommon from "./locales/de/common";
import deConnections from "./locales/de/connections";
import deHousehold from "./locales/de/household";
import deImports from "./locales/de/imports";
import deOverview from "./locales/de/overview";
import dePerformance from "./locales/de/performance";
import dePlanning from "./locales/de/planning";
import deShell from "./locales/de/shell";
import deWrapped from "./locales/de/wrapped";
import enAsk from "./locales/en/ask";
import enCommon from "./locales/en/common";
import enConnections from "./locales/en/connections";
import enHousehold from "./locales/en/household";
import enImports from "./locales/en/imports";
import enOverview from "./locales/en/overview";
import enPerformance from "./locales/en/performance";
import enPlanning from "./locales/en/planning";
import enShell from "./locales/en/shell";
import enWrapped from "./locales/en/wrapped";

export const en = {
  common: enCommon,
  shell: enShell,
  overview: enOverview,
  performance: enPerformance,
  household: enHousehold,
  imports: enImports,
  connections: enConnections,
  ask: enAsk,
  planning: enPlanning,
  wrapped: enWrapped,
} as const;

export const de = {
  common: deCommon,
  shell: deShell,
  overview: deOverview,
  performance: dePerformance,
  household: deHousehold,
  imports: deImports,
  connections: deConnections,
  ask: deAsk,
  planning: dePlanning,
  wrapped: deWrapped,
} as const;

export type Namespace = keyof typeof en;

export const namespaces = Object.keys(en) as Namespace[];

export const resources = { en, de } as const;
