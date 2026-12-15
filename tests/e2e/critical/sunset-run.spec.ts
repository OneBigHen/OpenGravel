import { expect, test } from "@playwright/test";

import { plannerMap } from "./map-helpers";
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
  await page.goto("/");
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
