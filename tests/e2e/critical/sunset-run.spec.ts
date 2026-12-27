import { expect, test } from "@playwright/test";

import { expectDrawnScene, plannerMap } from "./map-helpers";
import { searchHydrated } from "./search-helpers";

/** Tuesday 15 December 2026, 1 pm in Pennsylvania. */
const NOW = new Date("2026-12-15T13:00:00-05:00");
const RIDER = { latitude: 40.8757, longitude: -75.7324 };

// The server measures the overlooks from the terrain; the browser test pins one answer:
// a rim 20 mi north that looks into tonight's sunset, and a happy hour 6 mi beyond it.
const SUNSET = {
  status: "ok",
  kind: "sunset",
  sky: { atUtc: "2026-12-15T21:44:00Z", forecast: "Partly Cloudy" },
  places: [{
    place: { id: "osm:n1", name: "Bake Oven Knob", label: "Bake Oven Knob", context: "Overlook", provider: "places", coordinate: { lat: RIDER.latitude + 20 / 69.05, lon: RIDER.longitude } },
    sunset: { lastSunUtc: "2026-12-15T21:41:00Z", sunsetUtc: "2026-12-15T21:44:00Z", azimuth: 239, ridgeMinutes: 0, evidence: "terrain", valleyMeters: 180 },
  }],
};
const HAPPY = {
  status: "ok",
  kind: "happy-hour",
  places: [{
    place: { id: "hh:1", name: "Bube's Brewery", label: "Bube's Brewery", context: "", provider: "places", coordinate: { lat: RIDER.latitude + 26 / 69.05, lon: RIDER.longitude } },
    specials: ["$5 drafts"],
    fromUtc: "2026-12-15T21:00:00Z",
    untilUtc: "2026-12-16T00:00:00Z",
  }],
};

// The rider's own clock reads the times: pin the browser to Pennsylvania (CI runs in UTC).
test.use({ timezoneId: "America/New_York", viewport: { width: 390, height: 844 }, hasTouch: true, geolocation: RIDER, permissions: ["geolocation"] });

test("Ride out for a sunset: when to leave, the sky, and a happy hour after", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.route("**/api/places/runs?kind=sunset*", (route) => route.fulfill({ json: SUNSET }));
  await page.route("**/api/places/runs?kind=happy-hour*", (route) => route.fulfill({ json: HAPPY }));
  await page.goto("/?edit");
  await expect(plannerMap(page)).toHaveAttribute("data-map-load", "ready", { timeout: 30_000 });
  await searchHydrated(page);
  await page.getByTestId("top-place-search").click();
  await page.getByTestId("food-run-toggle").click();
  await page.getByTestId("food-run-sunset").click();

  const results = page.getByTestId("category-results");
  await expect(results.locator("h2")).toHaveText("Sunset overlooks");
  await expect(page.getByTestId("run-lead")).toHaveText("Sky at sunset (4:44 pm) near you: Partly Cloudy.");
  const row = page.getByTestId("category-result").first();
  await expect(row).toContainText("Bake Oven Knob");
  await expect(row).toContainText("Leave by 3:32 · last sun 4:41 pm");
  await expect(row).toContainText("The land drops 590 ft to the southwest");
  await expect(row.getByTestId("stop-then")).toHaveText("Then happy hour at Bube's Brewery, 6 mi on, till 7 pm");
  await expect(page.getByTestId("best-stop")).toBeVisible();

  // Directions plans the ride to arrive by 4:21, 20 minutes before the last sun:
  // the route's own time says when to leave, not now (1 pm).
  await row.locator("xpath=..").getByTestId("category-result-directions").click();
  await expect(page.getByTestId("status-line")).toHaveText("Ride ready.", { timeout: 30_000 });
  await expect(page.getByTestId("route-summary")).toContainText(/Leave [2-4]:\d\d PM/);
  await expect(page.getByRole("button", { name: /^Arrive 4:21 PM/ })).toBeVisible();
});

test("a sunset asked for before the phone knows where it is waits for that, and never answers for the middle of the map", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(({ latitude, longitude }) => {
    const late = (ok: PositionCallback) => window.setTimeout(() => ok({
      timestamp: Date.now(), coords: { latitude, longitude, accuracy: 5, altitude: null, altitudeAccuracy: null, heading: null, speed: null },
    } as GeolocationPosition), 6_000);
    Object.defineProperty(Navigator.prototype, "geolocation", { configurable: true, get: () => ({
      watchPosition: late, getCurrentPosition: (ok: PositionCallback) => { late(ok); }, clearWatch: (id: number) => window.clearTimeout(id),
    }) });
  }, RIDER);
  const asked: string[] = [];
  await page.route("**/api/places/runs?*", (route) => { asked.push(route.request().url()); return route.fulfill({ json: route.request().url().includes("kind=sunset") ? SUNSET : HAPPY }); });
  await page.goto("/?edit");
  await searchHydrated(page);
  await page.getByTestId("top-place-search").click();
  await page.getByTestId("food-run-toggle").click();
  await page.getByTestId("food-run-sunset").click();
  await expect(page.getByTestId("category-result").first()).toContainText("Bake Oven Knob", { timeout: 20_000 });
  expect(asked.every((url) => url.includes(`lat=${RIDER.latitude}`))).toBe(true);
});

test("A grey sunset offers the clearer one this week, a tap away", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  const grey = { atUtc: "2026-12-15T21:44:00Z", forecast: "Rain Showers Likely", precipChance: 70 };
  const outlook = [
    { nth: 0, ...grey },
    { nth: 1, atUtc: "2026-12-16T21:44:00Z", forecast: "Cloudy" },
    { nth: 2, atUtc: "2026-12-17T21:45:00Z", forecast: "Mostly Sunny", precipChance: 5, temperatureF: 48 },
  ];
  const thursday = {
    ...SUNSET,
    nth: 2,
    sky: outlook[2],
    outlook,
    places: [{ ...SUNSET.places[0]!, sunset: { ...SUNSET.places[0]!.sunset, lastSunUtc: "2026-12-17T21:42:00Z", sunsetUtc: "2026-12-17T21:45:00Z" } }],
  };
  const asked: string[] = [];
  await page.route("**/api/places/runs?kind=sunset*", (route) => {
    asked.push(route.request().url());
    return route.fulfill({ json: route.request().url().includes("nth=2") ? thursday : { ...SUNSET, nth: 0, sky: grey, outlook } });
  });
  await page.route("**/api/places/runs?kind=happy-hour*", (route) => route.fulfill({ json: HAPPY }));
  await page.goto("/?edit");
  await expect(plannerMap(page)).toHaveAttribute("data-map-load", "ready", { timeout: 30_000 });
  await searchHydrated(page);
  await page.getByTestId("top-place-search").click();
  await page.getByTestId("food-run-toggle").click();
  await page.getByTestId("food-run-sunset").click();

  await expect(page.getByTestId("run-lead")).toHaveText(
    "Sky at sunset (4:44 pm) near you: Rain Showers Likely, 70% chance of rain. The sun may not show. Thursday looks clearer: Mostly Sunny, 48°F.",
  );
  await page.getByTestId("run-lead-action").filter({ hasText: "Plan for Thursday's sunset" }).click();
  await expect(page.getByTestId("run-lead")).toHaveText("Sky at sunset (Thu 4:45 pm) near you: Mostly Sunny.");
  await expect(page.getByTestId("category-result").first()).toContainText("Thu: leave by 3:33 · last sun 4:42 pm");
  // Thursday's sunset is not tonight's happy hour.
  await expect(page.getByTestId("stop-then")).toHaveCount(0);
  await expect(page.getByTestId("run-lead-action")).toHaveCount(0);
  expect(asked.some((url) => url.includes("nth=2"))).toBe(true);
});

test("Make an evening of it: the overlook by the settle time, the show, then the happy hour", async ({ page }) => {
  test.setTimeout(60_000);
  await page.clock.setFixedTime(NOW);
  await page.route("**/api/places/runs?kind=sunset*", (route) => route.fulfill({ json: SUNSET }));
  await page.route("**/api/places/runs?kind=happy-hour*", (route) => route.fulfill({ json: HAPPY }));
  await page.goto("/?edit");
  await expect(plannerMap(page)).toHaveAttribute("data-map-load", "ready", { timeout: 30_000 });
  await searchHydrated(page);
  await page.getByTestId("top-place-search").click();
  await page.getByTestId("food-run-toggle").click();
  await page.getByTestId("food-run-sunset").click();

  const evening = page.getByTestId("stop-evening");
  await expect(evening).toHaveText("Make an evening of it");
  await expect(evening).toHaveAccessibleName("Make an evening of it: Bake Oven Knob, then Bube's Brewery");
  await evening.click();
  // One ride: here, the overlook, then the bar.
  await expect(page.getByRole("button", { name: "Edit ride: from your location to Bube's Brewery" })).toBeVisible({ timeout: 30_000 });
  await expectDrawnScene(page, { points: "3" });
  // The fixture's short line never passes the overlook, so it cannot say when to leave for it:
  // the ride leaves now (1 pm), and the half hour at the overlook is still on the clock.
  await expect(page.getByTestId("route-summary")).toContainText(/Arrive 1:3\d PM/);
});
