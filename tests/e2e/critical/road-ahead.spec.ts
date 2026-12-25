import { expect, test } from "@playwright/test";

import type { RoutePlanRequestBody, RoutePlanSuccessBody } from "../../../src/application/planner/ports/route-plan-contract";

import { openRideSheet } from "./ride-focus-helpers";

/**
 * A road ahead is reported shut while the ride is ridden: the way around is
 * found early, offered once, and taken without a network.
 */
const RIDER = { latitude: 40.1385, longitude: -75.4385, accuracy: 5 };
type Point = { lon: number; lat: number };
const METERS = 111_195;
const apart = (a: Point, b: Point): number => Math.hypot((b.lon - a.lon) * Math.cos((a.lat * Math.PI) / 180), b.lat - a.lat) * METERS;
/** The points of a line from one distance to another, one every 100 m. */
function part(line: readonly Point[], from: number, to: number): Point[] {
  const at = (meters: number): Point => {
    let left = meters;
    for (let index = 1; index < line.length; index += 1) {
      const [a, b] = [line[index - 1]!, line[index]!];
      const length = apart(a, b);
      if (left <= length || index === line.length - 1) { const t = length === 0 ? 0 : Math.min(1, left / length); return { lon: a.lon + (b.lon - a.lon) * t, lat: a.lat + (b.lat - a.lat) * t }; }
      left -= length;
    }
    return line.at(-1)!;
  };
  const steps = Math.max(1, Math.round((to - from) / 100));
  return Array.from({ length: steps + 1 }, (_, step) => at(from + ((to - from) * step) / steps));
}
const SHUT_FROM = 4_000;
const SHUT_TO = 4_400;

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, geolocation: RIDER, permissions: ["geolocation"] });

test("a closure ahead is said with the way around it, and that way is taken with no signal", async ({ page, context }) => {
  test.setTimeout(120_000);
  let ride: Point[] = [];
  let aroundAsks = 0;
  await page.route("**/api/route-plan", async (route) => {
    const ask = route.request().postDataJSON() as RoutePlanRequestBody;
    const around = ask.request.requestId?.startsWith("way-off") === true;
    if (around && ask.request.avoidPolygons.length === 0) {
      // Home is asked about too; there is no shorter way here.
      await route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({ error: { code: "no-route", message: "No route.", recoverable: true } }) });
      return;
    }
    const response = await route.fetch({ postData: JSON.stringify({ ...ask, request: { ...ask.request, avoidPolygons: [] } }) });
    const body = await response.json() as RoutePlanSuccessBody;
    if (!response.ok() || body.bundle === undefined) { await route.fulfill({ response }); return; }
    // The canned rides are a mile long: the same shapes at the size of a ride.
    const turn = (geometryIndex: number, roadName: string, type: string, maneuver?: string) => ({ text: `Onto ${roadName}`, type, ...(maneuver === undefined ? {} : { maneuver }), roadName, geometryIndex, distanceMeters: 1_000, durationSeconds: 60 });
    const finish = (geometryIndex: number) => ({ text: "Arrive", type: "finish", geometryIndex, distanceMeters: 0, durationSeconds: 0 });
    type Turns = NonNullable<(typeof body.bundle.candidates)[number]["instructions"]>;
    let candidates = body.bundle.candidates.map((candidate) => {
      const from = candidate.geometry[0]!;
      return { ...candidate, instructions: [turn(0, "Township Line Rd", "depart"), finish(candidate.geometry.length - 1)] as Turns, distanceMeters: candidate.distanceMeters * 20, durationSeconds: candidate.durationSeconds * 20,
        geometry: candidate.geometry.map(({ lon, lat }) => ({ lon: from.lon + (lon - from.lon) * 20, lat: from.lat + (lat - from.lat) * 20 })) };
    });
    if (around) {
      aroundAsks += 1;
      const start = ask.request.origin;
      const along = part(ride, 0, 9_000).reduce((best, point, index) => (apart(point, start) < best.off ? { off: apart(point, start), meters: index * 100 } : best), { off: Infinity, meters: 0 }).meters;
      const end = part(ride, 0, 9_000).reduce((best, point, index) => (apart(point, ask.request.destination) < best.off ? { off: apart(point, ask.request.destination), meters: index * 100 } : best), { off: Infinity, meters: 0 }).meters;
      const [before, beside, after] = [part(ride, along, SHUT_FROM - 500), part(ride, SHUT_FROM - 500, SHUT_TO + 300).map(({ lon, lat }) => ({ lon: lon + 0.006, lat })), part(ride, SHUT_TO + 300, end)];
      const geometry = [start, ...before.slice(1), ...beside, ...after.slice(0, -1), ask.request.destination];
      candidates = [{ ...candidates[0]!, geometry, distanceMeters: end - along + 1_000, durationSeconds: (end - along + 1_000) / 15,
        instructions: [turn(0, "Township Line Rd", "depart"), turn(before.length - 1, "Mill Road", "turn", "left"), turn(before.length + beside.length - 1, "Township Line Rd", "turn", "right"), finish(geometry.length - 1)] as Turns }];
    }
    await route.fulfill({ response, json: { ...body, bundle: { ...body.bundle, candidates } } });
  });
  await page.route("**/api/ride-check", async (route) => {
    const { line } = route.request().postDataJSON() as { readonly line: readonly (readonly [number, number])[] };
    if (ride.length === 0) ride = line.map(([lon, lat]) => ({ lon, lat }));
    const square = part(ride, 4_200, 4_200)[0]!;
    await route.fulfill({ json: {
      closures: { status: "known", value: 1, confidence: null, provenance: [], reason: null }, access: { status: "unknown", value: null, confidence: null, provenance: [], reason: null },
      notices: [{ code: "road-closed", message: "Township Line Rd is closed at the bridge.", mile: SHUT_FROM / 1609.344 }],
      blocks: [{ fromMeters: SHUT_FROM, toMeters: SHUT_TO, avoid: [[[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([x, y]) => ({ lon: square.lon + x! * 0.00015, lat: square.lat + y! * 0.0001 }))] }],
    } });
  });

  await page.goto("/?ui=next");
  await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId("start-ride").click();
  await expect(page).toHaveURL(/\/ride$/);
  await expect(page.getByTestId("ride-focus")).toHaveAttribute("data-status", "ready");
  // Rolling: the ride is under way once it is on its line.
  for (let step = 0; step < 12 && ride.length === 0; step += 1) {
    await context.setGeolocation({ ...RIDER, latitude: RIDER.latitude + (step % 2) * 0.00002 });
    await page.waitForTimeout(500);
  }
  expect(ride.length).toBeGreaterThan(1);

  const card = page.getByTestId("road-news");
  await expect(page.getByTestId("road-news-title")).toHaveText(/^Reported closed in 2\.\d mi$/, { timeout: 20_000 });
  await expect(page.getByTestId("road-news-reason")).toHaveText("Township Line Rd is closed at the bridge.");
  await expect(page.getByTestId("road-news-text")).toContainText(/^Mill Rd in 2/, { timeout: 20_000 });
  for (const button of await card.getByRole("button").all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(56);
  expect(aroundAsks).toBe(1);

  // The menu has it too, and says that no closure was cleared.
  await openRideSheet(page);
  await expect(page.getByTestId("road-row-shut")).toContainText("Reported closed");
  await page.getByRole("button", { name: /ride controls/ }).first().click();

  // Taken where the signal is gone: nobody is asked again.
  let asked = 0;
  page.on("request", (request) => { if (request.url().endsWith("/api/route-plan")) asked += 1; });
  await context.setOffline(true);
  // A phone keeps saying where it is; this browser only does when it is moved.
  await context.setGeolocation({ ...RIDER, latitude: RIDER.latitude + 0.00001 });
  await page.waitForTimeout(500);
  await page.getByTestId("road-news-take").click();
  await expect(page.getByTestId("ride-focus")).toContainText("Going around it", { timeout: 10_000 });
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId("ride-focus")).toContainText("Mill R");
  expect(asked).toBe(0);
  await context.setOffline(false);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
