import { expect, test } from "@playwright/test";

import { apiUrl } from "../browser-env";
import {
  demoAccountOverview,
  demoAccounts,
  demoAllocationByKind,
  demoFreshness,
  demoNetWorthByAccount,
  demoNetWorthTotal,
} from "../src/demo/fixtures";

test.use({ locale: "de-DE" });

test("shows Penge in German for a German browser and remembers a manual switch", async ({
  page,
}, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-04-29T12:00:00Z"));
  await page.route(`${apiUrl}/meta/freshness`, (route) => route.fulfill({ json: demoFreshness }));
  await page.route(`${apiUrl}/accounts`, (route) => route.fulfill({ json: demoAccounts }));
  await page.route(`${apiUrl}/accounts/overview?*`, (route) => {
    const query = new URL(route.request().url()).searchParams;
    const compareTo = query.get("compare_to");
    return route.fulfill({
      json: demoAccountOverview({
        since: query.get("since") ?? "",
        until: query.get("until") ?? "",
        ...(compareTo === null ? {} : { compare_to: compareTo }),
      }),
    });
  });
  await page.route(`${apiUrl}/allocation/current?*`, (route) =>
    route.fulfill({ json: demoAllocationByKind }),
  );
  await page.route(`${apiUrl}/net-worth/daily?*`, (route) => {
    const group = new URL(route.request().url()).searchParams.get("group");
    return route.fulfill({ json: group === "total" ? demoNetWorthTotal : demoNetWorthByAccount });
  });
  await page.goto("/");

  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  await expect(page.getByRole("heading", { name: "Nettovermögen des Haushalts" })).toBeVisible();
  await expect(page.getByRole("img", { name: /Nettovermögen des Haushalts in EUR/ })).toBeVisible();
  await expect(page.getByRole("list", { name: "Guthaben" })).toBeVisible();
  // German grouping and the euro sign after the amount, e.g. "1.250.819 €".
  await expect(page.getByRole("definition").first()).toHaveText(/\d\.\d{3}\u00a0€/);

  const navigation = page.getByRole("navigation", {
    name: testInfo.project.name === "mobile" ? "Hauptnavigation (mobil)" : "Hauptnavigation",
  });
  for (const name of ["Übersicht", "Rendite", "Ausgaben"]) {
    await expect(navigation.getByRole("link", { name })).toBeVisible();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await page.getByRole("button", { name: "Einstellungen" }).click();
  await page.getByRole("menuitemradio", { name: "English" }).click();
  await expect(page.getByRole("heading", { name: "Household net worth" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");

  await page.reload();
  await expect(page.getByRole("heading", { name: "Household net worth" })).toBeVisible();

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("menuitemradio", { name: "Automatic (Deutsch)" }).click();
  await expect(page.getByRole("heading", { name: "Nettovermögen des Haushalts" })).toBeVisible();
});
