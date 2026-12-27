import { expect, test } from "@playwright/test";

import { plannerMap } from "./map-helpers";
import { searchHydrated } from "./search-helpers";

/** Tuesday 15 December 2026, 8 pm in Pennsylvania: planning tomorrow's sunrise. */
const NOW = new Date("2026-12-15T20:00:00-05:00");
const RIDER = { latitude: 40.8757, longitude: -75.7324 };
const OVERLOOK = { lat: RIDER.latitude + 20 / 69.05, lon: RIDER.longitude };

// The server measures the overlooks from the terrain; the browser test pins one answer:
// a rim 20 mi north that looks into tomorrow's sunrise, and a diner 5 mi beyond it.
const SUNRISE = {
  status: "ok",
  kind: "sunrise",
  sky: { atUtc: "2026-12-16T12:20:00Z", forecast: "Mostly Clear", precipChance: 5 },
  places: [{
    place: { id: "osm:n1", name: "Bake Oven Knob", label: "Bake Oven Knob", context: "Overlook", provider: "places", coordinate: OVERLOOK },
    sunrise: {
      firstSunUtc: "2026-12-16T12:24:00Z", sunriseUtc: "2026-12-16T12:20:00Z", dawnUtc: "2026-12-16T11:50:00Z",
      azimuth: 120, ridgeMinutes: 4, evidence: "terrain", valleyMeters: 180,
    },
  }],
};
const DINERS = {
  status: "ok",
  kind: "diner",
  places: [{
    place: {
      id: "tt:1", name: "Red Plate Diner", label: "Red Plate Diner", context: "", provider: "tomtom",
      coordinate: { lat: OVERLOOK.lat + 5 / 69.05, lon: OVERLOOK.lon },
      hours: { zone: "America/New_York", ranges: [["2026-12-16T06:00", "2026-12-16T14:00"]] },
    },
  }],
};

// The rider's own clock reads the times: pin the browser to Pennsylvania (CI runs in UTC).
test.use({ timezoneId: "America/New_York", viewport: { width: 390, height: 844 }, hasTouch: true, geolocation: RIDER, permissions: ["geolocation"] });

test("Ride out for a sunrise: when to leave, the dark ride there, and breakfast after", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.route("**/api/places/runs?kind=sunrise*", (route) => route.fulfill({ json: SUNRISE }));
  await page.route("**/api/places/runs?kind=diner*", (route) => route.fulfill({ json: DINERS }));
  await page.goto("/?edit");
  await expect(plannerMap(page)).toHaveAttribute("data-map-load", "ready", { timeout: 30_000 });
  await searchHydrated(page);
  await page.getByTestId("top-place-search").click();
  await page.getByTestId("food-run-toggle").click();
  await page.getByTestId("food-run-sunrise").click();

  const results = page.getByTestId("category-results");
  await expect(results.locator("h2")).toHaveText("Sunrise overlooks");
  await expect(page.getByTestId("run-lead")).toHaveText(
    "Sky at sunrise (tomorrow 7:20 am) near you: Mostly Clear. First light 6:50 am: the ride there starts in the dark, and deer are out at dawn.",
  );
  const row = page.getByTestId("category-result").first();
  await expect(row).toContainText("Bake Oven Knob");
  await expect(row).toContainText("Tomorrow: leave by 6:15 · first sun 7:24 am");
  await expect(row).toContainText("The land drops 590 ft to the southeast · a far ridge holds the sun back 4 min");
  await expect(row.getByTestId("stop-then")).toHaveText("Then breakfast at Red Plate Diner, 5 mi on, open from 6 am");

  // Directions plans the ride to arrive by 7:04 tomorrow, 20 minutes before the first sun:
  // the route's own time says when to leave, not now (8 pm).
  await row.locator("xpath=..").getByTestId("category-result-directions").click();
  await expect(page.getByTestId("status-line")).toHaveText("Ride ready.", { timeout: 30_000 });
  await expect(page.getByTestId("route-summary")).toContainText(/Leave [5-7]:\d\d AM/);
  await expect(page.getByRole("button", { name: /^Arrive 7:04 AM · before sunrise/ })).toBeVisible();
});
