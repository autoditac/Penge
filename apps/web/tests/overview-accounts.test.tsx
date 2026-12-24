/** Responsive tracked-account balance presentation.
 * @vitest-environment jsdom
 */
import { alpha } from "@mui/material/styles";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AccountSummary, NetWorthPoint } from "../src/api/schemas";
import { DisplayCurrencyProvider } from "../src/displayCurrency";
import { formatMoney, formatSignedMoney } from "../src/money";
import { overviewKindGroupColor } from "../src/overviewGroups";
import { paletteTokens } from "../src/theme/tokens";
import { accountOverviewSnapshots } from "../src/transforms";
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

function point(
  accountId: string,
  asOf: string,
  balance: string,
  eur: string | null,
): NetWorthPoint {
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
    balance_eur: eur,
    entity_id: account.entity_id,
    estimated: false,
    statement_balance_acct_ccy: balance,
    statement_balance_dkk: null,
    statement_balance_eur: eur,
  };
}

const points: readonly NetWorthPoint[] = [
  point("cash", "2026-02-28", "1000", "1000"),
  point("cash", "2026-03-31", "1250", "1250"),
  point("depot", "2026-03-31", "50000", "6700"),
];

describe("AccountOverview", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("switches both the balance and monthly change and remembers the choice on return", async () => {
    const user = userEvent.setup();
    const history = [point("depot", "2026-02-28", "49000", "6570"), ...points];
    const view = (
      <AccountOverview accounts={accounts} snapshots={accountOverviewSnapshots(history)} />
    );
    const { unmount } = renderWithTheme(view);
    const row = screen.getAllByRole("listitem")[1]!;
    expect(screen.getByRole("button", { name: "EUR", pressed: true })).toBeInTheDocument();
    expect(row.textContent).toContain(formatMoney(6700, "EUR"));
    expect(row.textContent).toContain(formatSignedMoney(130, "EUR"));

    screen.getByRole("button", { name: "Account currency" }).focus();
    await user.keyboard("{Enter}");
    expect(row.textContent).toContain(formatMoney(50000, "DKK"));
    expect(row.textContent).toContain(formatSignedMoney(1000, "DKK"));
    expect(screen.getAllByRole("listitem")[0]?.textContent).toContain(formatMoney(1250, "EUR"));
    unmount();

    renderWithTheme(view);
    expect(
      screen.getByRole("button", { name: "Account currency", pressed: true }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")[1]?.textContent).toContain(formatMoney(50000, "DKK"));
    await user.click(screen.getByRole("button", { name: "EUR" }));
    expect(screen.getAllByRole("listitem")[1]?.textContent).toContain(formatMoney(6700, "EUR"));
  });

  it("still switches in memory when browser storage is blocked", async () => {
    const user = userEvent.setup();
    const blocked = (): never => {
      throw new DOMException("Storage blocked", "SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
    renderWithTheme(
      <AccountOverview accounts={accounts} snapshots={accountOverviewSnapshots(points)} />,
    );
    expect(screen.getByRole("button", { name: "EUR", pressed: true })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Account currency" }));
    expect(screen.getByRole("status")).toHaveTextContent("could not save");
    expect(screen.getAllByRole("listitem")[1]?.textContent).toContain(formatMoney(50000, "DKK"));
  });

  it("shows converted balances and changes in DKK when DKK is the display currency", () => {
    window.localStorage.setItem("penge-webui-display-currency", "DKK");
    const history = [
      { ...point("cash", "2026-02-28", "1000", "1000"), balance_dkk: "7460" },
      { ...point("cash", "2026-03-31", "1250", "1250"), balance_dkk: "9325" },
      point("depot", "2026-03-31", "50000", "6700"),
    ];
    renderWithTheme(
      <DisplayCurrencyProvider>
        <AccountOverview accounts={accounts} snapshots={accountOverviewSnapshots(history)} />
      </DisplayCurrencyProvider>,
    );

    expect(screen.getByRole("button", { name: "DKK", pressed: true })).toBeInTheDocument();
    const [cash, depot] = screen.getAllByRole("listitem");
    expect(cash?.textContent).toContain(formatMoney(9325, "DKK"));
    expect(cash?.textContent).toContain(formatSignedMoney(1865, "DKK"));
    expect(cash?.textContent).not.toContain(formatMoney(1250, "EUR"));
    // No DKK conversion: the native DKK balance is not substituted.
    expect(depot?.textContent).toContain("—");
  });

  it("sorts rows into Overview kind groups washed in their donut colour", () => {
    const grouped: readonly AccountSummary[] = [
      {
        ...accounts[1]!,
        account_id: "livrente",
        name: "Livrente",
        kind: "livrente",
        reporting_kind: "livrente",
      },
      {
        ...accounts[1]!,
        account_id: "house",
        name: "House",
        kind: "real_estate",
        reporting_kind: "real_estate",
      },
      {
        ...accounts[1]!,
        account_id: "ask",
        name: "ASK",
        kind: "aktiesparekonto",
        reporting_kind: "aktiesparekonto",
      },
      {
        ...accounts[0]!,
        account_id: "giro",
        name: "Giro",
        kind: "checking",
        reporting_kind: "checking",
      },
      {
        ...accounts[1]!,
        account_id: "rate",
        name: "Rate",
        kind: "ratepension",
        reporting_kind: "ratepension",
      },
      {
        ...accounts[0]!,
        account_id: "save",
        name: "Save",
        kind: "opsparingskonto",
        reporting_kind: "savings",
      },
    ];
    renderWithTheme(<AccountOverview accounts={grouped} snapshots={[]} />);

    const rows = screen.getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector("summary span span[title]")?.textContent)).toEqual([
      "Giro",
      "Save",
      "ASK",
      "Livrente",
      "Rate",
      "House",
    ]);
    expect(rows.map((row) => row.dataset.kindGroup)).toEqual([
      "cash",
      "cash",
      "investment-funds",
      "private-pension",
      "private-pension",
      "real-estate",
    ]);
    // Each group is its own list, named by its heading, so assistive tech
    // announces the group without a per-row prefix.
    const lists = screen.getAllByRole("list");
    expect(lists.map((list) => list.getAttribute("aria-labelledby")).every(Boolean)).toBe(true);
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Cash",
      "Investment funds",
      "Private pension",
      "Real estate",
    ]);
    const pension = screen.getByRole("list", { name: "Private pension" });
    expect(within(pension).getAllByRole("listitem")).toHaveLength(2);
    const pensionColor = overviewKindGroupColor("private-pension", paletteTokens.dark.chart);
    expect(screen.getAllByTestId("account-group-swatch").map((s) => s.dataset.color)).toEqual(
      (["cash", "investment-funds", "private-pension", "real-estate"] as const).map((group) =>
        overviewKindGroupColor(group, paletteTokens.dark.chart),
      ),
    );
    expect(getComputedStyle(pension).backgroundImage).toContain(alpha(pensionColor, 0.17));
  });

  it("shows the original source kind on account-specific rows", () => {
    const nordnetSavings: AccountSummary = {
      ...accounts[0]!,
      kind: "opsparingskonto",
      reporting_kind: "savings",
    };
    renderWithTheme(<AccountOverview accounts={[nordnetSavings]} snapshots={[]} />);

    expect(screen.getByText("bank · opsparingskonto · Person A")).toBeInTheDocument();
    expect(screen.queryByText(/savings/)).not.toBeInTheDocument();
  });

  it("renders balances, optional IBANs, and monthly deltas as compact account rows", () => {
    renderWithTheme(
      <AccountOverview accounts={accounts} snapshots={accountOverviewSnapshots(points)} />,
    );

    expect(screen.getByRole("list", { name: "Cash" })).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("bank · Checking · Person A")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Cash" })).getByText("EUR")).toBeInTheDocument();
    expect(document.querySelector('time[datetime="2026-04-01T08:30:00Z"]')).not.toBeNull();
    expect(screen.getByLabelText("Last data import unavailable")).toBeInTheDocument();
    expect(screen.getByText("••••1234")).toBeInTheDocument();
    expect(screen.getByLabelText("IBAN not applicable")).toBeInTheDocument();
    expect(screen.getByLabelText(/Increased by.*250.*since 2026-02-28/)).toBeInTheDocument();
    expect(screen.getByLabelText("Change unavailable")).toBeInTheDocument();
  });

  it("totals each group in the display currency, even when rows show account currencies", () => {
    window.localStorage.setItem("penge-webui-overview-account-currency", "account");
    renderWithTheme(
      <AccountOverview accounts={accounts} snapshots={accountOverviewSnapshots(points)} />,
    );

    const totals = screen.getAllByTestId("account-group-total");
    const cash = totals.find((total) => total.closest('[data-kind-group="cash"]') !== null);
    const depot = totals.find((total) => total !== cash);
    expect(cash?.textContent).toContain(formatMoney(1250, "EUR"));
    expect(cash?.textContent).toContain(formatSignedMoney(250, "EUR"));
    // The depot row shows DKK, but its group total stays converted.
    expect(depot?.textContent).toContain(formatMoney(6700, "EUR"));
    expect(depot?.textContent).toMatch(/1-month change: —?unavailable/);
  });

  it("keeps identifiers and freshness behind a collapsed disclosure on each row", async () => {
    const user = userEvent.setup();
    renderWithTheme(
      <AccountOverview accounts={accounts} snapshots={accountOverviewSnapshots(points)} />,
    );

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
    expect(within(rows[1]!).getByText(/6.700/)).toBeInTheDocument();
    expect(within(rows[1]!).getByText("DKK")).toBeInTheDocument();
  });

  it("announces negative and unchanged monthly deltas", () => {
    const changedAccounts: readonly AccountSummary[] = [
      { ...accounts[0]!, account_id: "negative" },
      { ...accounts[1]!, account_id: "flat" },
    ];
    const changedPoints: readonly NetWorthPoint[] = [
      { ...point("cash", "2026-02-28", "1000", "1000"), account_id: "negative" },
      { ...point("cash", "2026-03-31", "750", "750"), account_id: "negative" },
      { ...point("depot", "2026-02-28", "50000", "6700"), account_id: "flat" },
      { ...point("depot", "2026-03-31", "50000", "6700"), account_id: "flat" },
    ];

    renderWithTheme(
      <AccountOverview
        accounts={changedAccounts}
        snapshots={accountOverviewSnapshots(changedPoints)}
      />,
    );

    expect(screen.getByLabelText(/Decreased by.*250.*since 2026-02-28/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Unchanged by.*0.*since 2026-02-28/)).toBeInTheDocument();
  });
});
