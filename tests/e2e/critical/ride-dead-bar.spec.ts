import { expect, test } from "@playwright/test";

import { RIDE_FIXTURE_START, startRide } from "./ride-focus-helpers";

/**
 * One bar that carries nothing: the phone still says it has a network, and
 * nothing gets through. The ride says "No signal" by itself, and takes it back
 * when answers come again.
 */
test.use({ geolocation: { latitude: RIDE_FIXTURE_START.lat, longitude: RIDE_FIXTURE_START.lon, accuracy: 5 }, permissions: ["geolocation"] });
test.setTimeout(150_000);

test("a ride says when nothing gets through, though the phone shows a bar", async ({ page, context }, testInfo) => {
  await startRide(page);
  const notice = page.getByTestId("ride-no-signal");
  await expect(notice).toHaveCount(0);

  await context.route("**/api/**", (route) => route.abort("timedout"));
  await expect(notice).toHaveText("No signal", { timeout: 60_000 });
  expect(await page.evaluate(() => navigator.onLine)).toBe(true);
  // The ride itself goes on: this is a notice, not an error.
  await expect(page.getByTestId("ride-focus")).toHaveAttribute("data-status", "ready");
  await page.screenshot({ path: testInfo.outputPath("dead-bar.png") });

  await context.unroute("**/api/**");
  await expect(notice).toHaveCount(0, { timeout: 30_000 });
});
