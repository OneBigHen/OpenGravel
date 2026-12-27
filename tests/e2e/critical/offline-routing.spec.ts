import { expect, test, type Page } from "../lasting";

import {
  placeEndpoint,
  plannerMap,
  pressPlan,
  settledExtent,
  type Coordinate,
} from "./map-helpers";

/**
 * Lane A1's proof: with the route planner unreachable, a ride inside a
 * downloaded offline area is planned on the device from that area's road
 * graph, and says so. The server serves `tests/fixtures/offline-regions`
 * (`OGV_OFFLINE_REGION_ROOT` in `playwright.config.ts`): a small clip of the
 * real Pennsylvania build around these two points.
 */
const START: Coordinate = { lon: -75.4385, lat: 40.1385 };
const FINISH: Coordinate = { lon: -75.4335, lat: 40.1325 };

async function downloadFixtureArea(page: Page): Promise<void> {
  await page.goto("/settings");
  await page.getByTestId("offline-download-open").click();
  await page.getByTestId("offline-region-offer-lehigh-fixture").click();
  await expect(page.getByTestId("offline-maps-message")).toContainText("is saved");
  // One card per saved area, with its size and the overflow that can delete it.
  const card = page.getByTestId("offline-region-lehigh-fixture");
  await expect(card).toContainText("MB");
  await expect(card.getByRole("button", { name: "More options for Pennsylvania (clipped fixture)" })).toBeVisible();
}

async function planWithNoSignal(page: Page): Promise<void> {
  // The planner is unreachable, exactly as fetch sees it with no signal.
  await page.route("**/api/route-plan", (route) => route.abort("internetdisconnected"));
  await page.goto("/?edit");
  await expect(plannerMap(page)).toBeVisible();
  await settledExtent(page);
  await placeEndpoint(page, "start", START);
  await expect(page.getByTestId("start-value")).not.toHaveText("No start yet");
  await placeEndpoint(page, "finish", FINISH);
  await expect(page.getByTestId("finish-value")).not.toHaveText("No destination yet");
  await pressPlan(page);
}

test("with no signal, a ride inside a downloaded area is planned on the device and says so", async ({ page }) => {
  test.setTimeout(90_000);
  await downloadFixtureArea(page);
  await planWithNoSignal(page);

  await expect(page.getByTestId("status-line")).toHaveText("Ride ready.", { timeout: 45_000 });
  const cards = page.locator('[data-testid^="route-card-"]');
  await expect(cards.first()).toContainText("Planned offline");
  await expect(cards.first()).toContainText("mi");
});

test("with no signal and no downloaded area, planning fails honestly", async ({ page }) => {
  await planWithNoSignal(page);
  await expect(page.getByTestId("status-line")).not.toHaveText(/Finding your ride/, { timeout: 30_000 });
  await expect(page.getByTestId("status-line")).not.toHaveText("Ride ready.");
  await expect(page.locator('[data-testid^="route-card-"]')).toHaveCount(0);
});

test("with the browser itself offline, a ride inside a downloaded area is still planned (OF-01)", async ({ page }) => {
  test.setTimeout(90_000);
  await downloadFixtureArea(page);
  await page.goto("/?edit");
  await expect(plannerMap(page)).toBeVisible();
  await settledExtent(page);
  // Signal is lost with the app open: nothing new can be fetched, the
  // routing worker's script included.
  await page.context().setOffline(true);
  await placeEndpoint(page, "start", START);
  await expect(page.getByTestId("start-value")).not.toHaveText("No start yet");
  await placeEndpoint(page, "finish", FINISH);
  await expect(page.getByTestId("finish-value")).not.toHaveText("No destination yet");
  await pressPlan(page);

  await expect(page.getByTestId("status-line")).toHaveText("Ride ready.", { timeout: 45_000 });
  await expect(page.locator('[data-testid^="route-card-"]').first()).toContainText("Planned offline");
  // Parts of the ride page fetched only now (climbs, the briefing) cannot
  // come: they say so or stay away, and never take the ride down with them.
  // They fill in by themselves once the signal is back.
  await page.context().setOffline(false);
  await expect(page.getByText(/needs? a signal/)).toHaveCount(0);
  await expect(page.locator('[data-testid^="route-card-"]').first()).toBeVisible();
});
