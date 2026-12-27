import { expect, test } from "@playwright/test";

/**
 * The redesigned ride screen (`/?ui=next`), off unless asked for: one question
 * at a time on top of the map, and a pause that does not cover it.
 */
const RIDER = { latitude: 40.1385, longitude: -75.4385 };

test.describe("the redesigned ride screen", () => {
  test.use({ viewport: { width: 440, height: 956 }, hasTouch: true });

  test("a failed stylesheet retries in place without reloading the ride", async ({ page }) => {
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation(RIDER);
    await page.goto("/?ui=next");
    await page.getByTestId("start-ride").click();
    await expect(page.getByTestId("ride-focus")).toHaveAttribute("data-status", "ready");
    let attempts = 0;
    await page.route("**/test-ride-retry.css", (route) => {
      attempts += 1;
      return attempts === 1 ? route.abort() : route.fulfill({
        contentType: "text/css", body: ":root { --ride-test: recovered; }",
      });
    });
    const original = await page.getByTestId("ride-focus").elementHandle();
    await page.evaluate(() => {
      const sheet = document.createElement("link");
      sheet.rel = "stylesheet";
      sheet.href = "/test-ride-retry.css";
      document.head.appendChild(sheet);
    });
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ride-test").trim())).toBe("recovered");
    expect(attempts).toBe(2);
    expect(await original.evaluate((node) => node.isConnected)).toBe(true);
  });

  test("a paused ride keeps the map in view, with one Resume", async ({ page }) => {
    test.setTimeout(90_000);
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation(RIDER);
    await page.goto("/?ui=next");
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("start-ride").click();
    await expect(page).toHaveURL(/\/ride$/);
    const ride = page.getByTestId("ride-focus");
    await expect(ride).toHaveAttribute("data-layout", "next");
    await expect(ride).toHaveAttribute("data-status", "ready");

    await expect(page.getByTestId("ride-activity")).toHaveText("Guided ride", { timeout: 20_000 });
    await page.getByRole("button", { name: "Show ride controls" }).first().click();
    await page.getByTestId("ride-pause").click();
    await expect(page.getByTestId("ride-card-resume")).toBeVisible();

    // Coming back to it: the map, the card, and nothing over them.
    await page.reload();
    await expect(page.getByTestId("ride-card-resume")).toBeEnabled({ timeout: 20_000 });
    await expect(ride).toHaveAttribute("data-sheet", "closed");
    await expect(page.getByTestId("ride-resume")).toBeHidden();
    await expect(page.getByTestId("ride-end")).toBeVisible();
    await page.getByTestId("ride-card-resume").click();
    await expect(page.getByTestId("ride-card-resume")).toHaveCount(0);
  });
});
