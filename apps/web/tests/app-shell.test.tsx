/** Component tests for the responsive AppShell navigation (issue #271).
 * @vitest-environment jsdom
 */
import { ThemeProvider } from "@mui/material/styles";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DisplayCurrencyProvider, useDisplayCurrency } from "../src/displayCurrency";
import { LanguageSettingProvider } from "../src/i18n/languageSetting";
import { ThemeModeContext } from "../src/theme";
import { buildMuiTheme } from "../src/theme/muiTheme";

const useFreshnessMock = vi.fn();
const useTriggerMetaRefreshMock = vi.fn();
const notifyMock = vi.fn();

vi.mock("../src/api/queries", () => ({
  useFreshness: () => useFreshnessMock(),
  useTriggerMetaRefresh: () => useTriggerMetaRefreshMock(),
}));

vi.mock("../src/components/Notifications", () => ({
  useNotify: () => notifyMock,
}));

const useMediaQueryMock = vi.fn();

vi.mock("@mui/material/useMediaQuery", () => ({
  default: () => useMediaQueryMock(),
}));

// Imported after the mocks above so AppShell picks up the mocked modules.
const { AppShell } = await import("../src/shell/AppShell");

function CurrencyProbe(): React.JSX.Element {
  return <p>amounts in {useDisplayCurrency()}</p>;
}

function renderShell(initialEntry = "/"): ReturnType<typeof render> {
  const router = createMemoryRouter(
    [
      {
        path: "/",
        Component: AppShell,
        children: [
          {
            index: true,
            element: (
              <>
                <p>page body</p>
                <CurrencyProbe />
              </>
            ),
          },
          { path: "performance", element: <p>performance body</p> },
          {
            path: "imports",
            element: (
              <>
                <p>imports body</p>
                <CurrencyProbe />
              </>
            ),
          },
        ],
      },
    ],
    { initialEntries: [initialEntry] },
  );
  return render(
    <ThemeModeContext.Provider value={{ theme: "dark", toggleTheme: vi.fn() }}>
      <ThemeProvider theme={buildMuiTheme("dark")}>
        <LanguageSettingProvider>
          <DisplayCurrencyProvider>
            <RouterProvider router={router} />
          </DisplayCurrencyProvider>
        </LanguageSettingProvider>
      </ThemeProvider>
    </ThemeModeContext.Provider>,
  );
}

describe("AppShell", () => {
  beforeEach(() => {
    useFreshnessMock.mockReturnValue({
      isPending: false,
      isError: false,
      data: { marts: [{ latest_as_of: "2024-01-01" }] },
    });
    useTriggerMetaRefreshMock.mockReturnValue({
      isPending: false,
      isSuccess: false,
      isError: false,
      mutate: vi.fn(),
    });
  });

  afterEach(() => {
    window.localStorage.clear();
    useFreshnessMock.mockReset();
    useTriggerMetaRefreshMock.mockReset();
    notifyMock.mockReset();
    useMediaQueryMock.mockReset();
  });

  it("renders a permanent primary navigation drawer on desktop", () => {
    useMediaQueryMock.mockReturnValue(true);
    renderShell();
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(nav).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Overview/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Performance/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Spending/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Wrapped/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Ask Penge/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Planning/ })).not.toBeInTheDocument();
    expect(screen.getByText("page body")).toBeInTheDocument();
  });

  it("renders compact mobile navigation with four primary tabs and no Planning tab", () => {
    useMediaQueryMock.mockReturnValue(false);
    renderShell();
    expect(screen.queryByRole("navigation", { name: "Primary" })).not.toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Primary (mobile)" });
    expect(nav).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: /Overview/ })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: /Performance/ })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: /Spending/ })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: /Ask Penge/ })).toBeInTheDocument();
    expect(within(nav).queryByRole("link", { name: /Planning/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "More" })).not.toBeInTheDocument();
    expect(screen.getByText("page body")).toBeInTheDocument();
  });

  it("keeps Imports and Connections out of the primary navigation", () => {
    useMediaQueryMock.mockReturnValue(true);
    renderShell();
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(within(nav).queryByRole("link", { name: "Imports" })).not.toBeInTheDocument();
    expect(within(nav).queryByRole("link", { name: "Connections" })).not.toBeInTheDocument();
  });

  it.each([true, false])(
    "switches the display currency from the settings menu (desktop: %s)",
    async (desktop) => {
      useMediaQueryMock.mockReturnValue(desktop);
      const user = userEvent.setup();
      renderShell();
      expect(screen.getByText("amounts in EUR")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Settings" }));
      const menu = screen.getByRole("menu", { name: "Settings" });
      expect(within(menu).getByRole("menuitemradio", { name: "EUR" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      expect(within(menu).getByRole("menuitem", { name: "Imports" })).toHaveAttribute(
        "href",
        "/imports",
      );
      expect(within(menu).getByRole("menuitem", { name: "Connections" })).toHaveAttribute(
        "href",
        "/connections",
      );

      await user.click(within(menu).getByRole("menuitemradio", { name: "DKK" }));
      expect(screen.getByText("amounts in DKK")).toBeInTheDocument();
      expect(window.localStorage.getItem("penge-webui-display-currency")).toBe("DKK");
    },
  );

  it("switches to German from the settings menu, remembers it, and can return to automatic", async () => {
    useMediaQueryMock.mockReturnValue(true);
    const user = userEvent.setup();
    renderShell();

    await user.click(screen.getByRole("button", { name: "Settings" }));
    const menu = screen.getByRole("menu", { name: "Settings" });
    expect(
      within(menu).getByRole("menuitemradio", { name: "Automatic (English)" }),
    ).toHaveAttribute("aria-checked", "true");
    await user.click(within(menu).getByRole("menuitemradio", { name: "Deutsch" }));

    const nav = await screen.findByRole("navigation", { name: "Hauptnavigation" });
    expect(within(nav).getByRole("link", { name: "Übersicht" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Ausgaben" })).toBeInTheDocument();
    expect(screen.getByLabelText("Daten vom 01.01.2024")).toBeInTheDocument();
    expect(window.localStorage.getItem("penge-webui-language")).toBe("de");
    expect(document.documentElement.lang).toBe("de");

    await user.click(screen.getByRole("button", { name: "Einstellungen" }));
    const germanMenu = screen.getByRole("menu", { name: "Einstellungen" });
    expect(within(germanMenu).getByRole("menuitemradio", { name: "Deutsch" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.click(
      within(germanMenu).getByRole("menuitemradio", { name: "Automatisch (English)" }),
    );
    expect(await screen.findByRole("navigation", { name: "Primary" })).toBeInTheDocument();
    expect(window.localStorage.getItem("penge-webui-language")).toBeNull();
  });

  it("restores the saved display currency and marks settings pages", () => {
    useMediaQueryMock.mockReturnValue(true);
    window.localStorage.setItem("penge-webui-display-currency", "DKK");
    renderShell("/imports");
    expect(screen.getByText("imports body")).toBeInTheDocument();
    expect(screen.getByText("amounts in DKK")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Settings, Imports" })).toHaveAttribute(
      "data-active",
      "true",
    );
  });

  it("marks the active route link for accessibility and styling", () => {
    useMediaQueryMock.mockReturnValue(true);
    renderShell();
    const overviewLink = screen.getByRole("link", { name: /Overview/ });
    expect(overviewLink).toHaveAttribute("aria-current", "page");
  });

  it("keeps the same content width when navigating away from Overview", async () => {
    useMediaQueryMock.mockReturnValue(true);
    renderShell("/");
    const overviewWidth = getComputedStyle(screen.getByRole("main")).maxWidth;

    await userEvent.click(screen.getByRole("link", { name: "Performance" }));
    expect(await screen.findByText("performance body")).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveStyle({ maxWidth: overviewWidth });
  });
});
