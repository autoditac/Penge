import { expect, test } from "@playwright/test";

import { apiUrl } from "../browser-env";
import {
  demoAccounts,
  demoAllocationByKind,
  demoFreshness,
  demoNetWorthByAccount,
  demoNetWorthTotal,
} from "../src/demo/fixtures";

test("keeps Overview in one column from the total through the allocation legend", async ({
  page,
}, testInfo) => {
  if (testInfo.project.name === "desktop") {
    await page.setViewportSize({ width: 1920, height: 1080 });
  }
  await page.clock.setFixedTime(new Date("2026-04-29T12:00:00Z"));
  await page.route(`${apiUrl}/meta/freshness`, (route) => route.fulfill({ json: demoFreshness }));
  await page.route(`${apiUrl}/accounts`, (route) => route.fulfill({ json: demoAccounts }));
  await page.route(`${apiUrl}/allocation/current?*`, (route) =>
    route.fulfill({ json: demoAllocationByKind }),
  );
  await page.route(`${apiUrl}/net-worth/daily?*`, (route) => {
    const group = new URL(route.request().url()).searchParams.get("group");
    return route.fulfill({ json: group === "total" ? demoNetWorthTotal : demoNetWorthByAccount });
  });
  await page.goto("/");
  const sections = [
    page.getByRole("definition").first(),
    page.getByRole("img", { name: /Household net worth in EUR/ }),
    page.getByRole("list", { name: "Tracked accounts" }),
    page.getByRole("img", { name: /Allocation by Asset kind/ }),
    page.getByRole("table"),
  ];
  for (const section of sections) await expect(section).toBeVisible();

  let bottom = 0;
  for (const section of sections) {
    const bounds = await section.evaluate((el) => {
      const { top, bottom } = el.getBoundingClientRect();
      return { top, bottom };
    });
    expect(bounds.top).toBeGreaterThanOrEqual(bottom);
    bottom = bounds.bottom;
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  if (testInfo.project.name === "desktop") {
    let previousInset = 0;
    for (const width of [1200, 1440, 1920]) {
      await page.setViewportSize({ width, height: 1080 });
      const heading = page.getByRole("heading", { name: "Overview" });
      const { left, right } = await heading.evaluate((el) => {
        const bounds = el.getBoundingClientRect();
        return { left: bounds.left, right: document.documentElement.clientWidth - bounds.right };
      });
      const logo = page.getByRole("link", { name: "Penge", exact: true });
      expect(await logo.evaluate((el) => el.getBoundingClientRect().left)).toBeCloseTo(left);
      expect(left).toBeCloseTo(right);
      expect(left).toBeGreaterThanOrEqual(48);
      expect(left).toBeGreaterThan(previousInset);
      previousInset = left;
    }
  }
});
