/** Shared Penge controls and typography (ADR-0045). */

import { deDE } from "@mui/material/locale";
import { createTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";

import { alertIcons } from "../components/LineIcon";
import { currentLanguage } from "../i18n";
import type { Language } from "../i18n";
import type { ThemeMode } from "./tokens";
import { paletteTokens } from "./tokens";

export const uiFont = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

/** Editorial serif for the wordmark, headings and headline figures. Installed
 * system faces only, so no font download: Iowan/Charter on Apple, Bitstream
 * Charter on Linux, Sitka/Cambria on Windows, then Georgia or any serif. */
export const displayFont =
  '"Iowan Old Style", Charter, "Bitstream Charter", "Sitka Text", Cambria, Georgia, serif';

const prefersReducedMotion =
  typeof window !== "undefined" && "matchMedia" in window
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;

/** MUI's own control texts ("Open", "Clear", "Rows per page" …) in the UI language. */
const muiLocales: Readonly<Record<Language, Parameters<typeof createTheme>[1] | undefined>> = {
  en: undefined,
  de: deDE,
};

export function buildMuiTheme(mode: ThemeMode, language: Language = currentLanguage()): Theme {
  const tokens = paletteTokens[mode];
  const options: Parameters<typeof createTheme>[0] = {
    palette: {
      mode,
      background: {
        default: tokens.background,
        paper: tokens.backgroundRaised,
      },
      text: {
        primary: tokens.text,
        secondary: tokens.textMuted,
      },
      divider: tokens.border,
      primary: {
        main: tokens.accent,
        contrastText: tokens.accentContrast,
      },
      secondary: { main: tokens.textMuted },
      success: { main: tokens.good },
      warning: { main: tokens.watch },
      error: { main: tokens.critical },
      info: { main: tokens.accent },
    },
    // Keep numeric sx radii compact; controls set their own 4px radius below.
    shape: { borderRadius: 1 },
    typography: {
      fontFamily: uiFont,
      body1: { fontSize: "0.9375rem", lineHeight: 1.5 },
      body2: { fontSize: "0.875rem", lineHeight: 1.45 },
      h4: {
        fontFamily: displayFont,
        fontSize: "2.25rem",
        fontWeight: 400,
        lineHeight: 1.15,
        letterSpacing: "-0.01em",
      },
      h6: {
        fontFamily: displayFont,
        fontSize: "1.375rem",
        fontWeight: 400,
        lineHeight: 1.25,
        letterSpacing: "-0.005em",
      },
      button: { textTransform: "none", fontWeight: 550, letterSpacing: "normal" },
    },
    transitions: prefersReducedMotion
      ? {
          create: () => "none",
        }
      : undefined,
    components: {
      MuiPaper: {
        styleOverrides: {
          root: { backgroundImage: "none" },
        },
        defaultProps: { elevation: 0 },
      },
      MuiAppBar: {
        styleOverrides: {
          root: {
            backgroundImage: "none",
            backgroundColor: mode === "dark" ? tokens.backgroundInset : tokens.backgroundRaised,
            color: tokens.text,
            borderBottom: `1px solid ${tokens.border}`,
          },
        },
        defaultProps: { elevation: 0 },
      },
      MuiAlert: {
        defaultProps: { iconMapping: alertIcons },
        styleOverrides: { root: { borderRadius: 6, fontSize: "0.875rem" } },
      },
      MuiButtonBase: {
        defaultProps: { disableRipple: true },
        styleOverrides: {
          root: {
            "&.Mui-focusVisible": { outline: `2px solid ${tokens.text}`, outlineOffset: 2 },
          },
        },
      },
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: { root: { borderRadius: 4 } },
      },
      MuiIconButton: {
        styleOverrides: { root: { borderRadius: 4 } },
      },
      MuiOutlinedInput: {
        styleOverrides: { root: { borderRadius: 4 } },
      },
      MuiTab: {
        styleOverrides: { root: { minWidth: 0, paddingInline: 14 } },
      },
      MuiChip: {
        styleOverrides: {
          root: { borderRadius: 4, fontSize: "0.8125rem", fontWeight: 500, maxWidth: "100%" },
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: { borderColor: tokens.border, fontVariantNumeric: "tabular-nums" },
          head: { color: tokens.textMuted, fontSize: "0.8125rem", fontWeight: 500 },
        },
      },
    },
  };
  const locale = muiLocales[language];
  return locale === undefined ? createTheme(options) : createTheme(options, locale);
}
