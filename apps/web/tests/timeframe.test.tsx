/** Timeframe presets and the shared selector (#445).
 * @vitest-environment jsdom
 */
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { TimeframeSelector } from "../src/components/TimeframeSelector";
import { demoNetWorthTotal } from "../src/demo/fixtures";
import {
  DEMO_TODAY,
  describeTimeframe,
  isValidRange,
  presetTimeframe,
  timeframeRange,
} from "../src/timeframe";
import type { Timeframe } from "../src/timeframe";
import { renderWithTheme } from "./test-utils";

describe("timeframeRange", () => {
  it("covers the current month up to today", () => {
    expect(timeframeRange("this-month", "2026-12-23")).toEqual({
      since: "2026-12-01",
      until: "2026-12-23",
    });
  });

  it("covers the whole previous month, across a year boundary", () => {
    expect(timeframeRange("last-month", "2026-03-31")).toEqual({
      since: "2026-02-01",
      until: "2026-02-28",
    });
    expect(timeframeRange("last-month", "2027-01-05")).toEqual({
      since: "2026-12-01",
      until: "2026-12-31",
    });
    expect(timeframeRange("last-month", "2028-03-01").until).toBe("2028-02-29");
  });

  it("covers the year to date and trailing calendar months", () => {
    expect(timeframeRange("this-year", "2026-12-23")).toEqual({
      since: "2026-01-01",
      until: "2026-12-23",
    });
    expect(timeframeRange("last-3-months", "2026-05-31").since).toBe("2026-02-28");
    expect(timeframeRange("last-12-months", "2026-12-23").since).toBe("2025-12-23");
    expect(timeframeRange("all", "2026-12-23").since).toBe("1926-12-23");
  });

  it("anchors demo presets on the last fixture date", () => {
    expect(demoNetWorthTotal.points.at(-1)?.as_of).toBe(DEMO_TODAY);
  });
});

describe("timeframe helpers", () => {
  it("rejects empty and reversed ranges", () => {
    expect(isValidRange("2026-01-01", "2026-01-01")).toBe(true);
    expect(isValidRange("", "2026-01-01")).toBe(false);
    expect(isValidRange("2026-02-01", "2026-01-31")).toBe(false);
  });

  it("describes presets by name and custom ranges by dates", () => {
    expect(describeTimeframe(presetTimeframe("last-month", "2026-12-23"))).toBe("Last month");
    expect(describeTimeframe({ preset: "custom", since: "2026-01-01", until: "2026-02-01" })).toBe(
      "2026-01-01 to 2026-02-01",
    );
  });
});

function ControlledSelector({
  onChange,
  initial,
}: {
  readonly onChange: (next: Timeframe) => void;
  readonly initial: Timeframe;
}): React.JSX.Element {
  const [value, setValue] = useState(initial);
  return (
    <TimeframeSelector
      value={value}
      presets={["this-month", "last-month", "this-year"]}
      today="2026-12-23"
      ariaLabel="Report timeframe"
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
    />
  );
}

describe("TimeframeSelector", () => {
  it("applies presets and keeps the range when switching to custom", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithTheme(
      <ControlledSelector
        onChange={onChange}
        initial={presetTimeframe("this-month", "2026-12-23")}
      />,
    );
    expect(screen.queryByLabelText("From date")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Last month" }));
    expect(onChange).toHaveBeenLastCalledWith({
      preset: "last-month",
      since: "2026-11-01",
      until: "2026-11-30",
    });

    await user.click(screen.getByRole("button", { name: "Custom" }));
    expect(onChange).toHaveBeenLastCalledWith({
      preset: "custom",
      since: "2026-11-01",
      until: "2026-11-30",
    });
    expect(screen.getByLabelText("From date")).toHaveValue("2026-11-01");
    expect(screen.getByLabelText("To date")).toHaveValue("2026-11-30");
  });

  it("only reports complete, ordered custom ranges", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderWithTheme(
      <ControlledSelector
        onChange={onChange}
        initial={{ preset: "custom", since: "2026-06-01", until: "2026-06-30" }}
      />,
    );

    const from = screen.getByLabelText("From date");
    await user.clear(from);
    expect(screen.getByText("Enter both dates.")).toBeInTheDocument();
    await user.type(from, "2026-07-15");
    expect(screen.getByText("Choose a start date on or before the end date.")).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();

    const to = screen.getByLabelText("To date");
    await user.clear(to);
    await user.type(to, "2026-07-31");
    expect(onChange).toHaveBeenLastCalledWith({
      preset: "custom",
      since: "2026-07-15",
      until: "2026-07-31",
    });
  });

  it("adopts a range set elsewhere, such as a drill-down", async () => {
    const user = userEvent.setup();
    function DrilldownHarness(): React.JSX.Element {
      const [value, setValue] = useState<Timeframe>({
        preset: "custom",
        since: "2026-01-01",
        until: "2026-01-31",
      });
      return (
        <>
          <button
            type="button"
            onClick={() => setValue({ preset: "custom", since: "2026-03-01", until: "2026-03-31" })}
          >
            Drill down
          </button>
          <TimeframeSelector
            value={value}
            presets={["this-month"]}
            onChange={setValue}
            ariaLabel="Report timeframe"
          />
        </>
      );
    }
    renderWithTheme(<DrilldownHarness />);
    const from = screen.getByLabelText("From date");

    await user.click(screen.getByRole("button", { name: "Drill down" }));
    expect(screen.getByLabelText("From date")).toBe(from);
    expect(from).toHaveValue("2026-03-01");
    expect(screen.getByLabelText("To date")).toHaveValue("2026-03-31");
  });
});
