import { describe, expect, it } from "vitest";

import { i18n } from "../src/i18n";
import {
  applyEdits,
  canCommit,
  editableFields,
  formatTimestamp,
  rowBadge,
  rowSummary,
  shortSha,
  sourceLabel,
  summarizeIssues,
} from "../src/imports/transforms";

describe("sourceLabel", () => {
  it("maps known sources to human labels", () => {
    expect(sourceLabel("nordnet_transactions")).toContain("Nordnet");
    expect(sourceLabel("nordnet_holdings")).toBe("Nordnet holdings (CSV)");
    expect(sourceLabel("nordnet_bundle")).toBe("Nordnet bundle (JSON)");
    expect(sourceLabel("growney")).toContain("Growney");
    expect(sourceLabel("growney_bundle")).toBe("Growney bundle (JSON)");
    expect(sourceLabel("pfa")).toContain("PFA");
    expect(sourceLabel("manual_balances")).toContain("Manual");
  });

  it("falls back to the raw source id", () => {
    expect(sourceLabel("unknown_source")).toBe("unknown_source");
  });
});

describe("rowBadge", () => {
  it("maps statuses to tones", () => {
    expect(rowBadge({ status: "ok", excluded: false })).toEqual({ label: "ok", tone: "good" });
    expect(rowBadge({ status: "warning", excluded: false })).toEqual({
      label: "duplicate",
      tone: "watch",
    });

    expect(rowBadge({ status: "error", excluded: false })).toEqual({
      label: "error",
      tone: "critical",
    });
  });

  describe("rowSummary", () => {
    it("distinguishes a PFA product balance from a non-additive policy summary", () => {
      expect(
        rowSummary({
          kind: "product",
          payload: { scheme_kind: "livrente", balance_dkk: "250.01" },
          issues: [],
        }),
      ).toBe("livrente · 250.01 DKK");
      expect(
        rowSummary({
          kind: "policy_summary",
          payload: { closing_balance_dkk: "485.98" },
          issues: [],
        }),
      ).toBe("Policy balance: 485.98 DKK · For reference only, not added to holdings");
      expect(
        rowSummary({
          kind: "growney_historical_valuation",
          payload: { as_of: "2026-12-29", market_value_eur: "1240.50" },
          issues: [],
        }),
      ).toBe("2026-12-29 · 1240.50 EUR");
    });

    it("formats Mit PFA JSON bundle observation rows", () => {
      expect(
        rowSummary({
          kind: "pfa_historical_balance",
          payload: { as_of: "2025-12-31", total_dkk: "900.00" },
          issues: [],
        }),
      ).toBe("2025-12-31 · 900.00 DKK");
      expect(
        rowSummary({
          kind: "pfa_contribution",
          payload: { payment_date: "2026-01-31", amount_dkk: "100.00" },
          issues: [],
        }),
      ).toBe("2026-01-31 · 100.00 DKK");
      expect(
        rowSummary({
          kind: "pfa_payout_projection",
          payload: {
            year: 2046,
            ratepension_pre_tax_dkk: "120000.00",
            livrente_pre_tax_dkk: "180000.00",
          },
          issues: [],
        }),
      ).toBe("2046 · Ratepension 120000.00 DKK · Livrente 180000.00 DKK");
      expect(
        rowSummary({
          kind: "cash_balance",
          payload: {
            account_number: "99999990",
            as_of: "2026-12-30",
            currency: "EUR",
            saldo: "42.10",
          },
          issues: [],
        }),
      ).toBe("99999990 · 2026-12-30 · 42.10 EUR");
    });

    it("shows the market value when reviewing a Nordnet holding", () => {
      expect(
        rowSummary({
          kind: "holding",
          payload: { name: "Synthetic Fund", quantity: "345", market_value_dkk: "49888.76" },
          issues: [],
        }),
      ).toBe("Synthetic Fund · 345 units · 49888.76 DKK");
    });

    it("prioritizes validation issues over values", () => {
      expect(
        rowSummary({
          kind: "holding",
          payload: { name: "Synthetic Fund", market_value_dkk: "10" },
          issues: [{ code: "invalid", detail: "Unknown ISIN" }],
        }),
      ).toBe("Unknown ISIN");
    });

    it("retains the generic summary for Growney holdings valued in EUR", () => {
      expect(
        rowSummary({
          kind: "holding",
          payload: { name: "Synthetic Fund", quantity: "2", market_value_eur: "125.00" },
          issues: [],
        }),
      ).toBe("name: Synthetic Fund · quantity: 2 · market_value_eur: 125.00");
    });
  });

  it("lets exclusion win over status", () => {
    expect(rowBadge({ status: "error", excluded: true })).toEqual({
      label: "excluded",
      tone: "info",
    });
  });
});

describe("summarizeIssues", () => {
  it("joins issue details", () => {
    expect(
      summarizeIssues([
        { code: "duplicate", detail: "already imported" },
        { code: "invalid", detail: "bad currency" },
      ]),
    ).toBe("already imported; bad currency");
    expect(summarizeIssues([])).toBe("");
  });
});

describe("editableFields", () => {
  it("extracts scalar fields as strings", () => {
    expect(
      editableFields({
        currency: "EUR",
        balance: "100.00",
        quantity: 4,
        active: true,
        note: null,
      }),
    ).toEqual([
      { key: "currency", value: "EUR" },
      { key: "balance", value: "100.00" },
      { key: "quantity", value: "4" },
      { key: "active", value: "true" },
      { key: "note", value: "" },
    ]);
  });

  it("skips nested objects and arrays", () => {
    expect(editableFields({ nested: { a: 1 }, list: [1, 2], name: "x" })).toEqual([
      { key: "name", value: "x" },
    ]);
  });
});

describe("applyEdits", () => {
  it("overlays edits and maps empty strings to null", () => {
    const payload = { currency: "XXX", balance: "1.00", nested: { keep: true } };
    expect(applyEdits(payload, { currency: "EUR", balance: "" })).toEqual({
      currency: "EUR",
      balance: null,
      nested: { keep: true },
    });
  });

  it("does not mutate the original payload", () => {
    const payload = { currency: "XXX" };
    applyEdits(payload, { currency: "EUR" });
    expect(payload.currency).toBe("XXX");
  });
});

describe("canCommit", () => {
  it("requires at least one row", () => {
    expect(canCommit([])).toBe(false);
    expect(canCommit([], true)).toBe(true);
  });

  it("accepts ok and warning rows", () => {
    expect(
      canCommit([
        { status: "ok", excluded: false },
        { status: "warning", excluded: false },
      ]),
    ).toBe(true);
  });

  it("rejects included error rows but accepts excluded ones", () => {
    expect(
      canCommit([
        { status: "ok", excluded: false },
        { status: "error", excluded: false },
      ]),
    ).toBe(false);
    expect(
      canCommit([
        { status: "ok", excluded: false },
        { status: "error", excluded: true },
      ]),
    ).toBe(true);
  });

  it("does not treat excluding all positions as an empty Nordnet statement", () => {
    expect(canCommit([{ status: "ok", excluded: true }], true)).toBe(false);
  });
});

describe("shortSha", () => {
  it("truncates to twelve characters", () => {
    expect(shortSha("abcdef0123456789deadbeef")).toBe("abcdef012345");
  });
});

describe("formatTimestamp", () => {
  it("renders a localized timestamp", () => {
    expect(formatTimestamp("2026-06-01T09:00:00Z")).toMatch(/2026/);
  });

  it("falls back to the raw string when unparsable", () => {
    expect(formatTimestamp("not-a-date")).toBe("not-a-date");
  });
});

describe("German labels", () => {
  it("translates source labels, badges, holding summaries and timestamps", async () => {
    await i18n.changeLanguage("de");

    expect(sourceLabel("nordnet_holdings")).toBe("Nordnet-Depotbestand (CSV)");
    expect(sourceLabel("unknown_source")).toBe("unknown_source");
    expect(rowBadge({ status: "warning", excluded: false })).toEqual({
      label: "Duplikat",
      tone: "watch",
    });
    expect(
      rowSummary({
        kind: "holding",
        payload: { name: "Synthetic Fund", quantity: "1.5", market_value_dkk: "49888.76" },
        issues: [],
      }),
    ).toBe("Synthetic Fund · 1,5 Stück · 49.888,76 DKK");
    expect(
      rowSummary({
        kind: "product",
        payload: { scheme_kind: "livrente", balance_dkk: "1250.01" },
        issues: [],
      }),
    ).toBe("livrente · 1.250,01 DKK");
    expect(
      rowSummary({
        kind: "policy_summary",
        payload: { closing_balance_dkk: "485.98" },
        issues: [],
      }),
    ).toMatch(/^Policenguthaben: 485,98 DKK/);
    expect(formatTimestamp("2026-06-01T09:00:00Z")).toMatch(/^01\.06\.2026, \d{2}:\d{2}$/);
  });

  it("pluralises row counts", async () => {
    await i18n.changeLanguage("de");

    expect(i18n.t("imports:rowCounts.duplicates", { count: 1 })).toBe("1 Duplikat");
    expect(i18n.t("imports:rowCounts.duplicates", { count: 3 })).toBe("3 Duplikate");
  });
});
