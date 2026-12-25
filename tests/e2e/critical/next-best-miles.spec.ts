import { expect, test, type Page } from "@playwright/test";

/**
 * After a ride on the redesign (`/?ui=next`): its best miles are marked on the
 * card, and they can be kept, sent without the rest of the ride, and ridden
 * again on a new loop.
 */
const START = { longitude: -75.44, latitude: 40.14 };
/** Straight, then a road that swings from side to side, then straight again. */
const at = (step: number): { longitude: number; latitude: number; accuracy: number } => ({
  longitude: START.longitude + step * 0.003, latitude: START.latitude + (step > 30 && step < 56 ? Math.sin((step - 30) * 0.9) * 0.0025 : 0), accuracy: 5,
});
const LAST = 84;

async function rideAndSave(page: Page): Promise<void> {
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation(at(0));
  await page.goto("/?ui=next");
  await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId("next-ask-open").click();
  await page.getByRole("button", { name: "Free ride" }).click();
  await expect(page).toHaveURL(/\/ride$/, { timeout: 20_000 });
  await expect(page.getByTestId("ride-activity")).toHaveText("Free ride", { timeout: 20_000 });
  for (let step = 1; step <= LAST; step += 1) {
    await page.context().setGeolocation(at(step));
    await page.waitForTimeout(120);
  }
  await expect.poll(async () => Number.parseFloat(await page.getByTestId("recording-distance").innerText())).toBeGreaterThan(11);
  await page.getByRole("button", { name: "Show ride controls" }).first().click();
  await page.getByTestId("ride-stop").click();
  await page.getByTestId("ride-finish").click();
  await expect(page.getByTestId("ride-card")).toBeVisible();
}

test.describe("the best miles of a ride", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("are on the card, sent on their own, kept in the Library and ridden again", async ({ page, browser }) => {
    test.setTimeout(150_000);
    await page.addInitScript(() => {
      const sent: string[] = [];
      Object.assign(window, { sent });
      Object.defineProperty(navigator, "share", { configurable: true, value: async (data: ShareData) => { sent.push(String(data.url)); } });
    });
    await rideAndSave(page);
    await expect(page.getByTestId("best-miles")).toContainText("Best miles");
    await page.getByTestId("best-miles").click();
    const length = async (): Promise<number> => Number.parseFloat(await page.getByTestId("best-miles-length").innerText());
    const whole = await length();
    expect(whole).toBeGreaterThan(1);

    // Its far end comes in with the arrow keys, as a thumb would move it.
    await page.getByTestId("best-miles-to").focus();
    for (let press = 0; press < 5; press += 1) await page.keyboard.press("ArrowLeft");
    await expect.poll(length).toBeLessThan(whole);
    await page.getByTestId("best-miles-name").fill("Snake Road");
    await page.getByTestId("best-miles-save").click();
    await expect(page.getByTestId("best-miles-save")).toHaveText("Saved");

    await page.getByTestId("best-miles-share").click();
    await expect(page.getByTestId("next-share-only")).toBeVisible();
    await page.getByTestId("next-share-go").click();
    const sent = (): Promise<string[]> => page.evaluate(() => (window as unknown as { sent: string[] }).sent);
    await expect.poll(async () => (await sent()).length).toBe(1);
    await page.keyboard.press("Escape");

    const friend = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ["geolocation"], geolocation: { longitude: -75.42, latitude: 40.2 } });
    try {
      const theirs = await friend.newPage();
      await theirs.goto(`${(await sent())[0]!}?ui=next`);
      await expect(theirs.getByRole("heading", { name: "Snake Road" })).toBeVisible();
      // Everything the link holds is on this page: only that road, and never the ends of the ride or its times.
      const told = await theirs.getByTestId("public-share-payload").textContent();
      const points = (JSON.parse(told!) as { route: { segments: { lon: number; lat: number }[][] } }).route.segments.flat();
      expect(points.length).toBeGreaterThan(5);
      for (const { lon } of points) {
        expect(lon).toBeGreaterThan(START.longitude + 0.0055);
        expect(lon).toBeLessThan(at(LAST).longitude - 0.0055);
      }
      expect(told).not.toMatch(/20\d\d-\d\d-\d\dT/);
      await theirs.getByTestId("ride-this-shared").click();
      await expect(theirs.getByTestId("next-planner")).toContainText("Snake Road", { timeout: 20_000 });
    } finally { await friend.close(); }

    await page.getByTestId("best-miles-build").click();
    await expect(page.getByTestId("next-planner")).toContainText("Snake Road", { timeout: 20_000 });

    await page.goto("/rides?tab=planned");
    const row = page.locator(".og-library__row").filter({ hasText: "Snake Road" });
    await expect(row).toContainText("A road to ride again");
    await expect(row.getByTestId("row-miles")).toHaveText(/^\d\.\d mi$/);
  });

  test("a short ride has none to give away", async ({ page }) => {
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation(at(0));
    await page.goto("/?ui=next");
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("next-ask-open").click();
    await page.getByRole("button", { name: "Free ride" }).click();
    await expect(page.getByTestId("ride-activity")).toHaveText("Free ride", { timeout: 20_000 });
    for (let step = 1; step <= 5; step += 1) {
      await page.context().setGeolocation(at(step));
      await page.waitForTimeout(150);
    }
    await page.getByRole("button", { name: "Show ride controls" }).first().click();
    await page.getByTestId("ride-stop").click();
    await page.getByTestId("ride-finish").click();
    await expect(page.getByTestId("ride-card")).toBeVisible();
    await expect(page.getByTestId("best-miles")).toHaveCount(0);
  });
});
