import { expect, test, type Page } from "@playwright/test";

import type { RoutePlanRequestBody, RoutePlanSuccessBody } from "../../../src/application/planner/ports/route-plan-contract";
import { fractionOf, plannerMap, settledExtent } from "./map-helpers";

/** The rider's own roads: one never to be ridden again, and one worth riding again. */

const RIDER = { latitude: 40.1385, longitude: -75.4385 };
interface Place { readonly lon: number; readonly lat: number }

/** Ten points a side round these corners, home to home. */
const round = (corners: readonly (readonly [number, number])[]): readonly Place[] => {
  const all = [[0, 0], ...corners, [0, 0]].map(([lon, lat]) => ({ lon: RIDER.longitude + lon!, lat: RIDER.latitude + lat! }));
  return all.slice(1).flatMap((to, at) => Array.from({ length: 10 }, (_, step) => ({ lon: all[at]!.lon + (to.lon - all[at]!.lon) * (step / 10), lat: all[at]!.lat + (to.lat - all[at]!.lat) * (step / 10) }))).concat(all[0]!);
};
/** Home, up River Road, over Mill Road, down Gap Road, home along Ford Road. */
const BY_RIVER = round([[0, 0.03], [0.04, 0.03], [0.04, 0]]);
const RIVER = BY_RIVER.slice(0, 11);
const WITHOUT = round([[-0.04, 0], [-0.04, -0.03], [0, -0.03]]);
const named = (names: readonly string[]) => names.map((roadName, at) => ({ text: `Turn onto ${roadName}`, type: "turn", distanceMeters: 3_000, durationSeconds: 240, geometryIndex: at * 10, roadName }));

async function open(page: Page): Promise<{ readonly asked: RoutePlanRequestBody[] }> {
  const asked: RoutePlanRequestBody[] = [];
  await page.route("**/api/route-plan", async (route) => {
    const body = route.request().postDataJSON() as RoutePlanRequestBody;
    asked.push(body);
    // The fixture's own roads are elsewhere: what is asked about these is answered below.
    const response = await route.fetch({ postData: JSON.stringify({ ...body, request: { ...body.request, avoidPolygons: [], roadSpans: [] } }) });
    const answer = await response.json() as RoutePlanSuccessBody;
    // A router stays out of what it is told to stay out of.
    const shut = body.request.avoidPolygons.some((ring) => RIVER.slice(1, 10).some((point) => Math.abs(point.lon - ring[0]!.lon) < 0.002 && Math.abs(point.lat - ring[0]!.lat) < 0.003));
    const candidates = answer.bundle.candidates.map((candidate, at) => (at > 0 ? candidate : {
      ...candidate, geometry: shut ? WITHOUT : BY_RIVER, instructions: named(shut ? ["Hill Road", "Church Road", "Creek Road", "Lake Road"] : ["River Road", "Mill Road", "Gap Road", "Ford Road"]),
    }));
    await route.fulfill({ response, json: { ...answer, bundle: { ...answer.bundle, candidates } } });
  });
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation(RIDER);
  await page.goto("/");
  await settled(page);
  return { asked };
}

async function settled(page: Page): Promise<void> {
  await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
}

async function holdAt(page: Page, at: Place): Promise<void> {
  // The opening fit has to come to rest before a deliberate hold.
  await page.waitForTimeout(750);
  const { x, y } = fractionOf(await settledExtent(page, 8), at);
  const box = (await plannerMap(page).boundingBox())!;
  await plannerMap(page).click({ button: "right", position: { x: x * box.width, y: y * box.height } });
}

const marks = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("og-marked-roads") ?? "[]") as { readonly mark: string; readonly name: string | null }[]);

test.describe("the rider's own roads", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  // The second answer may still be on its way when a test is done.
  test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

  test("a road held on the map is never ridden again, and one tap takes that back", async ({ page }) => {
    const { asked } = await open(page);
    expect(asked[0]!.request.avoidPolygons).toEqual([]);
    await holdAt(page, RIVER[5]!);
    await expect(page.getByTestId("map-point-menu").getByRole("button", { name: "Save River Rd" })).toBeVisible();
    const before = asked.length;
    await page.getByTestId("map-point-menu").getByRole("button", { name: "Never ride River Rd again" }).click();
    await expect.poll(() => asked.length).toBeGreaterThan(before);
    expect(asked.at(-1)!.request.avoidPolygons.length).toBeGreaterThan(3);
    // The same loops, less one road: not a wish for others.
    expect(asked.at(-1)!.request.discovery).toEqual(asked[0]!.request.discovery);
    await settled(page);
    const told = page.getByTestId("next-road-told");
    await expect(told).toContainText("River Rd is off your rides");
    await expect(page.getByTestId("next-never-warning")).toHaveCount(0);
    await page.getByTestId("next-grip").click();
    await expect(page.getByTestId("next-never-off")).toHaveText("Stays off River Rd");
    await expect(page.getByTestId("next-road").first()).toContainText(/Hill Rd|Church Rd|Creek Rd|Lake Rd/);
    await page.keyboard.press("Escape");
    // Nothing is planned again to go back: the first ride is still there.
    const planned = asked.length;
    const undo = told.getByRole("button", { name: "Undo" });
    expect((await undo.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await undo.click();
    await expect(told).toHaveCount(0);
    expect(await marks(page)).toEqual([]);
    await page.getByTestId("next-grip").click();
    await expect(page.getByRole("button", { name: "Never ride River Rd again" })).toHaveAttribute("aria-pressed", "false");
    expect(asked).toHaveLength(planned);
  });

  test("a spot beside the ride is stayed away from without changing the ride", async ({ page }) => {
    const { asked } = await open(page);
    const before = asked.length;
    await holdAt(page, { lon: RIDER.longitude + 0.02, lat: RIDER.latitude + 0.015 });
    await page.getByTestId("map-point-menu").getByRole("button", { name: "Stay away from this spot" }).click();
    await expect(page.getByTestId("next-road-told")).toContainText("New rides stay off that spot");
    expect((await marks(page)).map(({ mark, name }) => [mark, name])).toEqual([["never", null]]);
    expect(asked).toHaveLength(before);
    // The next question carries it.
    await page.getByTestId("next-other").click();
    await expect.poll(() => asked.at(-1)!.request.avoidPolygons.length).toBe(1);
  });

  test("a saved road is one tap from loops along it, and Settings can forget it", async ({ page }) => {
    await page.route("**/api/map-layers?*", async (route) => {
      const [west, south, east, north] = new URL(route.request().url()).searchParams.get("bbox")!.split(",").map(Number) as [number, number, number, number];
      const [lon, lat, reach] = [west + (east - west) * 0.7, south + (north - south) * 0.6, (east - west) * 0.03];
      await route.fulfill({ json: { features: [{ id: "swamp", layerId: "great-roads", name: "Swamp Creek Road", detail: "Twisty · 4.1 mi", weight: 1000,
        geometry: { type: "LineString", coordinates: [[lon - reach, lat], [lon, lat + reach / 3], [lon + reach, lat]] } }], unavailable: [] } });
    });
    const { asked } = await open(page);
    await page.getByTestId("next-grip").click();
    const star = page.getByRole("button", { name: "Save River Rd" });
    await star.scrollIntoViewIfNeeded();
    expect((await star.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await star.click();
    await expect(star).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("next-road-told")).toContainText("River Rd saved");
    // Where to? stands in the top bar, which comes back with the sheet down: a tap or two on the handle.
    await expect(async () => {
      if (await page.getByTestId("next-planner").getAttribute("data-sheet") !== "low") await page.getByTestId("next-grip").click();
      await expect(page.getByTestId("next-planner")).toHaveAttribute("data-sheet", "low", { timeout: 500 });
    }).toPass({ timeout: 10_000 });
    await page.getByTestId("next-where-open").click();
    const saved = page.getByTestId("next-saved-roads").getByRole("button", { name: /^Find loops along River Rd/ });
    await expect(saved).toBeVisible();
    // Good roads near the rider stand under the saved ones, not on them (seen on the first real list).
    const near = page.getByTestId("next-good-roads");
    await expect(near).toBeVisible();
    const box = (await page.getByTestId("next-saved-roads").boundingBox())!;
    expect((await near.boundingBox())!.y).toBeGreaterThanOrEqual(box.y + box.height);
    await saved.click();
    await expect(page.getByTestId("next-where")).toHaveCount(0);
    await expect.poll(() => (asked.at(-1)!.request.roadSpans ?? []).map(({ mode, direction }) => [mode, direction])).toEqual([["must", "either"]]);
    await settled(page);
    await expect(page.locator(".og-next__keep[data-kept]")).toContainText("River Rd");

    await page.goto("/settings");
    const row = page.getByTestId("settings-marked-road");
    await expect(row).toContainText("River Rd");
    await row.getByRole("button", { name: "Remove River Rd" }).click();
    await expect(row).toHaveCount(0);
    expect(await marks(page)).toEqual([]);
  });
});
