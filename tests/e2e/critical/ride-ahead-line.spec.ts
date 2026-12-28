import { expect, test } from "../lasting";
import { rideMapLoaded } from "./ride-focus-helpers";

/** The coming hour under the turn card: the worst first, and never over the ride's own buttons. */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test("the ride says rain and a freezing road ahead under the turn card", async ({ page, context }, testInfo) => {
  let asked: { points: number[][] } | null = null;
  await page.route("**/api/ride-ahead", async (route) => {
    asked = route.request().postDataJSON() as { points: number[][] };
    await route.fulfill({ json: { askedAtMs: Date.now(), warnings: [], road: { inSeconds: 0, tempF: 32.2, dry: false, name: "I-68" },
      sky: Array.from({ length: 7 }, (_, nth) => ({ inSeconds: nth * 600, tempF: 36, rainMm: nth > 2 ? 0.8 : 0, snow: false, thunder: false, gustMph: 14 })) } });
  });
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 40.1385, longitude: -75.4385, accuracy: 5 });
  await page.goto("/");
  await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId("start-ride").click();
  await rideMapLoaded(page);
  const line = page.getByTestId("ride-ahead");
  await expect(line).toContainText("Road 32°F, could be icy", { timeout: 20_000 });
  await expect(line).toContainText("Rain in 30 min");
  expect(asked!.points.map((point) => point[2])).toEqual([0, 600, 1200, 1800, 2400, 3000, 3600]);
  const box = (await line.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("ahead.png") });
  await page.getByTestId("ride-menu").click();
  await expect(line).toHaveCount(0);
});

test("the ride says water and road work ahead, with no forecast to lean on", async ({ page, context }, testInfo) => {
  const unknown = { status: "unknown", value: null, confidence: null, provenance: [], reason: null };
  await page.route("**/api/ride-ahead", (route) => route.fulfill({ status: 503, body: "" }));
  await page.route("**/api/ride-check", (route) => route.fulfill({ json: { closures: unknown, access: unknown, notices: [{ code: "road-work-on-route", message: "One lane at the bridge.", mile: 0.6 }], work: [{ fromMeters: 1_000, toMeters: 1_000 }] } }));
  await context.grantPermissions(["geolocation"]);
  await page.route("**/api/water-crossings", (route) => route.fulfill({ json: { alongMeters: [800], river: { name: "Pine Creek at Cedar Run", level: "high", awayMeters: 5_000 }, riversRead: true } }));
  const rider = { latitude: 40.1385, longitude: -75.4385, accuracy: 5 };
  await context.setGeolocation(rider);
  await page.goto("/");
  await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId("start-ride").click();
  await rideMapLoaded(page);
  const fact = page.getByTestId("ride-ahead").locator('[data-kind="work"]');
  // Rolling: the ride is under way once it is on its line.
  for (let step = 0; step < 20 && await fact.count() === 0; step += 1) {
    await context.setGeolocation({ ...rider, latitude: rider.latitude + (step % 2) * 0.00002 });
    await page.waitForTimeout(500);
  }
  await expect(fact).toHaveText(/^Road work in \d/);
  await expect(page.getByTestId("ride-ahead")).toContainText(/^Water crossing in [\d.]+ (ft|mi), rivers are high/);
  // Both stay when the signal goes.
  await context.setOffline(true);
  await page.waitForTimeout(1_000);
  await expect(page.getByTestId("ride-ahead")).toContainText("Water crossing");
  await context.setOffline(false);
  await page.screenshot({ path: testInfo.outputPath("work.png") });
});

test("the ride says tracks at a sharp angle ahead, and that they are wet", async ({ page, context }, testInfo) => {
  await page.route("**/api/ride-ahead", (route) => route.fulfill({ json: { askedAtMs: Date.now(), warnings: [], road: null,
    sky: Array.from({ length: 7 }, (_, nth) => ({ inSeconds: nth * 600, tempF: 52, rainMm: 0.8, snow: false, thunder: false, gustMph: 9 })) } }));
  await page.route("**/api/water-crossings", (route) => route.fulfill({ json: { alongMeters: [], river: null, riversRead: false, grip: { rails: [600], decks: [5_000] } } }));
  await context.grantPermissions(["geolocation"]);
  const rider = { latitude: 40.1385, longitude: -75.4385, accuracy: 5 };
  await context.setGeolocation(rider);
  await page.goto("/");
  await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId("next-grip").click();
  await expect(page.getByTestId("ride-grip")).toContainText("Angled railroad tracks at mile 0.4");
  await expect(page.getByTestId("ride-grip")).toContainText("Steel bridge deck at mile 3.1");
  await page.getByTestId("ride-grip").scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("grip-details.png") });
  await page.getByTestId("start-ride").click();
  await rideMapLoaded(page);
  const fact = page.getByTestId("ride-ahead").locator('[data-kind="rails"]');
  for (let step = 0; step < 20 && await fact.count() === 0; step += 1) {
    await context.setGeolocation({ ...rider, latitude: rider.latitude + (step % 2) * 0.00002 });
    await page.waitForTimeout(500);
  }
  await expect(fact).toHaveText(/^Angled tracks in [\d.]+ (ft|mi), wet$/);
  const box = (await page.getByTestId("ride-ahead").boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("grip.png") });
});
