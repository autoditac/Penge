/** Deterministic synthetic fixtures for demo mode and tests.
 *
 * Loaded only via dynamic import when `VITE_PENGE_DEMO=true`, so the fixtures
 * stay out of the production code path (issue #203). Values are invented and
 * follow the Decimal-as-string wire contract of the read API.
 */

import type {
  AccountOverviewResponse,
  AccountSummary,
  AllocationDimension,
  AllocationResponse,
  BenchmarkInfo,
  BenchmarkSeriesResponse,
  CashflowSeriesResponse,
  FeesResponse,
  FreshnessResponse,
  NetWorthSeriesResponse,
  NetWorthTotalSeriesResponse,
  NetWorthValuation,
  ReturnsScope,
  ReturnsSeriesResponse,
  ReturnsSummaryResponse,
} from "../api/schemas";
import type { AccountOverviewParams } from "../api/client";
import { accountOverviewSnapshots } from "../transforms";

export const demoAccounts: readonly AccountSummary[] = [
  {
    account_id: "acct-gls-giro",
    currency: "EUR",
    entity_id: "person-a",
    entity_name: "Person A",
    iban_masked: "****1234",
    kind: "checking",
    reporting_kind: "checking",
    last_updated_at: "2026-04-29T07:45:00Z",
    balance_changed_on: "2026-04-28",
    name: "GLS Giro ****ro",
    provider: "gls",
  },
  {
    account_id: "acct-lunar-daily",
    currency: "DKK",
    entity_id: "person-b",
    entity_name: "Person B",
    iban_masked: "****5678",
    kind: "checking",
    reporting_kind: "checking",
    last_updated_at: "2026-04-29T08:10:00Z",
    balance_changed_on: "2026-04-29",
    name: "Lunar Daily ****ly",
    provider: "lunar",
  },
  {
    account_id: "acct-nordnet-ask",
    currency: "DKK",
    entity_id: "person-b",
    entity_name: "Person B",
    iban_masked: "",
    kind: "investment",
    reporting_kind: "investment",
    last_updated_at: "2026-04-28T18:20:00Z",
    balance_changed_on: "2026-03-31",
    name: "Nordnet ASK ****SK",
    provider: "nordnet",
  },
  {
    account_id: "acct-growney-depot",
    currency: "EUR",
    entity_id: "person-a",
    entity_name: "Person A",
    iban_masked: "****3456",
    kind: "investment",
    reporting_kind: "investment",
    last_updated_at: "2026-04-27T15:30:00Z",
    balance_changed_on: "2026-04-27",
    name: "Growney Depot ****ot",
    provider: "growney",
  },
];

const DEMO_DAYS = 180;
const DEMO_START_UTC = Date.UTC(2025, 10, 1);

function isDemoStatementDay(day: number): boolean {
  return day === 0 || day === DEMO_DAYS - 1 || day % 30 === 0;
}

function demoStatementAnchorDay(day: number): number {
  if (day >= DEMO_DAYS - 1) {
    return DEMO_DAYS - 1;
  }
  return Math.floor(day / 30) * 30;
}

function demoTotalDkkAt(day: number): number {
  const drift = day * 3_100;
  const wobble = Math.round(Math.sin(day / 9) * 42_000);
  return 8_740_000 + drift + wobble;
}

function netWorthPoints(): NetWorthTotalSeriesResponse["points"] {
  const points: NetWorthTotalSeriesResponse["points"][number][] = [];
  for (let day = 0; day < DEMO_DAYS; day += 1) {
    const date = new Date(DEMO_START_UTC + day * 24 * 60 * 60 * 1000);
    const dkk = demoTotalDkkAt(day);
    const eur = Math.round(dkk / 7.46);
    const stmtDay = demoStatementAnchorDay(day);
    const stmtDkk = demoTotalDkkAt(stmtDay);
    const stmtEur = Math.round(stmtDkk / 7.46);
    const estimated = !isDemoStatementDay(day) && (dkk !== stmtDkk || eur !== stmtEur);
    points.push({
      as_of: date.toISOString().slice(0, 10),
      balance_dkk: `${dkk}.0000`,
      balance_eur: `${eur}.0000`,
      estimated,
      statement_balance_dkk: `${stmtDkk}.0000`,
      statement_balance_eur: `${stmtEur}.0000`,
    });
  }
  return points;
}

export const demoNetWorthTotal: NetWorthTotalSeriesResponse = {
  limit: 1000,
  offset: 0,
  points: netWorthPoints(),
  total: DEMO_DAYS,
};

export function demoNetWorthTotalFor(valuation: NetWorthValuation): NetWorthTotalSeriesResponse {
  if (valuation === "chart") {
    return demoNetWorthTotal;
  }
  return {
    ...demoNetWorthTotal,
    points: demoNetWorthTotal.points.map((point) => ({
      ...point,
      balance_dkk: point.statement_balance_dkk,
      balance_eur: point.statement_balance_eur,
      estimated: false,
    })),
  };
}

const accountBaseEur: Readonly<Record<string, number>> = {
  "acct-gls-giro": 18_000,
  "acct-lunar-daily": 9_500,
  "acct-nordnet-ask": 310_000,
  "acct-growney-depot": 240_000,
};

function demoAccountEurAt(account: AccountSummary, day: number): number {
  const base = accountBaseEur[account.account_id] ?? 10_000;
  const growth = account.kind === "investment" ? day * 90 : day * 4;
  const wobble =
    account.kind === "investment" ? Math.round(Math.sin(day / 7) * 4_500) : (day % 11) * 30;
  return base + growth + wobble;
}

function netWorthByAccountPoints(): NetWorthSeriesResponse["points"] {
  const points: NetWorthSeriesResponse["points"][number][] = [];
  for (let day = 0; day < DEMO_DAYS; day += 1) {
    const date = new Date(DEMO_START_UTC + day * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const stmtDay = demoStatementAnchorDay(day);
    for (const account of demoAccounts) {
      const eur = demoAccountEurAt(account, day);
      const dkk = Math.round(eur * 7.46);
      const acctCcy = account.currency === "DKK" ? dkk : eur;
      const monthly = account.kind === "investment";
      const stmtEur = monthly ? demoAccountEurAt(account, stmtDay) : eur;
      const stmtDkk = Math.round(stmtEur * 7.46);
      const stmtAcctCcy = account.currency === "DKK" ? stmtDkk : stmtEur;
      const estimated = monthly && !isDemoStatementDay(day) && acctCcy !== stmtAcctCcy;
      points.push({
        account_currency: account.currency,
        account_id: account.account_id,
        as_of: date,
        balance_acct_ccy: `${acctCcy}.0000`,
        balance_dkk: `${dkk}.0000`,
        balance_eur: `${eur}.0000`,
        entity_id: account.entity_id,
        estimated,
        statement_balance_acct_ccy: `${stmtAcctCcy}.0000`,
        statement_balance_dkk: `${stmtDkk}.0000`,
        statement_balance_eur: `${stmtEur}.0000`,
      });
    }
  }
  return points;
}

export const demoNetWorthByAccount: NetWorthSeriesResponse = {
  limit: 10000,
  offset: 0,
  points: netWorthByAccountPoints(),
  total: 720,
};

export function demoNetWorthByAccountFor(valuation: NetWorthValuation): NetWorthSeriesResponse {
  if (valuation === "chart") {
    return demoNetWorthByAccount;
  }
  return {
    ...demoNetWorthByAccount,
    points: demoNetWorthByAccount.points.map((point) => ({
      ...point,
      balance_acct_ccy: point.statement_balance_acct_ccy,
      balance_dkk: point.statement_balance_dkk,
      balance_eur: point.statement_balance_eur,
      estimated: false,
    })),
  };
}

export function demoAccountOverview(params: AccountOverviewParams): AccountOverviewResponse {
  return {
    accounts: [...demoAccounts],
    snapshots: accountOverviewSnapshots(demoNetWorthByAccountFor("statement").points, params),
  };
}

export const demoAllocationByKind: AllocationResponse = {
  as_of: "2026-04-29",
  by: "kind",
  slices: [
    {
      balance_dkk: "1450000.0000",
      balance_eur: "194370.0000",
      label: "checking",
      weight_dkk: "0.1583",
      weight_eur: "0.1583",
    },
    {
      balance_dkk: "4300000.0000",
      balance_eur: "576407.0000",
      label: "pension",
      weight_dkk: "0.4694",
      weight_eur: "0.4694",
    },
    {
      balance_dkk: "2990000.0000",
      balance_eur: "400804.0000",
      label: "investment",
      weight_dkk: "0.3264",
      weight_eur: "0.3264",
    },
    {
      balance_dkk: "420000.0000",
      balance_eur: "56300.0000",
      label: "real_estate",
      weight_dkk: "0.0459",
      weight_eur: "0.0459",
    },
  ],
};

function cashflowPoints(): CashflowSeriesResponse["points"] {
  const points: CashflowSeriesResponse["points"][number][] = [];
  const start = Date.UTC(2025, 2, 1);
  for (let day = 0; day < 425; day += 3) {
    const date = new Date(start + day * 24 * 60 * 60 * 1000);
    const inflow = day % 9 === 0 ? 52_000 : 1_200;
    const outflow = 9_400 + (day % 5) * 850;
    points.push({
      account_currency: "DKK",
      account_id: "acct-lunar-daily",
      as_of: date.toISOString().slice(0, 10),
      entity_id: "person-b",
      inflow_acct_ccy: `${inflow}.0000`,
      inflow_dkk: `${inflow}.0000`,
      inflow_eur: `${Math.round(inflow / 7.46)}.0000`,
      net_acct_ccy: `${inflow - outflow}.0000`,
      net_dkk: `${inflow - outflow}.0000`,
      net_eur: `${Math.round((inflow - outflow) / 7.46)}.0000`,
      outflow_acct_ccy: `${outflow}.0000`,
      outflow_dkk: `${outflow}.0000`,
      outflow_eur: `${Math.round(outflow / 7.46)}.0000`,
    });
  }
  return points;
}

export const demoCashflowDaily: CashflowSeriesResponse = {
  limit: 1000,
  offset: 0,
  points: cashflowPoints(),
  total: 142,
};

export const demoFreshness: FreshnessResponse = {
  marts: [
    { latest_as_of: "2026-04-29", mart: "mart_net_worth_daily", row_count: 48_211 },
    { latest_as_of: "2026-04-29", mart: "mart_cashflow_daily", row_count: 12_904 },
    { latest_as_of: "2026-04-29", mart: "mart_returns_daily", row_count: 3_640 },
  ],
};

/* ---- returns, benchmarks, fees (#206) ---- */

const demoScopeKeys: Readonly<Record<ReturnsScope, readonly string[]>> = {
  account: ["acct-nordnet-ask", "acct-growney-depot"],
  asset_class: ["fund", "cash"],
  household: ["household"],
};

function demoReturnsPoints(scope: ReturnsScope): ReturnsSeriesResponse["points"] {
  const points: ReturnsSeriesResponse["points"][number][] = [];
  const start = Date.UTC(2025, 10, 1);
  for (const [keyIndex, scopeKey] of demoScopeKeys[scope].entries()) {
    let valueEur = scopeKey === "cash" ? 28_000 : 250_000 + keyIndex * 60_000;
    for (let day = 0; day < 180; day += 1) {
      const date = new Date(start + day * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const daily = scopeKey === "cash" ? 1 : 1 + Math.sin(day / 11 + keyIndex) * 0.004 + 0.00035;
      const begin = valueEur;
      const flow = day % 30 === 14 && scopeKey !== "cash" ? 1_500 : 0;
      const end = Math.round((begin + flow) * daily);
      valueEur = end;
      points.push({
        as_of: date,
        begin_mv_dkk: `${Math.round(begin * 7.46)}.0000`,
        begin_mv_eur: `${begin}.0000`,
        end_mv_dkk: `${Math.round(end * 7.46)}.0000`,
        end_mv_eur: `${end}.0000`,
        onboarding_dkk: "0.0000",
        onboarding_eur: "0.0000",
        net_flow_dkk: `${Math.round(flow * 7.46)}.0000`,
        net_flow_eur: `${flow}.0000`,
        return_factor_dkk: daily.toFixed(10),
        return_factor_eur: daily.toFixed(10),
        is_pfa_handover: false,
        scope,
        scope_key: scopeKey,
      });
    }
  }
  return points;
}

export function demoReturnsDaily(scope: ReturnsScope): ReturnsSeriesResponse {
  const points = demoReturnsPoints(scope);
  return { limit: 10000, offset: 0, points, total: points.length };
}

export function demoReturnsSummary(scope: ReturnsScope): ReturnsSummaryResponse {
  const entries = demoScopeKeys[scope].map((scopeKey, index) => {
    const cumulative = scopeKey === "cash" ? "0.0000" : (0.0612 + index * 0.013).toFixed(4);
    const annualized = scopeKey === "cash" ? 0 : 0.131 + index * 0.021;
    return {
      days: 180,
      dkk: {
        annualized_return: annualized,
        cumulative_return: cumulative,
        error: null,
        mwr_annualized: scopeKey === "cash" ? 0 : annualized - 0.012,
      },
      end_date: "2026-04-29",
      eur: {
        annualized_return: annualized,
        cumulative_return: cumulative,
        error: null,
        mwr_annualized: scopeKey === "cash" ? 0 : annualized - 0.012,
      },
      scope,
      scope_key: scopeKey,
      start_date: "2025-11-01",
    };
  });
  return { entries, scope, since: "2025-11-01", until: "2026-04-29" };
}

export const demoBenchmarks: readonly BenchmarkInfo[] = [
  {
    currency: "EUR",
    first_as_of: "2025-11-01",
    instrument_id: "demo-msci-world",
    last_as_of: "2026-04-29",
    name: "Demo MSCI World ETF",
    points: 180,
    ticker: "DEMO.W",
  },
];

export function demoBenchmarkDaily(instrumentId: string): BenchmarkSeriesResponse {
  const points: BenchmarkSeriesResponse["points"][number][] = [];
  const start = Date.UTC(2025, 10, 1);
  let close = 96;
  for (let day = 0; day < 180; day += 1) {
    const date = new Date(start + day * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    close *= 1 + Math.sin(day / 13) * 0.005 + 0.0005;
    points.push({ as_of: date, close: close.toFixed(4), currency: "EUR" });
  }
  return { instrument_id: instrumentId, limit: 10000, offset: 0, points, total: points.length };
}

export const demoFees: FeesResponse = {
  rows: [
    {
      account_id: "acct-nordnet-ask",
      fees_dkk: "1641.2000",
      fees_eur: "220.0000",
      year: 2025,
    },
    {
      account_id: "acct-growney-depot",
      fees_dkk: "2812.4200",
      fees_eur: "377.0000",
      year: 2025,
    },
    {
      account_id: "acct-nordnet-ask",
      fees_dkk: "574.4200",
      fees_eur: "77.0000",
      year: 2026,
    },
    {
      account_id: "acct-growney-depot",
      fees_dkk: "1119.0000",
      fees_eur: "150.0000",
      year: 2026,
    },
  ],
  since: "2025-01-01",
  until: "2026-04-29",
};

export function demoAllocation(by: AllocationDimension): AllocationResponse {
  if (by === "kind") {
    return demoAllocationByKind;
  }
  return {
    ...demoAllocationByKind,
    by,
    slices:
      by === "currency"
        ? [
            {
              balance_dkk: "6170000.0000",
              balance_eur: "827077.0000",
              label: "DKK",
              weight_dkk: "0.6736",
              weight_eur: "0.6736",
            },
            {
              balance_dkk: "2990000.0000",
              balance_eur: "400804.0000",
              label: "EUR",
              weight_dkk: "0.3264",
              weight_eur: "0.3264",
            },
          ]
        : [
            {
              balance_dkk: "5210000.0000",
              balance_eur: "698391.0000",
              label: "Person B",
              weight_dkk: "0.5688",
              weight_eur: "0.5688",
            },
            {
              balance_dkk: "3950000.0000",
              balance_eur: "529490.0000",
              label: "Person A",
              weight_dkk: "0.4312",
              weight_eur: "0.4312",
            },
          ],
  };
}
