import "./i18n";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "react-router";
import CssBaseline from "@mui/material/CssBaseline";
import { ThemeProvider } from "@mui/material/styles";
import { useTranslation } from "react-i18next";

import { AskSignOutGuardProvider } from "./ask-penge/signOutGuard";
import { NotificationsProvider } from "./components/Notifications";
import { DisplayCurrencyProvider } from "./displayCurrency";
import { LanguageSettingProvider } from "./i18n/languageSetting";
import { registerServiceWorker } from "./pwa";
import { router } from "./router";
import { ThemeModeContext, useTheme } from "./theme";
import "./styles.css";

const root = document.getElementById("root");

if (root === null) {
  throw new Error("Penge WebUI root element was not found.");
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function App(): React.JSX.Element {
  const { theme, toggleTheme, muiTheme } = useTheme();
  const { i18n } = useTranslation();

  return (
    <ThemeModeContext.Provider value={{ theme, toggleTheme }}>
      <ThemeProvider theme={muiTheme}>
        <CssBaseline />
        <NotificationsProvider>
          <LanguageSettingProvider>
            <DisplayCurrencyProvider>
              <AskSignOutGuardProvider>
                {/* Remount on a language switch so every label, number and date
                    format is rebuilt for the new locale. State that must survive
                    the switch lives in the providers above. */}
                <RouterProvider key={i18n.resolvedLanguage} router={router} />
              </AskSignOutGuardProvider>
            </DisplayCurrencyProvider>
          </LanguageSettingProvider>
        </NotificationsProvider>
      </ThemeProvider>
    </ThemeModeContext.Provider>
  );
}

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);

registerServiceWorker();
