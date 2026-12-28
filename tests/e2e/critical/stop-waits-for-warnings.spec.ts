import { expect, test } from "../lasting";
import type { RoutePlanSuccessBody } from "../../../src/application/planner/ports/route-plan-contract";
import { rideMapLoaded } from "./ride-focus-helpers";

/** A nice stop ahead has the map to itself, and waits while the ride warns of water. */
const RIDER = { latitude: 40.1385, longitude: -75.4385, accuracy: 5 };
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, geolocation: RIDER, permissions: ["geolocation"] });

for (const { name, water, hours, overlook } of [
  { name: "the stop card shows when nothing warns", water: false, hours: true },
  { name: "the stop card waits while water is ahead", water: true, hours: true },
  { name: "a stop whose hours nobody knows stays off the map", water: false, hours: false },
  { name: "an overlook needs no hours", water: false, hours: false, overlook: true },
]) {
  test(name, async ({ page, context }) => {
    // The canned rides are a mile long and start on a turn: the same shape at the size of a ride, with one road on it.
    await page.route("**/api/route-plan", async (route) => {
      const response = await route.fetch();
      const body = await response.json() as RoutePlanSuccessBody;
      if (!response.ok() || body.bundle === undefined) { await route.fulfill({ response }); return; }
      const candidates = body.bundle.candidates.map((candidate) => {
        const from = candidate.geometry[0]!;
        const step = { distanceMeters: 1_000, durationSeconds: 60 };
        return { ...candidate, distanceMeters: candidate.distanceMeters * 20, durationSeconds: candidate.durationSeconds * 20,
          instructions: [{ ...step, text: "Onto Township Line Rd", type: "depart", roadName: "Township Line Rd", geometryIndex: 0 }, { ...step, text: "Arrive", type: "finish", geometryIndex: candidate.geometry.length - 1 }] as NonNullable<typeof candidate.instructions>,
          geometry: candidate.geometry.map(({ lon, lat }) => ({ lon: from.lon + (lon - from.lon) * 20, lat: from.lat + (lat - from.lat) * 20 })) };
      });
      await route.fulfill({ response, json: { ...body, bundle: { ...body.bundle, candidates } } });
    });
    await page.route("**/api/ride-ahead", (route) => route.fulfill({ status: 503, body: "" }));
    await page.route("**/api/water-crossings", (route) => route.fulfill({ json: { alongMeters: water ? [1_200] : [], river: null, riversRead: false } }));
    await page.route("**/api/ride/stops-ahead", (route) => route.fulfill({ json: { availability: "available", askAgain: { afterMiles: 5, afterSeconds: 120 },
      stops: [{ id: "park", kind: "sight", name: "Dutch Wonderland", coordinate: { lon: RIDER.longitude, lat: RIDER.latitude + 0.05 }, state: "unknown", text: "Hours not known", endsAt: null },
        ...(overlook !== true ? [] : [{ id: "vista", kind: "sight", name: "Pisgah Vista", coordinate: { lon: RIDER.longitude, lat: RIDER.latitude + 0.05 }, state: "unknown", openAir: true, text: "Overlook", endsAt: null }]),
        ...(!hours ? [] : [{ id: "market", kind: "event", name: "Winter Farmers Market", coordinate: { lon: RIDER.longitude, lat: RIDER.latitude + 0.05 }, state: "on", text: "On until 1 PM", endsAt: null }])] } }));
    await page.goto("/");
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("start-ride").click();
    await rideMapLoaded(page);
    const card = page.getByTestId("ride-stop-card");
    const warning = page.getByTestId("ride-ahead").locator('[data-kind="water"]');
    let shown = false;
    for (let step = 0; step < 24; step += 1) {
      await context.setGeolocation({ ...RIDER, latitude: RIDER.latitude + (step % 2) * 0.00002 });
      await page.waitForTimeout(500);
      // Before the crossings are answered there is nothing to wait for.
      if (water && await warning.count() === 0) continue;
      if (await card.count() > 0) shown = true;
      if (shown) break;
    }
    if (water) await expect(warning).toContainText("Water crossing in");
    expect(shown).toBe(!water && (hours || overlook === true));
    // The place fit for the map goes first.
    if (shown) await expect(card).toContainText(overlook === true ? /Pisgah Vista.*Overlook/ : "Winter Farmers Market");
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
}
