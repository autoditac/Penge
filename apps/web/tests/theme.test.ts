import { describe, expect, it } from "vitest";

import { buildMuiTheme } from "../src/theme/muiTheme";

describe("keyboard focus styles", () => {
  it("draws the focus outline outside controls in both themes", () => {
    for (const mode of ["light", "dark"] as const) {
      const root = buildMuiTheme(mode).components?.MuiButtonBase?.styleOverrides?.root;

      expect(root).toMatchObject({
        "&.Mui-focusVisible": { outlineOffset: 2 },
      });
    }
  });
});
