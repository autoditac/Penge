/** Responsive navigation and reporting status, shared across all routes. */

import { useState } from "react";
import { Link, matchPath, NavLink, Outlet, useLocation } from "react-router";
import AppBar from "@mui/material/AppBar";
import Box from "@mui/material/Box";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import ListSubheader from "@mui/material/ListSubheader";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Tooltip from "@mui/material/Tooltip";
import useMediaQuery from "@mui/material/useMediaQuery";
import { useTranslation } from "react-i18next";

import { demoMode } from "../api/client";
import { useFreshness } from "../api/queries";
import { LineIcon } from "../components/LineIcon";
import { MetaRefreshButton } from "../components/MetaRefreshButton";
import { useDisplayCurrencySetting } from "../displayCurrency";
import { displayIsoDate } from "../i18n/format";
import { useLanguageSetting } from "../i18n/languageSetting";
import type { LanguageChoice } from "../i18n/languageSetting";
import type { Currency } from "../money";
import { useThemeMode } from "../theme";

const primary = [
  { to: "/", page: "overview", icon: "overview" },
  { to: "/performance", page: "performance", icon: "performance" },
  { to: "/household", page: "spending", icon: "spending" },
] as const;

const more = [
  { to: "/planning", page: "planning" },
  { to: "/ask", page: "ask" },
] as const;

// Maintenance surfaces live behind the settings menu; their routes are
// unchanged so bookmarks and bank-consent redirects keep working.
const settingsPages = [
  { to: "/imports", page: "imports" },
  { to: "/connections", page: "connections" },
] as const;

const displayCurrencies: readonly Currency[] = ["EUR", "DKK"];

const languageChoices: readonly LanguageChoice[] = ["auto", "de", "en"];

const shellBounds = {
  maxWidth: "80rem",
  px: { xs: 1.5, sm: "clamp(1.25rem, 8vw - 2rem, 4rem)" },
};

export function AppShell(): React.JSX.Element {
  const { t } = useTranslation("shell");
  const { theme, toggleTheme } = useThemeMode();
  const topNavigation = useMediaQuery("(min-width: 680px)");
  const themeAction = theme === "dark" ? t("theme.toLight") : t("theme.toDark");

  return (
    <>
      <AppBar
        position={topNavigation ? "static" : "sticky"}
        sx={{ bgcolor: "background.paper", color: "text.primary" }}
      >
        <Box className="shellBar" sx={shellBounds}>
          <Link to="/" className="wordmark">
            The Penge
          </Link>
          {topNavigation ? (
            <nav className="topNav" aria-label={t("nav.primary")}>
              {[...primary, ...more].map(({ to, page }) => (
                <NavLink key={to} to={to} end={to === "/"}>
                  {t(`nav.${page}`)}
                </NavLink>
              ))}
            </nav>
          ) : null}
          <div className="shellActions">
            <FreshnessBanner compact={!topNavigation} />
            {demoMode ? (
              <span className="demoLabel">{topNavigation ? t("demo.long") : t("demo.short")}</span>
            ) : null}
            <MetaRefreshButton compact />
            <Tooltip title={themeAction}>
              <IconButton onClick={toggleTheme} aria-label={themeAction} color="inherit">
                <LineIcon name={theme === "dark" ? "sun" : "moon"} />
              </IconButton>
            </Tooltip>
            <SettingsMenu />
          </div>
        </Box>
      </AppBar>
      <Box
        component="main"
        sx={{
          ...shellBounds,
          display: "flex",
          flexDirection: "column",
          gap: { xs: 4, md: 5 },
          width: "100%",
          mx: "auto",
          pt: { xs: 2.5, md: 4 },
          pb: topNavigation ? 6 : "calc(5rem + env(safe-area-inset-bottom))",
        }}
      >
        <Outlet />
      </Box>
      {topNavigation ? null : <MobileNav />}
    </>
  );
}

function MobileNav(): React.JSX.Element {
  const { t } = useTranslation("shell");
  const { pathname } = useLocation();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const current = more.find(({ to }) => matchPath({ path: to, end: false }, pathname));

  return (
    <Box
      component="nav"
      aria-label={t("nav.primaryMobile")}
      className="mobileNav"
      sx={{ zIndex: "appBar" }}
    >
      {primary.map(({ to, page, icon }) => (
        <NavLink key={to} to={to} end={to === "/"}>
          <LineIcon name={icon} />
          {t(`nav.${page}`)}
        </NavLink>
      ))}
      <button
        type="button"
        aria-label={
          current ? t("nav.moreCurrent", { page: t(`nav.${current.page}`) }) : t("nav.more")
        }
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-controls={anchor ? "more-pages" : undefined}
        data-active={current !== undefined}
        onClick={(event) => setAnchor(event.currentTarget)}
      >
        <LineIcon name="more" />
        {t("nav.more")}
      </button>
      <Menu
        anchorEl={anchor}
        anchorOrigin={{ horizontal: "right", vertical: "top" }}
        transformOrigin={{ horizontal: "right", vertical: "bottom" }}
        open={anchor !== null}
        onClose={() => setAnchor(null)}
        slotProps={{ list: { id: "more-pages", "aria-label": t("nav.morePages") } }}
      >
        {more.map(({ to, page }) => (
          <MenuItem
            key={to}
            component={NavLink}
            to={to}
            selected={current?.to === to}
            onClick={() => setAnchor(null)}
            sx={{ minHeight: 48, minWidth: 200 }}
          >
            {t(`nav.${page}`)}
          </MenuItem>
        ))}
      </Menu>
    </Box>
  );
}

function SettingsMenu(): React.JSX.Element {
  const { t } = useTranslation("shell");
  const { pathname } = useLocation();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const { currency, setCurrency, saveFailed } = useDisplayCurrencySetting();
  const language = useLanguageSetting();
  const current = settingsPages.find(({ to }) => matchPath({ path: to, end: false }, pathname));
  const close = (): void => setAnchor(null);

  return (
    <>
      <Tooltip title={t("settings.label")}>
        <IconButton
          aria-label={
            current
              ? t("settings.current", { page: t(`nav.${current.page}`) })
              : t("settings.label")
          }
          aria-haspopup="menu"
          aria-expanded={anchor !== null}
          aria-controls={anchor ? "settings-menu" : undefined}
          data-active={current !== undefined}
          color="inherit"
          onClick={(event) => setAnchor(event.currentTarget)}
        >
          <LineIcon name="settings" />
        </IconButton>
      </Tooltip>
      <Menu
        anchorEl={anchor}
        anchorOrigin={{ horizontal: "right", vertical: "bottom" }}
        transformOrigin={{ horizontal: "right", vertical: "top" }}
        open={anchor !== null}
        onClose={close}
        slotProps={{ list: { id: "settings-menu", "aria-label": t("settings.label") } }}
      >
        <ListSubheader role="none" sx={{ lineHeight: 2.5 }}>
          {t("settings.displayCurrency")}
        </ListSubheader>
        {displayCurrencies.map((option) => (
          <MenuItem
            key={option}
            role="menuitemradio"
            aria-checked={currency === option}
            selected={currency === option}
            onClick={() => {
              setCurrency(option);
              close();
            }}
            sx={{ minHeight: 48, minWidth: 220 }}
          >
            {option}
          </MenuItem>
        ))}
        {saveFailed ? (
          <ListSubheader
            role="none"
            sx={{ lineHeight: 1.4, py: 0.5, fontWeight: 400, maxWidth: 220 }}
          >
            {t("settings.currencySaveFailed")}
          </ListSubheader>
        ) : null}
        <Divider component="li" role="none" />
        <ListSubheader role="none" sx={{ lineHeight: 2.5 }}>
          {t("settings.language")}
        </ListSubheader>
        {languageChoices.map((option) => (
          <MenuItem
            key={option}
            role="menuitemradio"
            aria-checked={language.choice === option}
            selected={language.choice === option}
            onClick={() => {
              close();
              language.setChoice(option);
            }}
            sx={{ minHeight: 48, minWidth: 220 }}
          >
            {option === "auto"
              ? t("settings.languageAuto", {
                  language: t(`languages.${language.browserLanguage}`),
                })
              : t(`languages.${option}`)}
          </MenuItem>
        ))}
        {language.saveFailed ? (
          <ListSubheader
            role="none"
            sx={{ lineHeight: 1.4, py: 0.5, fontWeight: 400, maxWidth: 220 }}
          >
            {t("settings.languageSaveFailed")}
          </ListSubheader>
        ) : null}
        <Divider component="li" role="none" />
        <ListSubheader role="none" sx={{ lineHeight: 2.5 }}>
          {t("settings.dataSources")}
        </ListSubheader>
        {settingsPages.map(({ to, page }) => (
          <MenuItem
            key={to}
            component={NavLink}
            to={to}
            selected={current?.to === to}
            onClick={close}
            sx={{ minHeight: 48, minWidth: 220 }}
          >
            {t(`nav.${page}`)}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

function FreshnessBanner({ compact }: { readonly compact: boolean }): React.JSX.Element {
  const { t } = useTranslation("shell");
  const freshness = useFreshness();
  if (freshness.isPending) {
    return <span>{compact ? t("freshness.checkingShort") : t("freshness.checking")}</span>;
  }
  if (freshness.isError) {
    return (
      <Box component="span" color="warning.main">
        {t("freshness.unreachable")}
      </Box>
    );
  }

  const latest = freshness.data.marts
    .map((mart) => mart.latest_as_of)
    .filter((value): value is string => value !== null)
    .sort()
    .at(-1);

  if (latest === undefined) {
    return (
      <Box component="span" color="warning.main">
        {t("freshness.empty")}
      </Box>
    );
  }
  const date = displayIsoDate(latest);
  const asOf = t("freshness.asOf", { date });
  return (
    <time dateTime={latest} aria-label={asOf}>
      {compact ? date : asOf}
    </time>
  );
}
