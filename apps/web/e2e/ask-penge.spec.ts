import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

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

const QUESTION = "What is my latest household balance?";
const READY_NOTICE = "Conversations are saved for your account and used as context for follow-ups.";

async function ask(page: Page, question = QUESTION): Promise<void> {
  await page.getByRole("textbox", { name: "Ask Penge" }).fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(hasHorizontalOverflow).toBe(false);
}

test("fails closed without overflow and keeps the composer reachable", async ({ page }) => {
  const chatRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.includes("/v1/auth/status")) {
      chatRequests.push(request.url());
    }
  });
  await page.goto("/ask");

  // The page title stays available to assistive technology while the chat is the only visible UI.
  await expect(page.getByRole("heading", { name: "Ask Penge", level: 1 })).toBeAttached();
  await expect(page.getByText("Ask Penge is not set up here.")).toBeVisible();
  await expect(page.getByText(/copilot|hydrafusion/i)).toHaveCount(0);
  await expect(page.getByRole("log", { name: "Answer updates" })).toHaveText("");
  await expect(page.getByRole("list", { name: "Conversation transcript" })).toHaveCount(0);

  const composer = page.getByRole("textbox", { name: "Ask Penge" });
  await composer.fill("Draft that must not be sent");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await composer.press("Enter");
  await expect(page.getByRole("list", { name: "Conversation transcript" })).toHaveCount(0);

  // The composer must not sit underneath the mobile navigation.
  const reachable = await composer.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const hit = document.elementFromPoint(
      bounds.left + bounds.width / 2,
      bounds.top + bounds.height / 2,
    );
    return hit !== null && element.contains(hit);
  });
  expect(reachable).toBe(true);

  await expectNoHorizontalOverflow(page);
  expect(chatRequests).toEqual([]);
});

test("does not simulate a sign-in or a synthetic financial answer", async ({ page }) => {
  await page.goto("/ask");

  await expect(page.getByText("Ask Penge is not set up here.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Sign (in|out)/ })).toHaveCount(0);
  await expect(page.getByText(/github/i)).toHaveCount(0);
  await expect(page.getByText(/DKK 1\.42M/)).toHaveCount(0);
});

test("exercises the isolated synthetic stream, cancellation, tools, sources, and assumptions", async ({
  page,
}) => {
  await page.goto("/ask/e2e");

  await expect(page.getByText(READY_NOTICE)).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Ask about your household finances" }),
  ).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Suggested questions" })).toHaveCount(0);
  await expect(page.getByText(/copilot|hydrafusion/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();

  await ask(page);
  const transcript = page.getByRole("list", { name: "Conversation transcript" });
  await expect(transcript.getByText(QUESTION)).toBeVisible();
  await expect(page.getByText("Penge is working…")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Ask Penge" })).toHaveValue("");

  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByText(/Answer cancelled/i)).toBeVisible();

  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(
    page.getByText("Answer ready with fresh evidence and bounded sources.", { exact: true }),
  ).toBeVisible();
  await expect(transcript.getByText(QUESTION)).toHaveCount(1);

  // Tool calls between text segments form separate groups; they collapse once the
  // answer is done and open from the keyboard.
  await expect(page.getByRole("button", { name: /Used 1 evidence tool$/ })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  const tools = page.getByRole("button", { name: /Used 2 evidence tools/ });
  await expect(tools).toHaveAttribute("aria-expanded", "false");
  await tools.focus();
  await page.keyboard.press("Enter");
  await expect(tools).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("Synthetic Penge report lookup")).toBeVisible();

  const sources = page.getByRole("button", { name: /2 sources/ });
  await expect(sources).toContainText("1 needs attention");
  await sources.focus();
  await page.keyboard.press("Enter");
  await expect(sources).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("Synthetic Penge net-worth report")).toBeVisible();

  await expect(page.getByRole("region", { name: "Assumptions and limits" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("keeps keyboard focus in the composer when Send turns into Stop and back", async ({
  page,
}) => {
  await page.goto("/ask/e2e");
  const composer = page.getByRole("textbox", { name: "Ask Penge" });
  await composer.fill(QUESTION);
  await composer.focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText(/Answer cancelled/i)).toBeVisible();
  await expect(composer).toBeFocused();
});

test("keeps keyboard focus in the composer after Retry", async ({ page }) => {
  await page.goto("/ask/e2e");
  const composer = page.getByRole("textbox", { name: "Ask Penge" });
  await composer.fill(QUESTION);
  await composer.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  await expect(stop).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText(/Answer cancelled/i)).toBeVisible();

  await page.getByRole("button", { name: "Retry", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(stop).toBeFocused();
});

test("leaves focus alone when Retry is chosen with the pointer", async ({ page }) => {
  await page.goto("/ask/e2e");
  await ask(page);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByText(/Answer cancelled/i)).toBeVisible();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop", exact: true })).not.toBeFocused();
  await expect(page.getByRole("textbox", { name: "Ask Penge" })).not.toBeFocused();
});

test("keeps long synthetic evidence labels and status pills within their cards", async ({
  page,
}, testInfo) => {
  if (testInfo.project.name === "desktop") {
    await page.setViewportSize({ width: 960, height: 900 });
  }
  await page.goto("/ask/e2e");
  await ask(page);
  await expect(
    page.getByText("Answer ready with fresh evidence and bounded sources.", { exact: true }),
  ).toBeVisible();

  await page.getByRole("button", { name: /Used 2 evidence tools/ }).click();
  await page.getByRole("button", { name: /2 sources/ }).click();

  const sources = page.getByRole("list", { name: "Answer sources" });
  const tool = page.getByText(
    "Synthetic get household transaction detail with long source identifier",
    {
      exact: true,
    },
  );
  const title = sources.getByText(
    "synthetic_get_household_transaction_detail_with_long_evidence_identifier",
    { exact: true },
  );
  const source = sources.getByText(
    "synthetic_reporting_source_with_a_very_long_unbroken_identifier",
    { exact: true },
  );

  for (const text of [tool, title, source]) {
    await expect(text).toBeVisible();
    expect(await text.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
      true,
    );
  }

  const fits = await title.evaluate((element) => {
    const row = element.parentElement;
    const card = row?.parentElement;
    const pill = row?.querySelector(".MuiChip-root");
    if (card === null || card === undefined || pill === null || pill === undefined) {
      throw new Error("Synthetic source card is missing its status pill.");
    }
    const cardBounds = card.getBoundingClientRect();
    const textBounds = element.getBoundingClientRect();
    const pillBounds = pill.getBoundingClientRect();
    return textBounds.right <= cardBounds.right && pillBounds.right <= cardBounds.right;
  });
  expect(fits).toBe(true);
  await expectNoHorizontalOverflow(page);
});

test("renders answer markdown safely and keeps text around a tool call apart", async ({ page }) => {
  await page.goto("/ask/e2e?stream=markdown");
  await ask(page, "Should I pay in cash or finance it?");
  await expect(
    page.getByText("Synthetic Markdown stream finished.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("status", { name: "Answer status" })).toHaveText(
    "Answer ready. Synthetic Markdown stream finished.",
  );

  const answer = page.locator(".answerMarkdown");
  await expect(answer).toHaveCount(2);
  await expect(answer.first()).toHaveText("I'll check the source coverage first.");

  const second = answer.nth(1);
  await expect(second.locator("strong", { hasText: "Current liquidity" })).toBeVisible();
  await expect(second.locator("table")).toBeVisible();
  const table = second.getByRole("group", { name: "Table" });
  await table.focus();
  await expect(table).toBeFocused();
  await expect(second.locator("tbody tr")).toHaveCount(3);
  await expect(second.locator("th[data-align='right']")).toHaveCount(2);
  await expect(second.locator("td[data-align='right']").first()).toHaveCSS("text-align", "right");
  await expect(second.locator("ul > li")).toHaveCount(2);
  await expect(second.locator("code", { hasText: "run_scenario" })).toBeVisible();
  await expect(second).toContainText("(~5% here)");
  await expect(second.locator("del")).toHaveCount(0);

  // Hostile content is inert text, never elements.
  await expect(second.locator("script, img, b")).toHaveCount(0);
  await expect(second.locator("a[href^='javascript:']")).toHaveCount(0);
  await expect(second.locator("a[href='https://example.test/docs']")).toHaveAttribute(
    "rel",
    "noopener noreferrer nofollow",
  );
  await expect(second).toContainText("tracking pixel");
  await expect(second).toContainText("<b>raw html</b>");
  await expect(second).toContainText("Unsafe");
  expect(
    await page.evaluate(() => (window as unknown as { __askInjected?: boolean }).__askInjected),
  ).toBeUndefined();

  await expectNoHorizontalOverflow(page);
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

  await ask(page, "Synthetic rapid question");
  await expect.poll(async () => (await announcements()).join("")).toBe(expected);
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);

  expect((await announcements()).length).toBeGreaterThanOrEqual(3);
  await expect(log.locator(":scope > *")).toHaveCount(1);
  await expect(page.getByRole("list", { name: "Conversation transcript" })).toContainText(
    expected.trim(),
  );
});
