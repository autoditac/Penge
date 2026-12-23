/** ECharts mark-point registration integration test.
 * @vitest-environment jsdom
 */
import { render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { EChartOption } from "../src/components/EChart";
import { EChart } from "../src/components/EChart";

describe("EChart mark points", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders a mark-point symbol for an isolated line-series observation", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    const option: EChartOption = {
      xAxis: { type: "time" },
      yAxis: { type: "value" },
      series: [
        {
          type: "line",
          connectNulls: false,
          showSymbol: false,
          data: [
            ["2025-01-01", null],
            ["2025-01-02", 14],
            ["2025-01-03", null],
          ],
          markPoint: {
            symbol: "circle",
            symbolSize: 8,
            data: [{ name: "isolated observation", coord: ["2025-01-02", 14] }],
          },
        },
      ],
    };
    const { container } = render(<EChart option={option} height={200} ariaLabel="Net worth" />);

    await waitFor(() => {
      expect(container.querySelector('svg path[transform^="matrix(4,0,0,4,"]')).not.toBeNull();
    });
  });
});
