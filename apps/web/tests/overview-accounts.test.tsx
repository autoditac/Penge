/** Responsive tracked-account balance presentation.
 * @vitest-environment jsdom
 */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import type { AccountSummary, NetWorthPoint } from "../src/api/schemas";
import { renderWithTheme } from "./test-utils";

const { AccountOverview } = await import("../src/pages/Overview");

const accounts: readonly AccountSummary[] = [
  {
    account_id: "cash",
    currency: "EUR",
    entity_id: "person-a",
    entity_name: "Person A",
    iban_masked: "••••1234",
    kind: "checking",
    reporting_kind: "checking",
    last_updated_at: "2026-04-01T08:30:00Z",
    balance_changed_on: "2026-03-31",
    name: "Cash account",
    provider: "bank",
  },
  {
    account_id: "depot",
    currency: "DKK",
    entity_id: "person-b",
    entity_name: "Person B",
    iban_masked: "",
    kind: "investment",
    reporting_kind: "investment",
    last_updated_at: null,
    balance_changed_on: null,
    name: "Investment depot",
    provider: "broker",
  },
];

function point(accountId: string, asOf: string, balance: string): NetWorthPoint {
  const account = accounts.find((candidate) => candidate.account_id === accountId);
  if (account === undefined) {
    throw new Error(`Missing synthetic account ${accountId}.`);
  }
  return {
    account_currency: account.currency,
    account_id: accountId,
    as_of: asOf,
    balance_acct_ccy: balance,
    balance_dkk: null,
    balance_eur: null,
    entity_id: account.entity_id,
  };
}

const points: readonly NetWorthPoint[] = [
  point("cash", "2026-02-28", "1000"),
  point("cash", "2026-03-31", "1250"),
  point("depot", "2026-03-31", "50000"),
];

describe("AccountOverview", () => {
  it("shows the original source kind on account-specific rows", () => {
    const nordnetSavings: AccountSummary = {
      ...accounts[0]!,
      kind: "opsparingskonto",
      reporting_kind: "savings",
    };
    renderWithTheme(<AccountOverview accounts={[nordnetSavings]} points={[]} />);

    expect(screen.getByText("bank · opsparingskonto · Person A")).toBeInTheDocument();
    expect(screen.queryByText(/savings/)).not.toBeInTheDocument();
  });

  it("renders balances, optional IBANs, and monthly deltas as compact account rows", () => {
    renderWithTheme(<AccountOverview accounts={accounts} points={points} />);

    expect(screen.getByRole("list", { name: "Tracked accounts" })).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("bank · checking · Person A")).toBeInTheDocument();
    expect(screen.getByText("EUR")).toBeInTheDocument();
    expect(document.querySelector('time[datetime="2026-04-01T08:30:00Z"]')).not.toBeNull();
    expect(screen.getByLabelText("Last data import unavailable")).toBeInTheDocument();
    expect(screen.getByText("••••1234")).toBeInTheDocument();
    expect(screen.getByLabelText("IBAN not applicable")).toBeInTheDocument();
    expect(screen.getByLabelText(/Increased by.*250.*since 2026-02-28/)).toBeInTheDocument();
    expect(screen.getByLabelText("Monthly change unavailable")).toBeInTheDocument();
  });

  it("keeps identifiers and freshness behind a collapsed disclosure on each row", async () => {
    const user = userEvent.setup();
    renderWithTheme(<AccountOverview accounts={accounts} points={points} />);

    const rows = screen.getAllByRole("listitem");
    const details = rows.map((row) => row.querySelector("details"));
    expect(details.every((element) => element !== null && !element.open)).toBe(true);

    const summary = rows[0]!.querySelector("summary")!;
    expect(within(summary).getByText("Cash account")).toBeInTheDocument();
    expect(within(summary).getByText(/1.250/)).toBeInTheDocument();
    expect(within(summary).queryByText("••••1234")).not.toBeInTheDocument();

    await user.click(summary);
    expect(details[0]!.open).toBe(true);
    expect(details[1]!.open).toBe(false);

    const metadata = within(details[0]!);
    expect(metadata.getByText("IBAN")).toBeInTheDocument();
    expect(metadata.getByText("••••1234")).toBeInTheDocument();
    expect(metadata.getByText("Last import")).toBeInTheDocument();
    expect(metadata.getByLabelText(/^Last data import /)).toBeInTheDocument();
    expect(metadata.getByText("Balance changed")).toBeInTheDocument();
    expect(metadata.getByLabelText(/^Balance last changed 31 Mar 2026$/)).toBeInTheDocument();
    expect(document.querySelector('time[datetime="2026-03-31"]')).not.toBeNull();
    expect(within(rows[1]!).getByLabelText("Last balance change unavailable")).toBeInTheDocument();
    expect(within(rows[1]!).getByLabelText("IBAN not applicable")).toBeInTheDocument();
    expect(within(rows[1]!).getByText(/50.000/)).toBeInTheDocument();
  });

  it("announces negative and unchanged monthly deltas", () => {
    const changedAccounts: readonly AccountSummary[] = [
      { ...accounts[0]!, account_id: "negative" },
      { ...accounts[1]!, account_id: "flat" },
    ];
    const changedPoints: readonly NetWorthPoint[] = [
      { ...point("cash", "2026-02-28", "1000"), account_id: "negative" },
      { ...point("cash", "2026-03-31", "750"), account_id: "negative" },
      { ...point("depot", "2026-02-28", "50000"), account_id: "flat" },
      { ...point("depot", "2026-03-31", "50000"), account_id: "flat" },
    ];

    renderWithTheme(<AccountOverview accounts={changedAccounts} points={changedPoints} />);

    expect(screen.getByLabelText(/Decreased by.*250.*since 2026-02-28/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Unchanged by.*0.*since 2026-02-28/)).toBeInTheDocument();
  });
});
