import { expect, test } from "@playwright/test";

import { plannerMap } from "./map-helpers";
import { directionsTo } from "./search-helpers";

const HOUR = 3_600_000;
/** Friday 12 June 2026, 8 am in Pennsylvania: the planned ride leaves now. */
const NOW = new Date("2026-06-12T08:00:00-04:00");
const SAT_10 = Date.parse("2026-06-13T10:00:00-04:00");

function candidate(departureMs: number, extra: Record<string, unknown> = {}) {
  return { departureMs, rainPct: 5, feelsF: 58, warmestF: 66, windMph: 7, glareSeconds: 0, wet: false, score: 2, ...extra };
}

// The server scores three days of live forecast; the browser test pins one answer: Friday is wet,
// Saturday 10 am – 1 pm is the best time, best of all at 11 am.
const ANSWER = {
  speedMph: 45,
  answer: {
    status: "ok",
    best: { fromMs: SAT_10, toMs: SAT_10 + 3 * HOUR, best: candidate(SAT_10 + HOUR) },
    other: null,
    candidates: [candidate(NOW.getTime(), { rainPct: 70, wet: true, score: 90 }), candidate(SAT_10), candidate(SAT_10 + HOUR)],
  },
};

// The rider's own clock reads the window: pin the browser to Pennsylvania (CI runs in UTC).
test.use({ timezoneId: "America/New_York" });

test("names the best time to ride, and one tap leaves then", async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.route("**/api/weather/ride-window", (route) => route.fulfill({ json: ANSWER }));
  await page.goto("/?edit");
  await expect(plannerMap(page)).toHaveAttribute("data-map-load", "ready", { timeout: 30_000 });
  await directionsTo(page);
  await expect(page.getByTestId("status-line")).toHaveText("Ride ready.", { timeout: 30_000 });

  // Leaving now rides into rain: the better time is out of the fold, with a way to take it.
  const line = page.getByTestId("best-time").first();
  await expect(line).toBeVisible();
  await expect(line).toHaveAttribute("data-prominent", "true");
  await expect(line).toContainText("Best time to ride: tomorrow 10 am – 1 pm");
  await expect(line).toContainText("dry · feels 58°F at 45 mph · light wind · no low sun in your eyes");
  await line.getByTestId("best-time-leave").click();

  // The ride now leaves Saturday 11 am: the line goes quiet and says so inside the conditions.
  await expect(page.locator("[data-testid='best-time'][data-prominent]")).toHaveCount(0);
  await page.getByTestId("ride-conditions").first().click();
  await expect(page.getByTestId("best-time").first()).toContainText("Leaving at the best time");
  await expect(page.getByTestId("best-time-leave")).toHaveCount(0);
});
