import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  const apiPort = process.env.PENGE_E2E_API_PORT ?? "8000";
  await page.route(`http://127.0.0.1:${apiPort}/**`, async (route) => {
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ detail: "Synthetic Ask Penge browser journey" }),
    });
  });
});

test("fails closed without overflow and preserves the responsive workbench", async ({
  page,
}, testInfo) => {
  const chatRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.includes("/v1/auth/status")) {
      chatRequests.push(request.url());
    }
  });
  await page.goto("/ask");

  await expect(page.getByRole("heading", { name: "Ask Penge" })).toBeVisible();
  await expect(page.getByText("Copilot Fusion (experimental · hydrafusion)")).toBeVisible();
  await expect(page.getByText("Exact Copilot Fusion is unavailable")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ask", exact: true })).toBeDisabled();
  await expect(page.getByText(/No request has been sent/i)).toBeVisible();
  await expect(page.getByRole("log", { name: "Answer updates" })).toHaveText("");

  if (testInfo.project.name === "mobile") {
    await page.getByRole("button", { name: /Open evidence sheet/i }).click();
    await expect(page.getByRole("region", { name: "Answer evidence sheet" })).toBeVisible();
    await expect(page.getByText("No evidence items yet.")).toBeVisible();
    await page.getByRole("button", { name: "Close evidence sheet" }).click();
  } else {
    const evidence = page.getByRole("complementary", { name: "Answer evidence" });
    await expect(evidence).toBeVisible();
    const formBottom = await page
      .locator("form")
      .evaluate((el) => el.getBoundingClientRect().bottom);
    expect(await evidence.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThan(
      formBottom,
    );
    await expect(page.getByText("EUR + DKK supported")).toBeVisible();
    await page.getByRole("button", { name: "Collapse evidence" }).click();
    await expect(page.getByRole("button", { name: "Expand evidence" })).toBeVisible();
  }
  await expect(page.getByText("EUR + DKK evidence")).toHaveCount(0);

  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(hasHorizontalOverflow).toBe(false);
  expect(chatRequests).toEqual([]);
});

test("does not simulate GitHub linkage or a synthetic financial answer", async ({ page }) => {
  await page.goto("/ask");

  await expect(page.getByRole("button", { name: "GitHub linking unavailable" })).toBeDisabled();
  await expect(page.getByText(/No local control can simulate a verified identity/i)).toBeVisible();
  await expect(page.getByText("Exact Copilot Fusion unavailable")).toBeVisible();
  await expect(page.getByText(/DKK 1\.42M/)).toHaveCount(0);
});

test("exercises the isolated synthetic stream, cancellation, evidence, and assumptions", async ({
  page,
}, testInfo) => {
  await page.goto("/ask/e2e");

  await expect(page.getByText("Copilot Fusion (experimental · hydrafusion)")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ask", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  if (testInfo.project.name === "desktop") {
    await expect(page.getByText("Synthetic Penge report lookup")).toBeVisible();
  }
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByText(/Answer cancelled/i)).toBeVisible();

  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("list", { name: "Conversation transcript" })).toContainText(
    "latest household balances",
  );

  if (testInfo.project.name === "mobile") {
    const openEvidence = page.getByRole("button", { name: /Open evidence sheet/i });
    await openEvidence.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("region", { name: "Answer evidence sheet" })).toBeVisible();
    await expect(
      page.getByText("Answer ready with fresh evidence and bounded sources."),
    ).toBeVisible();
    await expect(page.getByText("Synthetic Penge report lookup")).toBeVisible();
    await expect(page.getByText("Assumptions and limits")).toBeVisible();
    await expect(page.getByText("Synthetic Penge net-worth report")).toBeVisible();
    await page.getByRole("button", { name: "Close evidence sheet" }).click();
    await expect(openEvidence).toBeFocused();
  } else {
    await expect(
      page.getByText("Answer ready with fresh evidence and bounded sources."),
    ).toBeVisible();
    const collapse = page.getByRole("button", { name: "Collapse evidence" });
    await collapse.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Expand evidence" })).toBeFocused();
    await page.getByRole("button", { name: "Expand evidence" }).click();
    await expect(page.getByText("Assumptions and limits")).toBeVisible();
    await expect(page.getByText("Synthetic Penge net-worth report")).toBeVisible();
  }

  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(hasHorizontalOverflow).toBe(false);
});

test("keeps long synthetic evidence labels and status pills within their cards", async ({
  page,
}, testInfo) => {
  if (testInfo.project.name === "desktop") {
    await page.setViewportSize({ width: 960, height: 900 });
  }
  await page.goto("/ask/e2e");
  await page.getByRole("button", { name: "Ask", exact: true }).click();

  if (testInfo.project.name === "mobile") {
    await page.getByRole("button", { name: /Open evidence sheet/i }).click();
  }
  const evidence =
    testInfo.project.name === "mobile"
      ? page.getByRole("region", { name: "Answer evidence sheet" })
      : page.getByRole("complementary", { name: "Answer evidence" });
  const tool = evidence.getByText(
    "synthetic_get_household_transaction_detail_with_long_source_identifier",
    { exact: true },
  );
  const title = evidence.getByText(
    "synthetic_get_household_transaction_detail_with_long_evidence_identifier",
    { exact: true },
  );
  const source = evidence.getByText(
    "synthetic_reporting_source_with_a_very_long_unbroken_identifier",
    { exact: true },
  );

  for (const text of [tool, title, source]) {
    await expect(text).toBeVisible();
    expect(await text.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
      true,
    );
  }

  const cardHeaders = testInfo.project.name === "mobile" ? [tool] : [tool, title];
  for (const text of cardHeaders) {
    const fits = await text.evaluate((element) => {
      const row = element.parentElement;
      const card = row?.parentElement;
      const pill = row?.querySelector(".MuiChip-root");
      if (card === null || card === undefined || pill === null || pill === undefined) {
        throw new Error("Synthetic evidence card is missing its status pill.");
      }
      const cardBounds = card.getBoundingClientRect();
      const textBounds = element.getBoundingClientRect();
      const pillBounds = pill.getBoundingClientRect();
      return textBounds.right <= cardBounds.right && pillBounds.right <= cardBounds.right;
    });
    expect(fits).toBe(true);
  }
  expect(await evidence.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true,
  );
});

test("announces rapid synthetic chunks once each through replaced live-log nodes", async ({
  page,
}) => {
  await page.goto("/ask/e2e?stream=rapid");
  const log = page.getByRole("log", { name: "Answer updates" });
  await log.evaluate((element) => {
    const added: string[] = [];
    (window as unknown as { askAnnouncements: string[] }).askAnnouncements = added;
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          added.push(node.textContent ?? "");
        }
      }
    }).observe(element, { childList: true });
  });

  const expected = Array.from({ length: 12 }, (_, index) => `Segment ${index + 1} of 12. `).join(
    "",
  );
  const announcements = (): Promise<string[]> =>
    page.evaluate(() => (window as unknown as { askAnnouncements: string[] }).askAnnouncements);

  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect.poll(async () => (await announcements()).join("")).toBe(expected);
  await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);

  expect((await announcements()).length).toBeGreaterThanOrEqual(3);
  await expect(log.locator(":scope > *")).toHaveCount(1);
  await expect(page.getByRole("list", { name: "Conversation transcript" })).toContainText(
    expected.trim(),
  );
});
