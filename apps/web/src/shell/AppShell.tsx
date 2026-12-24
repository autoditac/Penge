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

import { demoMode } from "../api/client";
import { useFreshness } from "../api/queries";
import { LineIcon } from "../components/LineIcon";
import { MetaRefreshButton } from "../components/MetaRefreshButton";
import { useDisplayCurrencySetting } from "../displayCurrency";
import type { Currency } from "../money";
import { useThemeMode } from "../theme";

const primary = [
  { to: "/", label: "Overview", icon: "overview" },
  { to: "/performance", label: "Performance", icon: "performance" },
  { to: "/household", label: "Spending", icon: "spending" },
] as const;

const more = [
  { to: "/planning", label: "Planning" },
  { to: "/ask", label: "Ask Penge" },
] as const;

// Maintenance surfaces live behind the settings menu; their routes are
// unchanged so bookmarks and bank-consent redirects keep working.
const settingsPages = [
  { to: "/imports", label: "Imports" },
  { to: "/connections", label: "Connections" },
] as const;

const displayCurrencies: readonly Currency[] = ["EUR", "DKK"];

const shellBounds = {
  maxWidth: "80rem",
  px: { xs: 1.5, sm: "clamp(1.25rem, 8vw - 2rem, 4rem)" },
};

export function AppShell(): React.JSX.Element {
  const { theme, toggleTheme } = useThemeMode();
  const topNavigation = useMediaQuery("(min-width: 680px)");
  const themeAction = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";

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
            <nav className="topNav" aria-label="Primary">
              {[...primary, ...more].map(({ to, label }) => (
                <NavLink key={to} to={to} end={to === "/"}>
                  {label}
                </NavLink>
              ))}
            </nav>
          ) : null}
          <div className="shellActions">
            <FreshnessBanner compact={!topNavigation} />
            {demoMode ? (
              <span className="demoLabel">{topNavigation ? "Demo data" : "Demo"}</span>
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
  const { pathname } = useLocation();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const current = more.find(({ to }) => matchPath({ path: to, end: false }, pathname));

  return (
    <Box
      component="nav"
      aria-label="Primary (mobile)"
      className="mobileNav"
      sx={{ zIndex: "appBar" }}
    >
      {primary.map(({ to, label, icon }) => (
        <NavLink key={to} to={to} end={to === "/"}>
          <LineIcon name={icon} />
          {label}
        </NavLink>
      ))}
      <button
        type="button"
        aria-label={current ? `More, ${current.label}` : "More"}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-controls={anchor ? "more-pages" : undefined}
        data-active={current !== undefined}
        onClick={(event) => setAnchor(event.currentTarget)}
      >
        <LineIcon name="more" />
        More
      </button>
      <Menu
        anchorEl={anchor}
        anchorOrigin={{ horizontal: "right", vertical: "top" }}
        transformOrigin={{ horizontal: "right", vertical: "bottom" }}
        open={anchor !== null}
        onClose={() => setAnchor(null)}
        slotProps={{ list: { id: "more-pages", "aria-label": "More pages" } }}
      >
        {more.map(({ to, label }) => (
          <MenuItem
            key={to}
            component={NavLink}
            to={to}
            selected={current?.to === to}
            onClick={() => setAnchor(null)}
            sx={{ minHeight: 48, minWidth: 200 }}
          >
            {label}
          </MenuItem>
        ))}
      </Menu>
    </Box>
  );
}

function SettingsMenu(): React.JSX.Element {
  const { pathname } = useLocation();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const { currency, setCurrency, saveFailed } = useDisplayCurrencySetting();
  const current = settingsPages.find(({ to }) => matchPath({ path: to, end: false }, pathname));
  const close = (): void => setAnchor(null);

  return (
    <>
      <Tooltip title="Settings">
        <IconButton
          aria-label={current ? `Settings, ${current.label}` : "Settings"}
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
        slotProps={{ list: { id: "settings-menu", "aria-label": "Settings" } }}
      >
        <ListSubheader role="none" sx={{ lineHeight: 2.5 }}>
          Display currency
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
            This browser could not save your currency preference.
          </ListSubheader>
        ) : null}
        <Divider component="li" role="none" />
        <ListSubheader role="none" sx={{ lineHeight: 2.5 }}>
          Data sources
        </ListSubheader>
        {settingsPages.map(({ to, label }) => (
          <MenuItem
            key={to}
            component={NavLink}
            to={to}
            selected={current?.to === to}
            onClick={close}
            sx={{ minHeight: 48, minWidth: 220 }}
          >
            {label}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

function FreshnessBanner({ compact }: { readonly compact: boolean }): React.JSX.Element {
  const freshness = useFreshness();
  if (freshness.isPending) {
    return <span>{compact ? "Checking…" : "Checking data…"}</span>;
  }
  if (freshness.isError) {
    return (
      <Box component="span" color="warning.main">
        Read API unreachable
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
        Marts are empty
      </Box>
    );
  }
  return (
    <time dateTime={latest} aria-label={`Data as of ${latest}`}>
      {compact ? latest : `Data as of ${latest}`}
    </time>
  );
}
