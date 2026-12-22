import { expect, test, type Page } from "@playwright/test";

/**
 * The redesigned home (`/?ui=next`), off unless asked for: it opens with rides
 * from where the rider is, one tap from Start, on the same ride today's planner
 * holds. Runs on the labelled route-plan fixture and the empty basemap.
 */

const RIDER = { latitude: 40.1385, longitude: -75.4385 };

async function openNext(page: Page): Promise<void> {
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation(RIDER);
  await page.goto("/?ui=next");
  await expect(page.getByTestId("next-planner")).toBeVisible();
}

const cards = (page: Page) => page.getByTestId("next-ride-card");

test.describe("the redesigned home", () => {
  test.use({ viewport: { width: 440, height: 956 }, hasTouch: true });

  test("today's planner is what everyone else opens", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("planner-map")).toBeVisible();
    await expect(page.getByTestId("next-planner")).toHaveCount(0);
  });

  test("opens with rides, and Start is one tap", async ({ page }) => {
    await openNext(page);
    await expect(cards(page).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("next-ask-open")).toContainText("2 h");
    const start = page.getByTestId("start-ride");
    await expect(start).toBeEnabled({ timeout: 20_000 });
    expect((await start.boundingBox())!.height).toBeGreaterThanOrEqual(56);
    await start.click();
    await expect(page).toHaveURL(/\/ride$/);
  });

  test("asks for location only when the rider taps", async ({ page }) => {
    await page.goto("/?ui=next");
    await expect(page.getByTestId("next-empty")).toBeVisible();
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation(RIDER);
    await page.getByTestId("next-find-rides").click();
    await expect(cards(page).first()).toBeVisible({ timeout: 20_000 });
  });

  test("choosing another card chooses that ride", async ({ page }) => {
    await openNext(page);
    await expect(cards(page).nth(1)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("next-other")).toBeAttached({ timeout: 20_000 });
    await expect(cards(page).first()).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("next-rides").hover();
    await page.mouse.wheel(380, 0);
    await expect(cards(page).nth(1)).toHaveAttribute("aria-pressed", "true");
    await expect(cards(page).first()).toHaveAttribute("aria-pressed", "false");
    // A tap straight after a swipe is final: the swipe's own settling may not undo it.
    await page.mouse.wheel(-380, 0);
    await cards(page).nth(1).click({ position: { x: 6, y: 40 } });
    await page.waitForTimeout(900);
    await expect(cards(page).nth(1)).toHaveAttribute("aria-pressed", "true");
  });

  test("a new question plans that kind of ride", async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("next-ask-open").click();
    await page.getByRole("radio", { name: "3 h" }).check();
    await page.getByRole("radio", { name: /Most dirt/ }).check();
    const asked = page.waitForRequest((request) => request.url().includes("/api/route-plan") && request.method() === "POST");
    await page.getByTestId("next-ask-go").click();
    const body = (await asked).postDataJSON() as { request: { options: { surfacePreference: string }; discovery: { targetMinutes: number } } };
    expect(body.request.discovery.targetMinutes).toBe(180);
    expect(body.request.options.surfacePreference).toBe("dirt-preferred");
    await expect(page.getByTestId("next-ask-open")).toHaveText("3 h · Most dirt");
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  });

  test("the details open from the grip, and the same ride opens in today's planner and back", async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("next-grip").click();
    await expect(page.getByTestId("next-ride-truth")).toBeVisible();
    await page.getByRole("button", { name: /Change stops/ }).click();
    await expect(page.getByTestId("route-summary")).toBeVisible();
    await page.getByTestId("next-return").click();
    await expect(cards(page).first()).toBeVisible();
  });
});
