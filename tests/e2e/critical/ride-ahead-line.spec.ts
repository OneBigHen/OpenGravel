import { expect, test } from "../lasting";
import type { RoutePlanSuccessBody } from "../../../src/application/planner/ports/route-plan-contract";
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

test("the ride says bends where motorcycles crashed again and again", async ({ page, context }, testInfo) => {
  await page.route("**/api/ride-ahead", (route) => route.fulfill({ json: { askedAtMs: Date.now(), warnings: [], road: null,
    sky: Array.from({ length: 7 }, (_, nth) => ({ inSeconds: nth * 600, tempF: 52, rainMm: 0.8, snow: false, thunder: false, gustMph: 9 })) } }));
  await page.route("**/api/water-crossings", (route) => route.fulfill({ json: { alongMeters: [], river: null, riversRead: false, bends: { fromYear: 2018, toYear: 2025, spots: [{ fromMeters: 600, toMeters: 700, crashes: 5, severe: 2 }] } } }));
  await context.grantPermissions(["geolocation"]);
  const rider = { latitude: 40.1385, longitude: -75.4385, accuracy: 5 };
  await context.setGeolocation(rider);
  await page.goto("/");
  await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId("next-grip").click();
  await expect(page.getByTestId("ride-bends")).toContainText("5 motorcycle crashes on the bends at mile 0.4, 2 of them serious (PennDOT, 2018 to 2025)");
  await page.getByTestId("ride-bends").scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("bends-details.png") });
  await page.getByTestId("start-ride").click();
  await rideMapLoaded(page);
  const fact = page.getByTestId("ride-ahead").locator('[data-kind="bends"]');
  for (let step = 0; step < 20 && await fact.count() === 0; step += 1) {
    await context.setGeolocation({ ...rider, latitude: rider.latitude + (step % 2) * 0.00002 });
    await page.waitForTimeout(500);
  }
  await expect(fact).toHaveText(/^Crash bends in [\d.]+ (ft|mi), wet$/);
  const box = (await page.getByTestId("ride-ahead").boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("grip.png") });
});

test("the turn card shows the lanes before the turn, the ride's own lit, until it is made", async ({ page, context }, testInfo) => {
  test.setTimeout(60_000);
  // North 500 m, then right; the lanes are marked only 40 m before that junction.
  const start = { lon: -75.4385, lat: 40.1385 };
  const north = (meters: number) => ({ latitude: start.lat + meters / 111_195, longitude: start.lon, accuracy: 5 });
  const corner = { lon: start.lon, lat: north(500).latitude };
  const geometry = [start, { lon: start.lon, lat: north(250).latitude }, corner, { lon: start.lon + 0.01, lat: corner.lat }, { lon: start.lon + 0.02, lat: corner.lat }];
  await page.route("**/api/route-plan", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as RoutePlanSuccessBody;
    if (!response.ok()) { await route.fulfill({ response }); return; }
    const says = { text: "", distanceMeters: 500, durationSeconds: 40 };
    const candidates = body.bundle.candidates.slice(0, 1).map((candidate) => ({ ...candidate, geometry, instructions: [
      { ...says, type: "continue", roadName: "Bristol Road", geometryIndex: 0 },
      { ...says, type: "turn", maneuver: "right", roadName: "Street Road", geometryIndex: 2 },
    ] }));
    await route.fulfill({ response, json: { ...body, bundle: { ...body.bundle, candidates, selectedRouteId: candidates[0]!.id, roles: { ...body.bundle.roles, "best-ride": candidates[0]!.id, fastest: candidates[0]!.id, "lower-workload": null } } } });
  });
  await page.route("**/api/water-crossings", (route) => route.fulfill({ json: { alongMeters: [], river: null, riversRead: false, lanes: [{ atMeters: 460, lanes: "left|through|through|right" }] } }));
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation(north(0));
  await page.goto("/");
  await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId("start-ride").click();
  await rideMapLoaded(page);
  const [card, row] = [page.getByTestId("ride-maneuver"), page.getByTestId("ride-lanes")];
  const rideTo = (meters: number, says: RegExp): Promise<void> => expect(async () => {
    await context.setGeolocation(north(meters + Math.random()));
    await expect(card).toContainText(says, { timeout: 1_500 });
  }).toPass({ timeout: 20_000 });
  await rideTo(330, /\b[56]\d\d ft/);
  await expect(row).toHaveAttribute("aria-label", "Use the right lane");
  await expect(row.locator("svg")).toHaveCount(4);
  await expect(row.locator("svg[data-use]")).toHaveCount(1);
  const [outer, inner] = [(await card.boundingBox())!, (await row.boundingBox())!];
  expect(inner.x).toBeGreaterThanOrEqual(outer.x);
  expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height + 1);
  await page.screenshot({ path: testInfo.outputPath("lanes.png") });
  // Past the marks, not yet round the corner, and with the signal gone: still there.
  await context.setOffline(true);
  await rideTo(475, /\b\d\d ft|\b100 ft|Now/);
  await expect(row).toHaveAttribute("aria-label", "Use the right lane");
  await page.screenshot({ path: testInfo.outputPath("lanes-near.png") });
  await context.setOffline(false);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
