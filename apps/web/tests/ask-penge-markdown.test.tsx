/** Safety and rendering tests for Ask Penge answer markdown (ADR-0065).
 * @vitest-environment jsdom
 */
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AnswerMarkdown } from "../src/ask-penge/AnswerMarkdown";
import { isNumericCell } from "../src/ask-penge/markdownTables";

function renderAnswer(text: string): HTMLElement {
  const { container } = render(<AnswerMarkdown text={text} />);
  return container;
}

describe("AnswerMarkdown safety", () => {
  it("shows raw HTML and script tags as text instead of elements", () => {
    const container = renderAnswer(
      'Before <script>window.__injected = true</script> <img src="https://evil.example/p.png" onerror="alert(1)"> <b onclick="alert(1)">bold</b> after',
    );

    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    const handlers = Array.from(container.querySelectorAll("*")).flatMap((node) =>
      node.getAttributeNames().filter((name) => name.startsWith("on")),
    );
    expect(handlers).toEqual([]);
    expect(container.textContent).toContain("<script>");
  });

  it("never fetches markdown images and keeps only their alt text", () => {
    const container = renderAnswer("![Quarterly chart](https://evil.example/pixel.png)");

    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("Quarterly chart");
    expect(container.innerHTML).not.toContain("evil.example");
  });

  it.each([
    ["javascript", "[open](javascript:alert(1))"],
    ["data", "[open](data:text/html;base64,PHNjcmlwdD4=)"],
    ["relative", "[open](/settings)"],
    ["protocol-relative", "[open](//evil.example/x)"],
  ])("renders %s links as plain text", (_label, markdown) => {
    const container = renderAnswer(markdown);

    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toBe("open");
  });

  it("opens allowed links without a referrer or opener", () => {
    const container = renderAnswer("[ECB rates](https://data.example/rates) and <mailto:a@b.test>");
    const [web] = Array.from(container.querySelectorAll("a"));

    expect(web).toHaveAttribute("href", "https://data.example/rates");
    expect(web).toHaveAttribute("target", "_blank");
    expect(web?.getAttribute("rel")).toBe("noopener noreferrer nofollow");
    expect(web).toHaveAttribute("referrerpolicy", "no-referrer");
  });

  it("keeps task list checkboxes inert", () => {
    const container = renderAnswer("- [x] done\n- [ ] open");

    const boxes = Array.from(container.querySelectorAll("input"));
    expect(boxes).toHaveLength(2);
    expect(boxes.every((box) => box.disabled && box.type === "checkbox")).toBe(true);
  });

  it("demotes headings so the answer never competes with the page h1", () => {
    const container = renderAnswer("# One\n\n## Two\n\n### Three");

    expect(container.querySelector("h1")).toBeNull();
    expect(container.querySelector("h2")).toBeNull();
    expect(Array.from(container.querySelectorAll("h3, h4")).map((node) => node.tagName)).toEqual([
      "H3",
      "H3",
      "H4",
    ]);
  });
});

describe("AnswerMarkdown rendering", () => {
  it("renders emphasis, inline code, lists and fenced code", () => {
    const container = renderAnswer(
      "**Net worth** is `EUR` based.\n\n1. First\n2. Second\n\n```\nsynthetic = 1\n```",
    );

    expect(container.querySelector("strong")?.textContent).toBe("Net worth");
    expect(container.querySelector("p code")?.textContent).toBe("EUR");
    expect(container.querySelectorAll("ol > li")).toHaveLength(2);
    expect(container.querySelector("pre code")?.textContent).toContain("synthetic = 1");
  });

  it("treats a single tilde as approximately, not strikethrough", () => {
    const container = renderAnswer("About ~100 EUR, or ~120 USD, but ~~cancelled~~.");

    expect(container.querySelectorAll("del")).toHaveLength(1);
    expect(container.querySelector("del")?.textContent).toBe("cancelled");
    expect(container.textContent).toContain("~100 EUR");
  });

  it("wraps tables for horizontal scrolling and right-aligns numeric columns", () => {
    const container = renderAnswer(
      [
        "| Account | Balance | Note |",
        "| --- | --- | --- |",
        "| Savings | EUR 1,234.50 | fresh |",
        "| Broker | -40.2K | stale |",
      ].join("\n"),
    );

    expect(container.querySelector(".answerTable > table")).not.toBeNull();
    const headerAlign = Array.from(container.querySelectorAll("th")).map((cell) =>
      cell.getAttribute("data-align"),
    );
    expect(headerAlign).toEqual([null, "right", null]);
    const bodyAlign = Array.from(container.querySelectorAll("tbody tr:first-child td")).map(
      (cell) => cell.getAttribute("data-align"),
    );
    expect(bodyAlign).toEqual([null, "right", null]);
  });

  it("lets keyboard users scroll wide tables and code blocks", () => {
    const container = renderAnswer(
      "| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```\nsynthetic = 1\n```",
    );

    const table = container.querySelector(".answerTable");
    const code = container.querySelector("pre");
    expect(table).toHaveAttribute("tabindex", "0");
    expect(table).toHaveAttribute("role", "group");
    expect(table).toHaveAccessibleName("Table");
    expect(code).toHaveAttribute("tabindex", "0");
    expect(code).toHaveAccessibleName("Code");
    expect(container.querySelectorAll("pre")).toHaveLength(1);
  });

  it("keeps an author chosen alignment", () => {
    const container = renderAnswer("| Amount |\n| :--- |\n| 10 |\n| 20 |");

    expect(container.querySelector("td")?.getAttribute("data-align")).toBe("left");
  });

  it("starts a table directly after a paragraph without a blank line", () => {
    const container = renderAnswer("Summary line\n| A | B |\n| --- | --- |\n| 1 | 2 |");

    expect(container.querySelector("p")?.textContent).toBe("Summary line");
    expect(container.querySelectorAll("tbody td")).toHaveLength(2);
  });
});

describe("isNumericCell", () => {
  it.each(["1,234", "EUR 40.2K", "-1.0M DKK", "12.5%", "(3,200)", "≈ 1 200", "€5", "0"])(
    "treats %s as an amount",
    (text) => {
      expect(isNumericCell(text)).toBe(true);
    },
  );

  it.each(["fresh", "Q3 2025", "n/a", "12 accounts", "", "ECB, daily"])(
    "does not treat %s as an amount",
    (text) => {
      expect(isNumericCell(text)).toBe(false);
    },
  );
});
