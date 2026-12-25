import { expect, test, type Page } from "@playwright/test";

import type { RoutePlanRequestBody, RoutePlanSuccessBody } from "../../../src/application/planner/ports/route-plan-contract";

/** The same loop the other way round: offered when the sky is better that way, and one tap to ride it. */

const RIDER = { latitude: 40.1385, longitude: -75.4385 };
interface Place { readonly lon: number; readonly lat: number }

/** A round ride of about 9 miles from the rider: north, east, south and home. The fixture's own goes out and back on one road. */
const CORNERS: readonly Place[] = [[0, 0], [0, 0.03], [0.04, 0.03], [0.04, 0], [0, 0]].map(([lon, lat]) => ({ lon: RIDER.longitude + lon!, lat: RIDER.latitude + lat! }));
const ROUND: readonly Place[] = CORNERS.slice(1).flatMap((to, at) => Array.from({ length: 10 }, (_, step) => ({ lon: CORNERS[at]!.lon + (to.lon - CORNERS[at]!.lon) * (step / 10), lat: CORNERS[at]!.lat + (to.lat - CORNERS[at]!.lat) * (step / 10) }))).concat(CORNERS[4]!);
const setsOffNorth = (line: readonly Place[]): boolean => line[1]!.lat > line[0]!.lat;

async function openWith(page: Page, { rain, turns = true, unanswered = false }: { readonly rain: readonly [forward: number, back: number]; readonly turns?: boolean; readonly unanswered?: boolean }) {
  const kept: RoutePlanRequestBody[] = [];
  await page.route("**/api/route-plan", async (route) => {
    const asked = route.request().postDataJSON() as RoutePlanRequestBody;
    const response = await route.fetch();
    const body = await response.json() as RoutePlanSuccessBody;
    const line = asked.request.keepLine;
    if (line !== undefined) kept.push(asked);
    // A router follows the line it is given, where the roads let it.
    const candidates = body.bundle.candidates.map((candidate, at) => (at > 0 ? candidate : { ...candidate, geometry: line === undefined || !turns ? ROUND : line,
      warnings: line !== undefined && unanswered ? [...candidate.warnings, { id: "ride:not-kept", code: "kept-line-unanswered", severity: "warning" as const, message: "Another ride." }] : candidate.warnings }));
    await route.fulfill({ response, json: { ...body, bundle: { ...body.bundle, candidates } } });
  });
  await page.route("**/api/weather/route", (route) => {
    const { line, departureTime, durationSeconds, samples } = route.request().postDataJSON() as { line: readonly Place[]; departureTime: string; durationSeconds: number; samples: number };
    const chance = rain[setsOffNorth(line) ? 0 : 1];
    return route.fulfill({ json: { report: { source: "nws", headline: "Test sky", forecastAvailable: true, samples: Array.from({ length: samples }, (_, at) => ({
      coordinate: line[0], alongMeters: at, mile: at, elapsedSeconds: at, eta: new Date(Date.parse(departureTime) + (at / Math.max(1, samples - 1)) * durationSeconds * 1000).toISOString(),
      tempF: 60, windMph: 5, shortForecast: "Cloudy", rainChancePct: at === 0 ? 0 : chance,
    })) } } });
  });
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation(RIDER);
  await page.goto("/?ui=next");
  await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId("next-ride-card").first()).toBeVisible({ timeout: 20_000 });
  return { kept };
}

test.describe("ride it the other way", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("rain this way and less of it the other is said by itself, and one tap turns the ride round", async ({ page }) => {
    const { kept } = await openWith(page, { rain: [70, 10] });
    await page.getByTestId("next-grip").click();
    const way = page.getByTestId("next-other-way");
    await expect(way).toContainText("Less rain the other way", { timeout: 20_000 });
    await expect(way).toContainText("Rain up to 10%, not 70%");
    // Checked on the roads first, along this ride's own line turned round.
    expect(kept).toHaveLength(1);
    await way.scrollIntoViewIfNeeded();
    const turn = page.getByTestId("next-turn-round");
    expect((await turn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await turn.click();
    await expect.poll(() => kept.length).toBeGreaterThan(1);
    expect(setsOffNorth(kept[0]!.request.keepLine!)).toBe(false);
    expect(setsOffNorth(kept.at(-1)!.request.keepLine!)).toBe(false);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    // Turned round it is the better way, so nothing is offered any more; it can still be asked for.
    await page.getByTestId("next-grip").click();
    await expect(page.getByTestId("next-other-way")).toHaveText("Ride it the other way");
    // One tap, and the first way round is back with its rain, without a new plan of it.
    const planned = kept.length;
    await page.getByTestId("next-go-back").click();
    await expect(page.getByTestId("next-go-back")).toHaveCount(0);
    await page.getByTestId("next-grip").click();
    await expect(page.getByTestId("next-other-way")).toContainText("Less rain the other way", { timeout: 20_000 });
    // What the offer asks quietly is the way round it offers, never the ride itself again.
    expect(kept.slice(planned).every(({ request }) => !setsOffNorth(request.keepLine!))).toBe(true);
  });

  test("a dry ride asks for nothing until the rider does", async ({ page }) => {
    const { kept } = await openWith(page, { rain: [10, 10] });
    await page.getByTestId("next-grip").click();
    await expect(page.getByTestId("ride-verdict")).toBeVisible({ timeout: 20_000 });
    const way = page.getByTestId("next-other-way");
    await expect(way).toHaveText("Ride it the other way");
    expect(kept).toHaveLength(0);
    await way.click();
    await expect(way).toContainText("Much the same sky either way", { timeout: 20_000 });
    await expect(way).toContainText("Rain up to 10% either way");
  });

  test("no answer about the ride is told as that, never as a road that only goes one way", async ({ page }) => {
    await openWith(page, { rain: [10, 10], turns: false, unanswered: true });
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-other-way").click();
    await expect(page.getByTestId("next-other-way")).toContainText("could not be checked", { timeout: 20_000 });
    await expect(page.getByTestId("next-other-way").getByRole("button", { name: "Try again" })).toBeVisible();
  });

  test("roads that only go one way are said to, and nothing is offered", async ({ page }) => {
    await openWith(page, { rain: [10, 10], turns: false });
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-other-way").click();
    await expect(page.getByTestId("next-other-way")).toContainText("It only goes this way", { timeout: 20_000 });
    await expect(page.getByTestId("next-turn-round")).toHaveCount(0);
  });
});
