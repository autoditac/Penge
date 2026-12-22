/** Net-worth summary: DKK and EUR side by side with the window's change.
 * @vitest-environment jsdom
 */
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { NetWorthTotalPoint } from "../src/api/schemas";
import { formatMoney } from "../src/money";
import { renderWithTheme } from "./test-utils";

const { NetWorthSummary } = await import("../src/pages/Overview");

// Testing Library collapses the non-breaking spaces Intl puts in currency strings.
function money(value: number | null, currency: "DKK" | "EUR"): string {
  return formatMoney(value, currency).replace(/\s+/g, " ");
}

function point(asOf: string, dkk: string | null, eur: string | null): NetWorthTotalPoint {
  return { as_of: asOf, balance_dkk: dkk, balance_eur: eur };
}

describe("NetWorthSummary", () => {
  it("shows the latest DKK and EUR totals together with the signed DKK change since the window start", () => {
    renderWithTheme(
      <NetWorthSummary
        points={[
          point("2025-11-01", null, "1000000"),
          point("2025-11-03", "8000000", "1072000"),
          point("2026-04-29", "8800000", "1180000"),
        ]}
      />,
    );

    expect(screen.getByText("Net worth in DKK")).toBeInTheDocument();
    expect(screen.getByText(money(8_800_000, "DKK"))).toBeInTheDocument();
    expect(screen.getByText("Net worth in EUR")).toBeInTheDocument();
    expect(screen.getByText(money(1_180_000, "EUR"))).toBeInTheDocument();
    expect(screen.getByText(/^\+10\s?%$/)).toBeInTheDocument();
    // The change is measured on the DKK series, so it starts at its first DKK point.
    expect(document.querySelector('time[datetime="2025-11-03"]')).toHaveTextContent("3 Nov 2025");
    expect(screen.getByText(/in DKK since/)).toBeInTheDocument();
  });

  it("omits the plus sign on declines and says when no change can be computed", () => {
    const { unmount } = renderWithTheme(
      <NetWorthSummary
        points={[point("2025-11-03", "8000000", "1072000"), point("2026-04-29", "7600000", null)]}
      />,
    );
    expect(screen.getByText(/^-5\s?%$/)).toBeInTheDocument();
    expect(screen.getByText(money(null, "EUR"))).toBeInTheDocument();
    unmount();

    renderWithTheme(<NetWorthSummary points={[point("2026-04-29", null, "1180000")]} />);
    expect(screen.getByText("Change over this window unavailable")).toBeInTheDocument();
  });
});
