/** Thin typed React wrapper around a tree-shaken ECharts core (ADR-0036).
 *
 * Registers only the chart/component modules the app uses and renders with
 * the SVG renderer (crisp at dashboard sizes, no canvas dependency in tests).
 */

import { useEffect, useRef } from "react";
import * as echarts from "echarts/core";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import {
  AxisPointerComponent,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  MarkPointComponent,
  TooltipComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import langDE from "echarts/lib/i18n/langDE.js";
import type { ComposeOption } from "echarts/core";
import type { ECElementEvent } from "echarts/core";
import type { BarSeriesOption, LineSeriesOption, PieSeriesOption } from "echarts/charts";
import { currentLanguage } from "../i18n";
import { formatChartTooltipValue } from "../i18n/format";
import type {
  AxisPointerComponentOption,
  DataZoomComponentOption,
  GridComponentOption,
  LegendComponentOption,
  MarkLineComponentOption,
  MarkPointComponentOption,
  TooltipComponentOption,
} from "echarts/components";

echarts.use([
  BarChart,
  LineChart,
  PieChart,
  AxisPointerComponent,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  MarkPointComponent,
  TooltipComponent,
  SVGRenderer,
]);

// ECharts ships English and Chinese only; German month and day names for time axes.
// Month abbreviations follow Intl's de-DE short months ("Mär", not ECharts' "Mrz"),
// as used by the category axes formatted in src/i18n/format.ts.
echarts.registerLocale("DE", {
  ...langDE,
  time: {
    ...langDE.time,
    monthAbbr: ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"],
  },
});

export type EChartOption = ComposeOption<
  | BarSeriesOption
  | LineSeriesOption
  | PieSeriesOption
  | AxisPointerComponentOption
  | DataZoomComponentOption
  | GridComponentOption
  | LegendComponentOption
  | MarkLineComponentOption
  | MarkPointComponentOption
  | TooltipComponentOption
>;

function withDefaultValueFormatter(tooltip: TooltipComponentOption): TooltipComponentOption {
  if (tooltip.formatter !== undefined || tooltip.valueFormatter !== undefined) {
    return tooltip;
  }
  return { ...tooltip, valueFormatter: (value) => formatChartTooltipValue(value) };
}

/** German charts get German number separators in tooltips that set no formatter of
 * their own. Series-level formatters still win, and English options pass unchanged. */
export function localizeChartOption(option: EChartOption): EChartOption {
  if (currentLanguage() !== "de" || option.tooltip === undefined) {
    return option;
  }
  const tooltip = Array.isArray(option.tooltip)
    ? option.tooltip.map(withDefaultValueFormatter)
    : withDefaultValueFormatter(option.tooltip);
  return { ...option, tooltip };
}

type EChartProps = {
  readonly option: EChartOption;
  readonly height: number;
  readonly ariaLabel: string;
  readonly onDataPointClick?: ((dataIndex: number) => void) | undefined;
};

export function EChart({
  option,
  height,
  ariaLabel,
  onDataPointClick,
}: EChartProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) {
      return;
    }
    const chart = echarts.init(container, null, {
      renderer: "svg",
      locale: currentLanguage() === "de" ? "DE" : "EN",
    });
    chartRef.current = chart;
    const observer = new ResizeObserver(() => {
      chart.resize();
    });
    observer.observe(container);
    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    chartRef.current?.setOption(localizeChartOption(option), { notMerge: true });
  }, [option]);

  useEffect(() => {
    const chart = chartRef.current;
    if (chart === null || onDataPointClick === undefined) {
      return;
    }
    const handleClick = (event: ECElementEvent): void => {
      if (event.componentType === "series" && typeof event.dataIndex === "number") {
        onDataPointClick(event.dataIndex);
      }
    };
    chart.on("click", handleClick);
    return () => {
      chart.off("click", handleClick);
    };
  }, [onDataPointClick]);

  return <div ref={containerRef} role="img" aria-label={ariaLabel} style={{ height }} />;
}
