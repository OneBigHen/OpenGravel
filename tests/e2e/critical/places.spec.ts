import { expect, test, type Page } from "@playwright/test";

import {
  cameraGeneration,
  placeEndpoint,
  fractionOf,
  openRefine,
  plannerMap,
  readExtentOrNull,
  settledExtent,
  type Extent,
  pressPlan,
} from "./map-helpers";
import { openRideSheet, rideMapLoaded, startRide } from "./ride-focus-helpers";

const SAMPLE_CAFE = {
  id: "hh:sample-cafe",
  coordinate: { lon: -75.435, lat: 40.136 },
} as const;

const START_COORDINATE = { lon: -75.4385, lat: 40.1385 } as const;
const DESTINATION_COORDINATE = { lon: -75.4335, lat: 40.1325 } as const;

function showsCoordinate(
  extent: Extent,
  coordinate: { readonly lon: number; readonly lat: number },
): boolean {
  const fraction = fractionOf(extent, coordinate);
  return fraction.x >= 0.08 && fraction.x <= 0.92 && fraction.y >= 0.08 && fraction.y <= 0.92;
}

/** Zooms out through MapLibre until the fixture place is comfortably on screen. */
async function showPlaceCoordinate(page: Page): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    // The map follows the simulated rider, so it may never stand still on a slow runner
    // (CI 2026-12-22). The place being on screen is the question, not the camera resting.
    const extent = await readExtentOrNull(page);
    if (extent !== null && showsCoordinate(extent, SAMPLE_CAFE.coordinate)) return;

    const before = await cameraGeneration(page);
    const box = await plannerMap(page).boundingBox();
    if (box === null) throw new Error("the Ride Focus map has no measured box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 480);
    await expect.poll(async () => cameraGeneration(page)).toBeGreaterThan(before);
  }

  await expect.poll(async () => {
    const extent = await readExtentOrNull(page);
    return extent !== null && showsCoordinate(extent, SAMPLE_CAFE.coordinate);
  }).toBe(true);
}

function waitForSamplePlaceAnswer(page: Page) {
  return page.waitForResponse(async (response) => {
    if (new URL(response.url()).pathname !== "/api/places" || response.request().method() !== "GET") {
      return false;
    }
    try {
      const body = await response.json() as {
        readonly availability?: unknown;
        readonly places?: readonly { readonly id?: unknown }[];
      };
      return body.availability === "available"
        && body.places?.some((place) => place.id === SAMPLE_CAFE.id) === true;
    } catch {
      return false;
    }
  });
}

async function planFixtureRide(page: Page): Promise<void> {
  await page.goto("/?edit");
  await expect(plannerMap(page)).toBeVisible();
  await settledExtent(page);
  await placeEndpoint(page, "start", START_COORDINATE);
  await placeEndpoint(page, "finish", DESTINATION_COORDINATE);
  await pressPlan(page);
  await expect(page.locator('[data-testid^="route-card-"]')).toHaveCount(2);
  await expect(page.getByTestId("status-line")).toHaveText("Ride ready.");
}

test("Ride Focus finds fixture places in the visible viewport", async ({ page }) => {
  // About 20 s of the usual 30 on two cores: a slower one draws the riding map a frame a second.
  test.slow();
  await startRide(page);
  // Loaded, not at rest: on a slow runner the map is still following the rider after 60 s (CI 2026-12-24).
  await rideMapLoaded(page);

  const placesControl = page.getByTestId("places-control").locator(".og-places-control__toggle");
  // A ride map opens on the line and the rider: the places overlay is off until
  // the rider asks for it, and never opens over a ride by default.
  await expect(placesControl).toHaveAttribute("aria-pressed", "false");
  // DV-10: the map's pills ride in the sheet.
  await openRideSheet(page);
  // Toggle through the rider control so this flow proves both the off and on
  // states before querying the fixture viewport.
  await placesControl.click();
  await expect(placesControl).toHaveAttribute("aria-pressed", "true");
  await placesControl.click();
  await expect(placesControl).toHaveAttribute("aria-pressed", "false");
  await placesControl.click();
  await expect(placesControl).toHaveAttribute("aria-pressed", "true");

  const fixtureAnswer = waitForSamplePlaceAnswer(page);
  await showPlaceCoordinate(page);
  const answer = await fixtureAnswer;
  const body = await answer.json() as {
    readonly attribution: string;
    readonly places: readonly { readonly id: string }[];
  };
  expect(body.attribution).toContain("(fixture)");
  expect(body.places.some((place) => place.id === SAMPLE_CAFE.id)).toBe(true);

  // The critical gate's deterministic empty basemap has no glyph URL, so the
  // map host omits its WebGL pill and selected-symbol layers. It has no rendered
  // place target to click; this browser path stops at the fixture-backed badge.
  const count = page.getByTestId("places-count");
  await expect.poll(async () => Number(await count.textContent())).toBeGreaterThan(0);
});

test("Along this ride lazily adds a fixture destination to the itinerary", async ({ page }) => {
  let opportunityRequests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/rider-opportunities") opportunityRequests++;
  });
  await planFixtureRide(page);
  expect(opportunityRequests).toBe(0);
  const along = page.getByRole("region", { name: "Route opportunities" });
  await along.getByRole("button", { name: /^Along this ride/ }).click();
  const firstRow = along.locator("li.og-opp").filter({ has: page.getByRole("button", { name: /^Add stop/ }) }).first();
  await expect(firstRow).toBeVisible();
  await expect(firstRow).toContainText(/Mile/);
  const title = await firstRow.locator(".og-opp__title").textContent();
  if (title === null) throw new Error("the destination has no name");
  await firstRow.getByRole("button", { name: /^Add stop/ }).click();
  await openRefine(page);
  const itineraryStop = page.getByTestId("stops-list").locator('[data-testid^="point-row-stop-"]');
  await expect(itineraryStop).toHaveCount(1);
  await expect(itineraryStop.first()).toContainText(title);
});
