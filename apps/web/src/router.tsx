/** Route table for the reporting and evidence-first application surfaces. */

import { createBrowserRouter, Navigate } from "react-router";

import { ConnectionsPage } from "./pages/Connections";
import { ImportsPage } from "./pages/Imports";
import { OverviewPage } from "./pages/Overview";
import { PerformancePage } from "./pages/Performance";
import { HouseholdPage } from "./pages/Household";
import { AppShell } from "./shell/AppShell";

export const router = createBrowserRouter([
  {
    path: "/",
    Component: AppShell,
    children: [
      { index: true, Component: OverviewPage },
      { path: "performance", Component: PerformancePage },
      { path: "imports", Component: ImportsPage },
      { path: "connections", Component: ConnectionsPage },
      { path: "planning", element: <Navigate to="/ask" replace /> },
      {
        path: "wrapped",
        lazy: async () => ({
          Component: (await import("./pages/Wrapped")).WrappedPage,
        }),
      },
      {
        path: "ask",
        // Loaded on demand so the Markdown renderer stays out of the main bundle.
        lazy: async () => ({
          Component: (await import("./ask-penge/AskPengeLivePage")).AskPengeLivePage,
        }),
      },
      {
        path: "ask/e2e",
        lazy: async () => ({
          Component: (await import("./ask-penge/AskPengeE2EEntry")).AskPengeE2EEntry,
        }),
      },
      { path: "household/*", Component: HouseholdPage },
    ],
  },
]);
