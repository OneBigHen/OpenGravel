import { expect, test, type Page } from "@playwright/test";

/** Sharing on the redesign (`/?ui=next`): one tap from the home to a link, and the page a friend opens. */

const RIDER = { latitude: 40.1385, longitude: -75.4385 };

async function openPanel(page: Page): Promise<void> {
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation(RIDER);
  await page.goto("/?ui=next");
  await expect(page.getByTestId("next-share")).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId("next-share").click();
  await expect(page.getByTestId("next-share-panel")).toBeVisible();
}

test.describe("sharing a ride on the redesign", () => {
  test.use({ viewport: { width: 440, height: 956 }, hasTouch: true });

  test("one tap hands the phone a link that opens the ride, and Remove kills it", async ({ page, browser }) => {
    await page.addInitScript(() => {
      const sent: string[] = [];
      Object.assign(window, { sent });
      Object.defineProperty(navigator, "share", { configurable: true, value: async (data: ShareData) => { sent.push(String(data.url)); } });
    });
    await openPanel(page);
    await expect(page.getByTestId("next-share-ends")).toBeChecked();
    await expect(page.getByTestId("next-share-blur")).toBeChecked();
    await page.getByTestId("next-share-name").fill("Sunday with Sam");
    const sent = (): Promise<string[]> => page.evaluate(() => (window as unknown as { sent: string[] }).sent);
    await page.getByTestId("next-share-go").click();
    await expect.poll(async () => (await sent()).length).toBe(1);
    // The same choices send the same link; another choice makes its own.
    await page.getByTestId("next-share-go").click();
    await expect.poll(async () => (await sent()).length).toBe(2);
    const [first, again] = await sent();
    expect(again).toBe(first);

    const friend = await browser.newContext({ viewport: { width: 440, height: 956 } });
    try {
      const theirs = await friend.newPage();
      await theirs.goto(first!);
      await expect(theirs.getByRole("heading", { name: "Sunday with Sam" })).toBeVisible();
      await expect(theirs).toHaveTitle(/^Sunday with Sam · .+ · OpenGravel$/);
      // The same link in the redesign: one map, one sheet, one button that opens it on the home.
      await theirs.goto(`${first!}?ui=next`);
      await expect(theirs.getByTestId("ride-page")).toBeVisible();
      await expect(theirs.getByRole("heading", { name: "Sunday with Sam" })).toBeVisible();
      await expect(theirs.getByText("Exact road blurred")).toBeVisible();
      await theirs.getByTestId("ride-this-shared").click();
      await expect(theirs.getByTestId("next-ride-card").first()).toContainText("Sunday with Sam", { timeout: 20_000 });

      await page.getByTestId("next-share-remove").click();
      await expect(page.getByTestId("next-share-note")).toContainText("Link removed");
      await theirs.goto(first!);
      await expect(theirs.getByRole("heading", { name: "This link has been revoked" })).toBeVisible();
    } finally { await friend.close(); }
  });

  test("a slow link asks for one more tap instead of failing", async ({ page }) => {
    await page.addInitScript(() => {
      let calls = 0;
      Object.defineProperty(navigator, "share", { configurable: true, value: async () => { calls += 1; if (calls === 1) throw new DOMException("no tap", "NotAllowedError"); } });
    });
    await openPanel(page);
    await page.getByTestId("next-share-go").click();
    await expect(page.getByTestId("next-share-note")).toContainText("Tap Share again");
    await page.getByTestId("next-share-go").click();
    await expect(page.getByTestId("next-share-note")).not.toContainText("Tap Share again");
  });

  test("a ride with no name says so", async ({ page }) => {
    await openPanel(page);
    await page.getByTestId("next-share-name").fill(" ");
    await expect(page.getByRole("alert").filter({ hasText: "Give the ride a name" })).toBeVisible();
    await expect(page.getByTestId("next-share-go")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("next-share-panel")).toHaveCount(0);
  });
});
