/** Component tests for the plain-language Planning page copy.
 * @vitest-environment jsdom
 */
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { i18n } from "../src/i18n";
import { PlanningPage } from "../src/pages/Planning";
import { renderWithTheme } from "./test-utils";

describe("PlanningPage", () => {
  it("uses everyday headings instead of technical jargon", () => {
    renderWithTheme(<PlanningPage />);

    expect(screen.getByRole("heading", { level: 1, name: "Planning" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Big questions about our future" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Check these before we decide" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Example data — not our real numbers yet")).toBeInTheDocument();
    expect(screen.queryByText(/MCP|Copilot SDK|answer_planning_question/)).not.toBeInTheDocument();
  });

  it("shows plain status labels instead of raw status codes", () => {
    renderWithTheme(<PlanningPage />);

    expect(screen.getByText("Looks good")).toBeInTheDocument();
    expect(screen.getAllByText("Keep an eye on it")).toHaveLength(2);
    expect(screen.getByText("Needs attention")).toBeInTheDocument();
    expect(screen.getByText("Good to know")).toBeInTheDocument();
    expect(screen.getByText("1 needs attention")).toBeInTheDocument();
    expect(screen.getByText("Based on 4 sources")).toBeInTheDocument();
    for (const raw of ["ready", "watch", "warning", "info"]) {
      expect(screen.queryByText(raw)).not.toBeInTheDocument();
    }
  });

  it("keeps official tax terms and explains them in plain words", () => {
    renderWithTheme(<PlanningPage />);

    expect(
      screen.getByText(/^Lagerbeskatning \(Danish yearly tax on fund gains, even unsold\)/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Vorabpauschale \(German yearly advance tax on funds\)/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Basiszins \(Germany's yearly base rate\) and Teilfreistellung \(the tax-free share of fund income\)/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Reference: dk-lager-tax-drag")).toBeInTheDocument();
  });

  it("speaks plain household German and explains only the Danish tax terms", async () => {
    await i18n.changeLanguage("de");
    renderWithTheme(<PlanningPage />);

    expect(screen.getByRole("heading", { level: 1, name: "Planung" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Große Fragen zu unserer Zukunft" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Können wir wie geplant aufhören zu arbeiten?")).toBeInTheDocument();
    expect(screen.getByText("1 braucht Aufmerksamkeit")).toBeInTheDocument();
    expect(screen.getByText("Beruht auf 4 Quellen")).toBeInTheDocument();
    expect(
      screen.getByText(
        /^Lagerbeskatning \(dänische Steuer auf Fondsgewinne, jedes Jahr, auch ohne Verkauf\)/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/zur Vorabpauschale müssen wir/)).not.toHaveTextContent(
      /Vorabpauschale \(/,
    );
    expect(screen.getByText("Referenz: dk-lager-tax-drag")).toBeInTheDocument();
  });
});
