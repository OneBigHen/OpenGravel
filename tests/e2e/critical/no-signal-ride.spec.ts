import { expect, test, type Page } from "../lasting";

import { countColors, placeEndpoint, plannerMap, pressPlan, settledExtent } from "./map-helpers";
import { RIDE_FIXTURE_DESTINATION, RIDE_FIXTURE_START, rideMapReady } from "./ride-focus-helpers";

/**
 * R3-7 "This ride works in airplane mode": plan, save, Keep for no signal,
 * lose the network, reload, open the ride from My rides, Start, and ride it.
 *
 * The map must draw from the kept tiles (Protomaps flavour colours, never the
 * gate's flat background), the turn card must move on as the rider does, no
 * failed request may reach the rider as an error, and 300 m off the line the
 * ride shows the way back with no reroute asked for.
 *
 * Positions come from the browser's own geolocation (granted), stepped along
 * the fixture's first candidate line: the same line the planner selects.
 */

const TITLE = "No signal loop";
const LINE = [
  { lon: -75.44, lat: 40.14 }, { lon: -75.4387, lat: 40.1407 }, { lon: -75.4373, lat: 40.1412 },
  { lon: -75.4361, lat: 40.1408 }, { lon: -75.4351, lat: 40.1396 }, { lon: -75.4355, lat: 40.1382 },
  { lon: -75.4365, lat: 40.1371 }, { lon: -75.4363, lat: 40.1357 }, { lon: -75.4353, lat: 40.134 },
  { lon: -75.4344, lat: 40.1327 }, { lon: -75.4333, lat: 40.1317 }, { lon: -75.4322, lat: 40.1312 },
];
// The offline flavour's land, woods, parks and roads (`OPENGRAVEL_FLAVOR`).
const KEPT_MAP_COLOURS = { earth: "#f1ede2", wood: "#d6e4c6", park: "#d3e2c3", major: "#fbe0a0", minor: "#ffffff" };

test.use({ geolocation: { latitude: LINE[0]!.lat, longitude: LINE[0]!.lon, accuracy: 5 }, permissions: ["geolocation"], serviceWorkers: "allow" });
test.setTimeout(180_000);

async function saveRide(page: Page): Promise<void> {
  // Save is one tap (R3-4): an automatic name, then the name is edited in place.
  const summary = page.getByTestId("route-summary");
  await summary.getByTestId("summary-save").click();
  await expect(summary.getByTestId("summary-save")).toHaveText("Saved");
  await summary.getByTestId("ride-title-edit").click();
  await summary.getByTestId("ride-title-input").fill(TITLE);
  await summary.getByTestId("ride-title-input").press("Enter");
  await expect(summary.getByTestId("phone-destination")).toHaveText(TITLE);
}

test("a ride kept for no signal rides in airplane mode: map, line and turns, and the way back off route", async ({ page, context }, testInfo) => {
  // Day, pinned: Auto follows the sun, and after sunset the ride draws the
  // night flavour, whose colours are not the day ones this test counts.
  await page.addInitScript(() => { try { window.localStorage.setItem("og-appearance", "day"); } catch { /* storage off */ } });
  // The gas and food the ride is kept with.
  await page.route("**/api/map-layers/along", async (route) => {
    const layerId = (route.request().postDataJSON() as { layer?: string }).layer;
    const name = layerId === "fuel" ? "Ridge Gas" : layerId === "food" ? "Ridge Diner" : null;
    const at = LINE.at(-1)!;
    await route.fulfill({ json: { available: true, stops: name === null ? [] : [{ alongMeters: 1_300, offMeters: 0, feature: { id: name, layerId, name, detail: null, weight: null, geometry: { type: "Point", coordinates: [at.lon, at.lat] } } }] } });
  });
  // Plan and save, online.
  await page.goto("/?edit");
  await expect(plannerMap(page)).toHaveAttribute("data-map-load", "ready", { timeout: 30_000 });
  await settledExtent(page);
  await placeEndpoint(page, "start", RIDE_FIXTURE_START);
  await placeEndpoint(page, "finish", RIDE_FIXTURE_DESTINATION);
  await pressPlan(page);
  await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 30_000 });
  await saveRide(page);

  // Keep it: the switch says Kept only once every tile is on the device.
  await page.goto("/rides");
  const row = page.locator(".og-rides__row", { has: page.getByText(TITLE, { exact: true }) });
  await page.getByRole("button", { name: `More actions for ${TITLE}` }).click();
  await page.getByRole("menuitem", { name: "Details" }).click();
  const toggle = row.getByRole("switch", { name: "Keep for no signal" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(row.locator('[data-testid^="keep-no-signal-status-"]')).toHaveText(/^Kept, \d+ (KB|MB): map, track, turns and 2 gas and food stops$/, { timeout: 60_000 });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null), { timeout: 30_000 }).toBe(true);

  const riderErrors: string[] = [];
  const reroutes: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/route-plan")) reroutes.push(request.url());
  });

  await context.setOffline(true);
  try {
    const reloaded = await page.reload();
    expect(reloaded?.fromServiceWorker()).toBe(true);
    await page.getByRole("button", { name: `Open ${TITLE}` }).click();
    await expect(page).toHaveURL(/\/$/);
    const start = page.getByTestId("start-ride");
    await expect(start).toBeEnabled({ timeout: 30_000 });
    await start.click();
    // Nobody could be asked about closures, and the rider is told so before going.
    await page.getByRole("dialog", { name: "Roads not checked" }).getByRole("button", { name: "Start anyway" }).click();
    await expect(page).toHaveURL(/\/ride$/);
    await expect(page.getByTestId("ride-focus")).toHaveAttribute("data-status", "ready");
    await rideMapReady(page);
    await expect(plannerMap(page)).toHaveAttribute("data-basemap", "offline");
    await expect(page.getByTestId("ride-no-signal")).toHaveText("No signal, kept ride");

    // Gas and food, with nobody to ask.
    await page.getByTestId("ride-menu").click();
    await expect(page.getByTestId("ride-fuel-line")).toContainText("Ridge Gas");
    await expect(page.getByTestId("ride-no-signal-rows")).toContainText("Ridge Diner");
    await page.getByTestId("ride-no-signal-rows").scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("no-signal-stops.png") });
    await page.getByTestId("ride-menu").click();

    // Ride the line: the card moves on with the rider.
    const prompts = new Set<string>();
    for (const point of LINE) {
      await context.setGeolocation({ latitude: point.lat, longitude: point.lon, accuracy: 5 });
      await page.waitForTimeout(1_200);
      const card = await page.getByTestId("ride-maneuver").textContent().catch(() => null);
      if (card) prompts.add(card.trim());
    }
    expect(prompts.size).toBeGreaterThan(1);

    // The map is drawn from the kept tiles, not a blank background.
    const drawn = Object.values(await countColors(plannerMap(page), KEPT_MAP_COLOURS, 6, [page.locator(".maplibregl-ctrl")]))
      .reduce((sum, count) => sum + count, 0);
    expect(drawn).toBeGreaterThan(2_000);
    await page.screenshot({ path: testInfo.outputPath("no-signal-ride.png") });

    // 300 m off the line: the way back, and nothing asks for a new route.
    const last = LINE.at(-1)!;
    // Ride away from the line over a few seconds: off route needs three fixes in a row.
    for (let step = 1; step <= 5; step += 1) {
      await context.setGeolocation({ latitude: last.lat - (60 * step) / 111_320, longitude: last.lon, accuracy: 5 });
      await page.waitForTimeout(1_200);
    }
    await expect(page.getByTestId("ride-maneuver")).toHaveAttribute("data-reason", "off-route", { timeout: 20_000 });
    await expect(page.getByTestId("ride-guidance-state")).toHaveText(/Off your route|Route is/);
    await expect(page.getByTestId("ride-reroute-now")).toHaveCount(0);
    await page.waitForTimeout(5_000);
    expect(reroutes).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath("no-signal-off-route.png") });

    // No failed request reached the rider as an error.
    for (const locator of [page.locator('[data-testid="ride-toast"][data-tone="error"]'), page.getByText(/failed|unavailable right now|could not/i)]) {
      if (await locator.count()) riderErrors.push((await locator.first().textContent()) ?? "");
    }
    expect(riderErrors).toEqual([]);
  } finally {
    await context.setOffline(false);
  }
});
