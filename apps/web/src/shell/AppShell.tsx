/** Responsive navigation and reporting status, shared across all routes. */

import { useState } from "react";
import { Link, matchPath, NavLink, Outlet, useLocation } from "react-router";
import AppBar from "@mui/material/AppBar";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Tooltip from "@mui/material/Tooltip";
import useMediaQuery from "@mui/material/useMediaQuery";

import { demoMode } from "../api/client";
import { useFreshness } from "../api/queries";
import { LineIcon } from "../components/LineIcon";
import { MetaRefreshButton } from "../components/MetaRefreshButton";
import { useThemeMode } from "../theme";

const primary = [
  { to: "/", label: "Overview", icon: "overview" },
  { to: "/performance", label: "Performance", icon: "performance" },
  { to: "/household", label: "Spending", icon: "spending" },
] as const;

const more = [
  { to: "/planning", label: "Planning" },
  { to: "/imports", label: "Imports" },
  { to: "/connections", label: "Connections" },
  { to: "/ask", label: "Ask Penge" },
] as const;

const gutter = { xs: 1.5, sm: 2.5, lg: 4 };
const overviewWidth = "1728px";

export function AppShell(): React.JSX.Element {
  const { theme, toggleTheme } = useThemeMode();
  const { pathname } = useLocation();
  const topNavigation = useMediaQuery("(min-width: 680px)");
  const themeAction = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";

  return (
    <>
      <AppBar
        position={topNavigation ? "static" : "sticky"}
        sx={{ bgcolor: "background.paper", color: "text.primary" }}
      >
        <Box className="shellBar" sx={{ maxWidth: overviewWidth, px: gutter }}>
          <Link to="/" className="wordmark">
            Penge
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
          </div>
        </Box>
      </AppBar>
      <Box
        component="main"
        sx={{
          display: "flex",
          flexDirection: "column",
          gap: 2,
          width: "100%",
          maxWidth: pathname === "/" ? overviewWidth : "1480px",
          mx: "auto",
          px: gutter,
          pt: { xs: 2, md: 3 },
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
