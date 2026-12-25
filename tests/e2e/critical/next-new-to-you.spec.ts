import { expect, test, type Page } from "@playwright/test";

import type { RoutePlanRequestBody, RoutePlanSuccessBody } from "../../../src/application/planner/ports/route-plan-contract";

/** What of a ride is new to the rider, going by the rides recorded on the phone, and a way home over roads that are. */

const RIDER = { latitude: 40.1385, longitude: -75.4385 };
interface Place { readonly lon: number; readonly lat: number }
const at = (lon: number, lat: number): Place => ({ lon: RIDER.longitude + lon, lat: RIDER.latitude + lat });
const through = (...places: readonly Place[]): readonly Place[] => places.slice(1).flatMap((to, leg) => Array.from({ length: 20 }, (_, step) => ({
  lon: places[leg]!.lon + (to.lon - places[leg]!.lon) * (step / 20), lat: places[leg]!.lat + (to.lat - places[leg]!.lat) * (step / 20),
}))).concat(places.at(-1)!);

/** Out east and home over the north side, about 18 miles. */
const HOME = at(0, 0);
const LOOP = through(HOME, at(0.08, 0), at(0.08, 0.06), at(0, 0.06), HOME);
const NEW_WAY = (from: Place): readonly Place[] => through(from, { lon: from.lon, lat: HOME.lat + 0.07 }, at(-0.005, 0.07), at(-0.005, 0), HOME);

/** Puts a recorded ride in the phone's own storage, the way the recorder saves one. */
async function record(page: Page, line: readonly Place[]): Promise<void> {
  await page.evaluate(async (coordinates) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const open = indexedDB.open("opengravel-vnext"); open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
    const [base] = await new Promise<Record<string, unknown>[]>((resolve, reject) => { const all = db.transaction("rides").objectStore("rides").getAll(); all.onsuccess = () => resolve(all.result); all.onerror = () => reject(all.error); });
    const when = "2026-06-01T12:00:00.000Z";
    const saving = db.transaction(["rides", "geometry"], "readwrite");
    saving.objectStore("geometry").put({ geometryRef: "geo_seed", kind: "recording", payload: { kind: "line", coordinates }, pointCount: coordinates.length, createdAt: when });
    saving.objectStore("rides").put({
      ...base, plannedRoute: undefined, rideId: "ride_rec_seed", savedAt: when, derivedFrom: { kind: "recorded", sourceId: "rec_seed" },
      document: { ...(base!["document"] as object), rideId: "ride_rec_seed", title: "Recorded ride", provenance: { type: "recorded", sourceId: "rec_seed" } },
      recordedTrack: { recordingId: "rec_seed", geometryRef: "geo_seed", timestamps: coordinates.map(() => when), summary: { distanceMeters: 1, movingSeconds: 1, elapsedSeconds: 1, pointCount: coordinates.length } },
    });
    await new Promise<void>((resolve, reject) => { saving.oncomplete = () => resolve(); saving.onerror = () => reject(saving.error); });
    db.close();
  }, [...line]);
}

async function openOnLoop(page: Page): Promise<RoutePlanRequestBody[]> {
  const asks: RoutePlanRequestBody[] = [];
  await page.route("**/api/route-plan", async (route) => {
    const asked = route.request().postDataJSON() as RoutePlanRequestBody;
    asks.push(asked);
    // Only a loop has a set length to discover, or a line of its own to follow: anything else is a way home.
    const { keepLine, discovery, origin } = asked.request;
    const line = keepLine ?? (discovery === undefined ? NEW_WAY(origin) : LOOP);
    const response = await route.fetch();
    const body = await response.json() as RoutePlanSuccessBody;
    if (!response.ok()) { await route.fulfill({ response }); return; }
    const candidates = body.bundle.candidates.slice(0, 1).map((candidate) => ({ ...candidate, geometry: line, durationSeconds: 3000 }));
    await route.fulfill({ response, json: { ...body, bundle: { ...body.bundle, candidates, selectedRouteId: candidates[0]!.id, roles: { ...body.bundle.roles, "best-ride": candidates[0]!.id, fastest: candidates[0]!.id, "lower-workload": null } } } });
  });
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation(RIDER);
  await page.goto("/?ui=next");
  await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId("next-ride-card").first()).toBeVisible({ timeout: 20_000 });
  return asks;
}

test.describe("new to you", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "ignoreErrors" }); });

  test("nothing is said without a recorded ride", async ({ page }) => {
    await openOnLoop(page);
    await page.getByTestId("next-grip").click();
    await expect(page.getByTestId("next-ride-truth")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("next-new-to-you")).toHaveCount(0);
  });

  test("a ride ridden before gets another way home, with the way out as it was, and one tap back", async ({ page }) => {
    const asks = await openOnLoop(page);
    await record(page, LOOP);
    // Half open and then whole: only then do the details scroll.
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-grip").click();
    const panel = page.getByTestId("next-new-to-you");
    await expect(panel).toContainText("You have ridden all of this before", { timeout: 20_000 });
    await expect(panel).toContainText("Going by your 1 recorded ride");
    const before = asks.length;
    await page.getByTestId("next-look-fresh-home").click();
    await expect(page.getByTestId("next-fresh-home")).toContainText("mi new with another way home", { timeout: 20_000 });
    // The recordings stay on the phone, and the ride on the screen is still the one the rider chose.
    expect(JSON.stringify(asks.slice(before))).not.toContain("rec_seed");
    await expect(page.getByTestId("next-go-back")).toHaveCount(0);
    const take = page.getByTestId("next-take-fresh-home");
    await expect(take).toBeInViewport();
    expect((await take.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const looked = asks.length;
    await take.click();
    await expect.poll(() => asks.length).toBeGreaterThan(looked);
    const taken = asks.at(-1)!.request.keepLine!;
    // Out east as before, home by the west.
    expect(Math.max(...taken.map(({ lon }) => lon))).toBeCloseTo(at(0.08, 0).lon, 3);
    expect(Math.min(...taken.map(({ lon }) => lon))).toBeCloseTo(at(-0.005, 0).lon, 3);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    // The button comes once every road of the new ride was checked, so nothing of it is still on its way.
    await expect(page.getByTestId("next-go-back")).toBeVisible({ timeout: 20_000 });
    const after = asks.length;
    await page.getByTestId("next-go-back").click();
    await expect(page.getByTestId("next-go-back")).toHaveCount(0);
    // The very ride there was comes back, not a new plan of it: ridden before, every mile.
    await page.getByTestId("next-grip").click();
    await expect(page.getByTestId("next-new-to-you")).toContainText("You have ridden all of this before", { timeout: 20_000 });
    expect(asks).toHaveLength(after);
  });

  test("a way home the planner cannot ride after all leaves the ride as it was, and says so", async ({ page }) => {
    const asks = await openOnLoop(page);
    await record(page, LOOP);
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-look-fresh-home").click({ timeout: 20_000 });
    await expect(page.getByTestId("next-take-fresh-home")).toBeVisible({ timeout: 20_000 });
    const looked = asks.length;
    await page.unroute("**/api/route-plan");
    await page.route("**/api/route-plan", async (route) => { asks.push(route.request().postDataJSON() as RoutePlanRequestBody); await route.fulfill({ status: 503, json: {} }); });
    await page.getByTestId("next-take-fresh-home").click();
    await expect.poll(() => asks.length).toBeGreaterThan(looked);
    await expect(page.getByRole("alert").filter({ hasText: "your ride as it was" })).toBeVisible({ timeout: 40_000 });
    await expect(page.getByTestId("start-ride")).toBeEnabled();
    await expect(page.getByTestId("next-go-back")).toHaveCount(0);
  });

  test("a recording somewhere else leaves this ride new, and asks for no other way home", async ({ page }) => {
    await openOnLoop(page);
    await record(page, through(at(2, 2), at(2.1, 2)));
    await page.getByTestId("next-grip").click();
    await expect(page.getByTestId("next-new-to-you")).toContainText("mi are new to you", { timeout: 20_000 });
    await expect(page.getByTestId("next-look-fresh-home")).toHaveCount(0);
  });
});
