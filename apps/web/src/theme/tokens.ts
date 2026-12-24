/** Penge design tokens — the single source of truth for color.
 *
 * These values back both the CSS custom properties (consumed by legacy
 * className-based styles), the ECharts palette and the MUI theme
 * palette, so every surface — MUI components and plain CSS alike — draws
 * from the same numbers. Do not hardcode hex values elsewhere; extend this
 * file instead.
 */

export type ThemeMode = "dark" | "light";

export type ColorTokens = {
  readonly background: string;
  readonly backgroundRaised: string;
  readonly backgroundInset: string;
  readonly border: string;
  readonly text: string;
  readonly textMuted: string;
  readonly accent: string;
  readonly accentContrast: string;
  readonly good: string;
  readonly watch: string;
  readonly critical: string;
  /** Eight distinct categorical hues; the last one is a neutral slate that
   * doubles as the "Other" bucket colour for grouped chart tails. */
  readonly chart: readonly [string, string, string, string, string, string, string, string];
};

// Neutral controls leave colour to the data, changes and alerts.
const dark: ColorTokens = {
  background: "#111111",
  backgroundRaised: "#1c1c1c",
  backgroundInset: "#090909",
  border: "rgba(255, 255, 255, 0.10)",
  text: "#f5f5f4",
  textMuted: "#adadad",
  accent: "#f2f2f0",
  accentContrast: "#151515",
  good: "#62dbb0",
  watch: "#f2bc70",
  critical: "#ff7589",
  chart: ["#50dbc7", "#a7b5eb", "#e6ba81", "#c5a2d6", "#e8969b", "#aace96", "#91c7dc", "#a3a3a3"],
};

const light: ColorTokens = {
  background: "#fafaf8",
  backgroundRaised: "#ffffff",
  backgroundInset: "#f1f1ee",
  border: "rgba(0, 0, 0, 0.12)",
  text: "#191919",
  textMuted: "#5c5c5a",
  accent: "#20201f",
  accentContrast: "#ffffff",
  good: "#006944",
  watch: "#854b08",
  critical: "#ac2440",
  chart: ["#007568", "#5062a4", "#a66a21", "#87539b", "#b34758", "#567935", "#2c7594", "#747472"],
};

export const paletteTokens: Record<ThemeMode, ColorTokens> = { dark, light };

const cssVarNames = {
  background: "--bg",
  backgroundRaised: "--bg-raised",
  backgroundInset: "--bg-inset",
  border: "--border",
  text: "--text",
  textMuted: "--text-muted",
  accent: "--accent",
  accentContrast: "--accent-contrast",
  good: "--good",
  watch: "--watch",
  critical: "--critical",
} as const satisfies Record<keyof Omit<ColorTokens, "chart">, string>;

/** Applies a mode's tokens as CSS custom properties on the document root. */
export function applyThemeTokens(mode: ThemeMode): void {
  const tokens = paletteTokens[mode];
  const root = document.documentElement.style;
  for (const [key, cssVar] of Object.entries(cssVarNames)) {
    root.setProperty(cssVar, tokens[key as keyof typeof cssVarNames]);
  }
  tokens.chart.forEach((color, index) => {
    root.setProperty(`--chart-${index + 1}`, color);
  });
}
