import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchAllNetWorthByAccount,
  fetchCashflowDaily,
  fetchNetWorthTotal,
  resolveApiBaseUrl,
} from "../src/api/client";

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function point(accountId: string, asOf: string) {
  return {
    account_currency: "EUR",
    account_id: accountId,
    as_of: asOf,
    balance_acct_ccy: "100.0000",
    balance_dkk: "746.0000",
    balance_eur: "100.0000",
    entity_id: "entity-1",
    estimated: false,
    statement_balance_acct_ccy: "100.0000",
    statement_balance_dkk: "746.0000",
    statement_balance_eur: "100.0000",
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchAllNetWorthByAccount", () => {
  it("follows offset pagination until all account points are loaded", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          limit: 2,
          offset: 0,
          points: [point("a1", "2026-01-01"), point("a2", "2026-01-01")],
          total: 3,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          limit: 2,
          offset: 2,
          points: [point("a1", "2026-01-02")],
          total: 3,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchAllNetWorthByAccount({ since: "2026-01-01", limit: 2 });

    expect(result.points).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondUrl = fetchMock.mock.calls[1]?.[0];
    expect(secondUrl).toBeInstanceOf(URL);
    expect((secondUrl as URL).searchParams.get("offset")).toBe("2");
  });
});

describe("paginated series fetchers", () => {
  it("loads every net-worth total page with the default page size and completeness flag", async () => {
    const total = (asOf: string) => ({
      as_of: asOf,
      balance_dkk: "746.0000",
      balance_eur: null,
      estimated: true,
      statement_balance_dkk: "740.0000",
      statement_balance_eur: null,
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ limit: 10000, offset: 0, points: [total("2026-01-01")], total: 2 }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ limit: 10000, offset: 1, points: [total("2026-01-02")], total: 2 }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchNetWorthTotal({
      since: "2020-01-01",
      require_complete_dkk: true,
      valuation: "chart",
    });

    expect(result.points.map((entry) => entry.as_of)).toEqual(["2026-01-01", "2026-01-02"]);
    expect(result.total).toBe(2);
    const urls = fetchMock.mock.calls.map((call) => call[0] as URL);
    expect(urls.map((url) => url.searchParams.get("offset"))).toEqual(["0", "1"]);
    expect(urls[0]?.searchParams.get("limit")).toBe("10000");
    expect(urls[1]?.searchParams.get("require_complete_dkk")).toBe("true");
    expect(urls[1]?.searchParams.get("valuation")).toBe("chart");
    expect(urls[1]?.searchParams.get("group")).toBe("total");
  });

  it("fails instead of looping when the API returns an empty page before the total", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          limit: 1,
          offset: 0,
          points: [
            {
              account_currency: "DKK",
              account_id: "a1",
              as_of: "2026-01-01",
              entity_id: "entity-1",
              inflow_acct_ccy: "0",
              inflow_dkk: "0",
              inflow_eur: "0",
              net_acct_ccy: "0",
              net_dkk: "0",
              net_eur: "0",
              outflow_acct_ccy: "0",
              outflow_dkk: "0",
              outflow_eur: "0",
            },
          ],
          total: 3,
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ limit: 1, offset: 1, points: [], total: 3 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchCashflowDaily({ limit: 1 })).rejects.toMatchObject({
      code: "api_invalid_pagination",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("resolveApiBaseUrl", () => {
  it("resolves same-origin against the active browser origin without baking a hostname", () => {
    expect(resolveApiBaseUrl("same-origin", "https://penge.example.test")).toBe(
      "https://penge.example.test",
    );
  });

  it("preserves explicit URLs and defaults unset values to loopback", () => {
    expect(resolveApiBaseUrl("http://127.0.0.1:9000", "https://penge.example.test")).toBe(
      "http://127.0.0.1:9000",
    );
    expect(resolveApiBaseUrl(undefined, "https://penge.example.test")).toBe(
      "http://127.0.0.1:8000",
    );
  });
});
