/** Component tests for the responsive AppShell navigation (issue #271).
 * @vitest-environment jsdom
 */
import { ThemeProvider } from "@mui/material/styles";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

function renderShell(initialEntry = "/"): ReturnType<typeof render> {
  const router = createMemoryRouter(
    [
      {
        path: "/",
        Component: AppShell,
        children: [
          { index: true, element: <p>page body</p> },
          { path: "performance", element: <p>performance body</p> },
        ],
      },
    ],
    { initialEntries: [initialEntry] },
  );
  return render(
    <ThemeModeContext.Provider value={{ theme: "dark", toggleTheme: vi.fn() }}>
      <ThemeProvider theme={buildMuiTheme("dark")}>
        <RouterProvider router={router} />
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
    expect(screen.getByText("page body")).toBeInTheDocument();
  });

  it("renders compact mobile navigation and opens the More menu", async () => {
    useMediaQueryMock.mockReturnValue(false);
    const user = userEvent.setup();
    renderShell();
    expect(screen.queryByRole("navigation", { name: "Primary" })).not.toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Primary (mobile)" });
    expect(nav).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Overview/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Performance/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Spending/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("menu", { name: "More pages" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Planning" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Imports" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Connections" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Ask Penge" })).toBeInTheDocument();
    expect(screen.getByText("page body")).toBeInTheDocument();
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
