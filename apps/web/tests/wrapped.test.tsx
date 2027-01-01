/** Component & schema tests for Penge Wrapped (ADR-0080).
 * @vitest-environment jsdom
 */
import { ThemeProvider } from "@mui/material/styles";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { wrappedAnnualResponseSchema } from "../src/api/wrappedSchemas";
import { demoWrappedAnnual } from "../src/demo/wrappedFixture";
import { DisplayCurrencyProvider } from "../src/displayCurrency";
import { i18n } from "../src/i18n";
import { LanguageSettingProvider } from "../src/i18n/languageSetting";
import { buildMuiTheme } from "../src/theme/muiTheme";

const useWrappedAnnualMock = vi.fn();

vi.mock("../src/api/wrappedQueries", () => ({
  useWrappedAnnual: (year?: number) => useWrappedAnnualMock(year),
}));

const { WrappedPage } = await import("../src/pages/Wrapped");

function renderWrapped(): ReturnType<typeof render> {
  return render(
    <ThemeProvider theme={buildMuiTheme("dark")}>
      <LanguageSettingProvider>
        <DisplayCurrencyProvider>
          <MemoryRouter initialEntries={["/wrapped"]}>
            <WrappedPage />
          </MemoryRouter>
        </DisplayCurrencyProvider>
      </LanguageSettingProvider>
    </ThemeProvider>,
  );
}

describe("WrappedPage", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    useWrappedAnnualMock.mockReturnValue({
      isPending: false,
      isError: false,
      data: demoWrappedAnnual(2026),
      refetch: vi.fn(),
    });
  });

  afterEach(() => {
    window.localStorage.clear();
    useWrappedAnnualMock.mockReset();
  });

  it("validates the synthetic demo fixture against the strict Zod schema", () => {
    const parsed = wrappedAnnualResponseSchema.parse(demoWrappedAnnual(2026));
    expect(parsed.year).toBe(2026);
    expect(parsed.dk_benchmarks.length).toBe(6);
    expect(parsed.achievements.length).toBeGreaterThan(0);
    expect(parsed.watchouts.length).toBeGreaterThan(0);
  });

  it("steps through all 8 story slides including DK benchmarks and watchouts", async () => {
    const user = userEvent.setup();
    renderWrapped();

    // Slide 1: Hero
    expect(screen.getByText(/You finished 2026 at/i)).toBeInTheDocument();
    expect(screen.getByText("1 / 8")).toBeInTheDocument();

    // Advance via Next button to Slide 2 (Wealth Engine)
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText(/How your net worth grew/i)).toBeInTheDocument();
    expect(screen.getByText(/Investments & pension TWR/i)).toBeInTheDocument();
    expect(screen.getByText(/Total net-worth TWR/i)).toBeInTheDocument();
    expect(screen.getByText("Global Index Depot")).toBeInTheDocument();

    // Advance via ArrowRight keyboard key to Slide 3 (Cashflow)
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText(/of your income/i)).toBeInTheDocument();

    // Jump directly to Slide 6 (DK benchmarks) via progress tab
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(8);
    await user.click(tabs[5]!);
    expect(screen.getByText(/How you compare to Danish households/i)).toBeInTheDocument();
    const formueButtons = screen.getAllByRole("button", {
      name: /Danmarks Statistik FORMUE11/i,
    });
    expect(formueButtons.length).toBeGreaterThanOrEqual(2);
    await user.hover(formueButtons[0]!);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/Danmarks Statistik FORMUE11/i);

    // Slide 7 (Watchouts)
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText(/Where money leaked or sat idle/i)).toBeInTheDocument();
    expect(screen.getByText(/Idle Cash Drag/i)).toBeInTheDocument();

    // Slide 8 (Finale)
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText(/Your 2026 Financial Snapshot/i)).toBeInTheDocument();
    expect(screen.getByText(/Investments TWR/i)).toBeInTheDocument();
    expect(screen.getByText(/Total net worth: \+12\.8\s*%/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Replay" })).toBeInTheDocument();
  });

  it("switches to All cards summary view showing every section at once", async () => {
    const user = userEvent.setup();
    renderWrapped();

    await user.click(screen.getByRole("button", { name: "All cards" }));
    expect(screen.getByText(/You finished 2026 at/i)).toBeInTheDocument();
    expect(screen.getByText(/What you crushed in 2026/i)).toBeInTheDocument();
    expect(screen.getByText(/How you compare to Danish households/i)).toBeInTheDocument();
    expect(screen.getByText(/Where money leaked or sat idle/i)).toBeInTheDocument();
    expect(screen.getByText(/Your 2026 Financial Snapshot/i)).toBeInTheDocument();
  });

  it("renders cleanly in German locale", async () => {
    await i18n.changeLanguage("de");
    renderWrapped();

    expect(screen.getByText(/Ende 2026 lag euer Nettovermögen bei/i)).toBeInTheDocument();
  });
});
