import { expect, test } from "../lasting";
import { rideMapLoaded } from "./ride-focus-helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

/** What a rider sets for themselves on the ride screen: the pages of readouts, and the bike on the map. */
test("a swipe turns the readouts, a tap still opens the menu, and the bike picked stays picked", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 40.1385, longitude: -75.4385, accuracy: 5 });
  await page.goto("/");
  await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId("start-ride").click();
  await rideMapLoaded(page);

  const strip = page.getByTestId("ride-metric-strip");
  await expect(strip.locator('[data-metric="route.distanceRemaining"]')).toBeVisible();
  await expect(async () => {
    const box = (await strip.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.8, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.3, box.y + 22, { steps: 4 });
    await page.mouse.up();
    await expect(strip.locator('[data-metric="speed.max"]')).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  // The swipe was not a tap on a readout.
  await expect(page.getByTestId("ride-focus")).toHaveAttribute("data-sheet", "closed");

  await page.getByTestId("ride-menu").click();
  await page.locator("summary").filter({ hasText: "Screen" }).click();
  await page.getByTestId("ride-mark-adv").click();
  await expect(page.getByTestId("ride-mark-adv")).toHaveAttribute("aria-checked", "true");
  expect(await page.evaluate(() => localStorage.getItem("ogv.ride-mark.v1"))).toBe("adv");
});
