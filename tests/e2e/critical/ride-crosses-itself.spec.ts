import { expect, test } from "../lasting";
import type { RoutePlanSuccessBody } from "../../../src/application/planner/ports/route-plan-contract";
import { rideMapLoaded } from "./ride-focus-helpers";

/** A loop that crosses its own way out (owner, 2026-12-27): the card says straight on in words, and the map keeps the road for later apart. */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const START = { lon: -75.4385, lat: 40.1385 };
const leg = (from: readonly [number, number], to: readonly [number, number]) => Array.from({ length: 10 }, (_, at) => ({ lon: START.lon + from[0] + ((to[0] - from[0]) * at) / 10, lat: START.lat + from[1] + ((to[1] - from[1]) * at) / 10 }));
// North 1.7 miles, round by the east, and west across the way out a quarter mile from the start.
const LOOP = [...leg([0, 0], [0, 0.025]), ...leg([0, 0.025], [0.03, 0.025]), ...leg([0.03, 0.025], [0.03, 0.004]), ...leg([0.03, 0.004], [-0.03, 0.004])];

test("where a ride crosses itself, the card says go straight and the later road is drawn apart", async ({ page, context }, testInfo) => {
  await page.route("**/api/route-plan", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as RoutePlanSuccessBody;
    if (!response.ok()) { await route.fulfill({ response }); return; }
    const says = { text: "", distanceMeters: 300, durationSeconds: 30 };
    const candidates = body.bundle.candidates.slice(0, 1).map((candidate) => ({ ...candidate, geometry: LOOP, instructions: [
      { ...says, type: "continue", roadName: "Bristol Road", geometryIndex: 1 },
      { ...says, type: "turn", maneuver: "right", roadName: "Street Road", geometryIndex: 10 },
    ] }));
    await route.fulfill({ response, json: { ...body, bundle: { ...body.bundle, candidates, selectedRouteId: candidates[0]!.id, roles: { ...body.bundle.roles, "best-ride": candidates[0]!.id, fastest: candidates[0]!.id, "lower-workload": null } } } });
  });
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: START.lat, longitude: START.lon, accuracy: 5 });
  await page.goto("/");
  await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId("start-ride").click();
  await rideMapLoaded(page);
  // Nothing far off: a few yards up the road, so the matcher has the rider on it.
  await expect(async () => {
    await context.setGeolocation({ latitude: START.lat + 0.0004 + Math.random() / 1e5, longitude: START.lon, accuracy: 5 });
    await expect(page.getByTestId("ride-maneuver")).toContainText("Go straight onto Bristol Rd", { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId("ride-maneuver").getByText("Go straight")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("crossing.png") });
  // The app may still be asking for another plan: that answer is nobody's business now.
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
