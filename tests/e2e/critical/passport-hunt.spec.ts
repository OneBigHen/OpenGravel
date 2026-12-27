import { expect, test } from "@playwright/test";

import { expectDrawnScene } from "./map-helpers";
import { clickInRideSheet, openRideSheet } from "./ride-focus-helpers";
import { chooseUnplannedRide } from "./search-helpers";

/**
 * Passport hunt: "Plan a loop through the closest few".
 *
 * A rider records a short ride (emulated GPS, as `record.spec.ts` does), so the
 * Passport knows where they ride from. The places endpoint is answered with
 * three covered bridges a few miles around that start, one far away and a
 * waterfall. Covered bridges then offers one loop through the three close ones
 * in riding order, from where that ride started (or the rider's saved Home),
 * and the button opens the planner on that loop: Loop shape, that start, and
 * the bridges as stops.
 */

const HOME = { longitude: -75.44, latitude: 40.14 };
const MILE_LAT = 1 / 69.09;
const MILE_LON = 1 / (69.09 * Math.cos((HOME.latitude * Math.PI) / 180));
const at = (north: number, east: number) => ({ lon: HOME.longitude + east * MILE_LON, lat: HOME.latitude + north * MILE_LAT });

const PLACES = [
  { id: "osm:way/1", name: "Sheards Mill Covered Bridge", collection: "covered-bridges", ...at(4, 0) },
  { id: "osm:way/2", name: "Knecht's Covered Bridge", collection: "covered-bridges", ...at(3, 4) },
  { id: "osm:way/3", name: "Mood's Covered Bridge", collection: "covered-bridges", ...at(-1, 5) },
  { id: "osm:way/4", name: "Far Away Covered Bridge", collection: "covered-bridges", ...at(60, 0) },
  { id: "osm:node/5", name: "Ringing Rocks Falls", collection: "waterfalls", ...at(2, 2) },
];

test("a Passport collection opens as one loop through its closest places", async ({ page, context }) => {
  test.setTimeout(120_000);
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ ...HOME, accuracy: 5 });
  await page.route("**/api/passport/places", (route) => route.fulfill({ json: { status: "ok", places: PLACES } }));

  // A short recorded ride heading east from home: the Passport's "where you ride from".
  await page.goto("/?edit");
  await chooseUnplannedRide(page, "record-a-ride");
  await expect(page.getByTestId("ride-activity")).toHaveText("Recording");
  for (let index = 1; index <= 8; index += 1) {
    await context.setGeolocation({ longitude: HOME.longitude + index * 0.0015, latitude: HOME.latitude, accuracy: 5 });
    await page.waitForTimeout(150);
  }
  await openRideSheet(page);
  await expect.poll(async () => Number.parseFloat(await page.getByTestId("recording-distance").innerText()) || 0).toBeGreaterThan(0);
  await clickInRideSheet(page, "ride-stop", "ride-stop-confirm");
  await page.getByTestId("ride-finish").click();
  await expect(page.getByTestId("ride-card")).toBeVisible();

  // A saved Home is where the hunt starts and is measured from.
  await page.evaluate((home) => localStorage.setItem("opengravel.vnext.home-location.v1", JSON.stringify(home)), at(20, 0));
  await page.goto("/rides/passport");
  await page.getByRole("button", { name: /Covered bridges/ }).click();
  await expect(page.getByTestId("passport-hunt-line")).toHaveText(/\. From Home and back\.$/);
  // Without one, it is where the last ride started.
  await page.evaluate(() => localStorage.removeItem("opengravel.vnext.home-location.v1"));
  await page.goto("/rides/passport");
  await page.getByRole("button", { name: /Covered bridges/ }).click();

  // The three close bridges, never the far one, round the loop the short way.
  const line = page.getByTestId("passport-hunt-line");
  await expect(line).toHaveText(
    /^All within 6 mi, in this order: (Sheards Mill Covered Bridge, Knecht's Covered Bridge and Mood's Covered Bridge|Mood's Covered Bridge, Knecht's Covered Bridge and Sheards Mill Covered Bridge)\. From where your last ride started and back\.$/,
  );
  const hunt = page.getByTestId("passport-hunt");
  // Mood's is the farthest, about 5.1 mi out: "All within 6 mi".
  await expect(hunt).toHaveText("Plan a loop through all 3");
  const order = (await line.innerText()).split("in this order: ")[1]!.split(". From")[0]!.split(/, | and /);

  await hunt.click();
  await expect(page).toHaveURL(/\/$/);
  // The planner holds the loop: Loop shape, its title, the three bridges as
  // stops in the Passport line's order (named where a ride time would be), and
  // on the map the start (where the last ride started) and the three stops. The router fixture cannot route through stops, so the routed line
  // itself is proven on the real router, not here.
  await expect(page.getByTestId("next-planner")).toBeVisible();
  await page.goto("/?edit");
  await expect(page.getByTestId("ride-shape-loop")).toBeChecked();
  await expect(page.getByText("Covered bridges loop").first()).toBeVisible();
  await expect(page.getByTestId("loop-stops")).toHaveText(`Through 3 stops${order.join(" · ")}`);
  await expect(page.getByTestId("loop-time")).toHaveCount(0);
  await expect(page.getByText("Last ride's start").first()).toBeVisible();
  await expectDrawnScene(page, { points: "4" });
});
