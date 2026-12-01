import { afterEach, describe, expect, it } from "vitest";

import {
  isTextRedactionEnabled,
  redactText,
  redactTextBounded,
  setTextRedactionEnabled,
} from "../src/redact.js";
import { searchHouseholdTransactionsTool } from "../src/tools/searchHouseholdTransactions.js";

afterEach(() => {
  setTextRedactionEnabled(true);
});

describe("redactTextBounded", () => {
  it("reapplies the wire bound after redaction expands a value", () => {
    const value = `${"x".repeat(191)} 12345678`;
    const redacted = redactTextBounded(value, 200);
    expect(redacted).toHaveLength(200);
    expect(redacted).not.toContain("12345678");
  });

  it("does not split a surrogate pair at the output boundary", () => {
    expect(redactTextBounded(`${"x".repeat(199)}😀`, 200)).toBe("x".repeat(199));
  });

  it("preserves free-text identifiers when redaction is disabled while still enforcing UTF-16 wire bounds", () => {
    setTextRedactionEnabled(false);
    expect(isTextRedactionEnabled()).toBe(false);
    expect(redactText("Invoice 1234567890")).toBe("Invoice 1234567890");
    expect(redactTextBounded(`Ref 1234567890 ${"x".repeat(190)}😀`, 200)).toBe(
      `Ref 1234567890 ${"x".repeat(185)}`,
    );
    expect(redactText("Invoice 1234567890", { redact: true })).toBe("Invoice [REDACTED]");
  });

  it("widens search_household_transactions bounds only when configured for local analysis", () => {
    const runner = {
      query: async <R extends Record<string, unknown>>() => ({ rows: [] as R[] }),
    };
    const restricted = searchHouseholdTransactionsTool({ runner });
    expect(() =>
      restricted.inputSchema.parse({
        date_range: { from: "2023-01-01", to: "2025-12-31" },
        limit: 100,
      }),
    ).toThrow();

    const unrestricted = searchHouseholdTransactionsTool({
      runner,
      maxDateRangeDays: 4000,
      maxLimit: 200,
    });
    expect(
      unrestricted.inputSchema.parse({
        date_range: { from: "2023-01-01", to: "2025-12-31" },
        limit: 200,
      }),
    ).toMatchObject({
      date_range: { from: "2023-01-01", to: "2025-12-31" },
      limit: 200,
    });
  });
});
