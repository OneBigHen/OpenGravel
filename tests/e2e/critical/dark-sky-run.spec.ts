import { expect, test } from "@playwright/test";

import { plannerMap } from "./map-helpers";
import { searchHydrated } from "./search-helpers";

/** Tuesday 15 December 2026, 1 pm in Pennsylvania. */
const NOW = new Date("2026-12-15T13:00:00-05:00");
const RIDER = { latitude: 40.0379, longitude: -76.3055 };

// The server estimates the darkness from the towns and works out the moon; the browser test pins one answer:
// a dark overlook 45 mi north, tonight moonlit till 12:10 am and clear, Friday clear and dark from dusk.
const night = (nth: number, from: string, moon: { name: string; percent: number }, forecast: string, temperatureF: number) => ({
  nth,
  duskUtc: new Date(Date.parse("2026-12-15T23:21:00Z") + nth * 86_400_000).toISOString(),
  dawnUtc: new Date(Date.parse("2026-12-16T10:45:00Z") + nth * 86_400_000).toISOString(),
  darkFromUtc: from,
  darkToUtc: new Date(Date.parse("2026-12-16T10:45:00Z") + nth * 86_400_000).toISOString(),
  moon, moonRiseUtc: null, moonSetUtc: null,
  sky: { atUtc: from, forecast, temperatureF },
});
const STARS = {
  status: "ok",
  kind: "dark-sky",
  nth: 0,
  places: [{
    place: { id: "osm:dark", name: "Black Knob", label: "Black Knob", context: "Overlook", provider: "places", coordinate: { lat: RIDER.latitude + 45 / 69.05, lon: RIDER.longitude } },
    dark: { sqm: 21.6, words: "Truly dark sky" },
  }, {
    place: { id: "osm:glow", name: "Glowy Ridge", label: "Glowy Ridge", context: "Overlook", provider: "places", coordinate: { lat: RIDER.latitude + 20 / 69.05, lon: RIDER.longitude } },
    dark: { sqm: 20.5, words: "Fairly dark sky", glowFrom: { name: "Reading", bearing: 95 } },
  }],
  nights: [
    night(0, "2026-12-16T05:10:00Z", { name: "first quarter", percent: 51 }, "Mostly Cloudy", 34),
    night(3, "2026-12-18T23:21:00Z", { name: "waxing gibbous", percent: 80 }, "Clear", 38),
  ],
};

test.use({ timezoneId: "America/New_York", viewport: { width: 390, height: 844 }, hasTouch: true, geolocation: RIDER, permissions: ["geolocation"] });

test("Ride out for the stars: the moon, the sky, and the darkest overlook a ride away", async ({ page }) => {
  test.setTimeout(60_000);
  await page.clock.setFixedTime(NOW);
  await page.route("**/api/places/runs?kind=dark-sky*", (route) => route.fulfill({ json: STARS }));
  await page.goto("/?edit");
  await expect(plannerMap(page)).toHaveAttribute("data-map-load", "ready", { timeout: 30_000 });
  await searchHydrated(page);
  await page.getByTestId("top-place-search").click();
  await page.getByTestId("food-run-toggle").click();
  await page.getByTestId("food-run-dark-sky").click();

  const results = page.getByTestId("category-results");
  await expect(results.locator("h2")).toHaveText("Dark-sky overlooks");
  await expect(page.getByTestId("run-lead")).toHaveText(
    "Tonight: first quarter, 51% lit till it sets at 12:10 am, then dark till 5:45 am. Sky then: Mostly Cloudy, 34°F. Clouds may hide the stars."
    + " Darkness is estimated from nearby towns. Friday night looks better: waxing gibbous, Clear, 38°F.",
  );
  const rows = page.getByTestId("category-result");
  await expect(rows.first()).toContainText("Black Knob");
  await expect(rows.first()).toContainText("Leave by 10:21 pm · moon down 12:10 am");
  await expect(rows.first()).toContainText("Truly dark sky");
  await expect(rows.nth(1)).toContainText("Fairly dark sky · a glow low to the east, from Reading");
  await expect(page.getByTestId("run-lead-action")).toHaveText("Plan for friday night");
});
