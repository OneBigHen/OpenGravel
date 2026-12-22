import { chooseUnplannedRide } from "./search-helpers";
import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import { clickInRideSheet, openRideSheet } from "./ride-focus-helpers";

function distanceMiles(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

test.describe("recorded rides", () => {
  test("records a route-free ride, recovers after reload, saves it and exports GPX", async ({
    page,
    context,
  }, testInfo) => {
    test.setTimeout(90_000);
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({
      longitude: -75.44,
      latitude: 40.14,
      accuracy: 5,
    });

    await page.goto("/");
    await chooseUnplannedRide(page, "record-a-ride");
    await expect(page.getByTestId("ride-focus")).toHaveAttribute("data-status", "ready");
    await expect(page.getByTestId("ride-activity")).toHaveText("Recording");
    await expect(page).toHaveURL(/\/ride$/);
    await openRideSheet(page);
    await expect(page.getByTestId("recording-hud")).toBeVisible();
    await expect(page.getByTestId("ride-gps")).toContainText(/GPS fix/);

    // Emulated GPS advances along a straight one-mile trace. Each step is more
    // than the position smoother's unsmoothed recovery threshold.
    for (let index = 1; index <= 22; index += 1) {
      await context.setGeolocation({
        longitude: -75.44 + index * 0.0015,
        latitude: 40.14,
        accuracy: 5,
      });
      await page.waitForTimeout(120);
    }
    await expect
      .poll(async () => distanceMiles(await page.getByTestId("recording-distance").innerText()))
      .toBeGreaterThan(1);

    await clickInRideSheet(page, "ride-pause", "ride-resume");
    await expect(page.getByTestId("ride-activity")).toHaveText("Paused");
    await page.getByTestId("ride-resume").click();
    await expect(page.getByTestId("ride-activity")).toHaveText("Recording");
    await context.setGeolocation({
      longitude: -75.44 + 23 * 0.0015,
      latitude: 40.14,
      accuracy: 5,
    });
    await page.waitForTimeout(1_100);

    await clickInRideSheet(page, "ride-pause", "ride-resume");
    await page.reload();
    await expect(page.getByTestId("ride-focus")).toHaveAttribute("data-status", "ready");
    await expect(page.getByTestId("ride-activity")).toHaveText("Paused");
    await expect(page.getByTestId("ride-status")).toContainText("Recovered recording");
    await expect
      .poll(async () => distanceMiles(await page.getByTestId("recording-distance").innerText()))
      .toBeGreaterThan(0.5);
    await page.getByTestId("ride-resume").click();
    await clickInRideSheet(page, "ride-stop", "ride-stop-confirm");
    await page.getByTestId("ride-finish").click();
    // The ride card is the end of a recorded ride now (R3-2): one headline and
    // the four numbers, never a second "saved" sentence.
    await expect(page.getByTestId("ride-card")).toBeVisible();
    await expect(page.getByTestId("ride-card-headline")).toHaveText("Ride finished");

    const catalogueRequests: URL[] = [];
    await page.route("**/api/map-layers?**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      catalogueRequests.push(url);
      expect(request.method()).toBe("GET");
      expect(request.postData()).toBeNull();
      await route.fulfill({ json: {
        features: [{
          id: "curvy:recording-fixture",
          layerId: "great-roads",
          name: "Mapped recording test road",
          detail: null,
          weight: 800,
          geometry: { type: "LineString", coordinates: Array.from({ length: 24 }, (_, index) => [-75.44 + index * 0.0015, 40.14]) },
        }],
        unavailable: [],
      } });
    });
    await page.goto("/rides");
    const row = page.locator(".og-library__row").filter({ has: page.getByTestId("recorded-ride-summary") });
    await expect(row).toHaveCount(1);
    // The segment reads "Ridden"; the recorded ride's own row also answers to
    // names that start with that word ("Open Recorded ride", "More actions for
    // Recorded ride"), so the segment is matched exactly.
    await expect(page.getByRole("button", { name: "Ridden", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(row.getByTestId("recorded-track-thumbnail")).toBeVisible();
    await expect(row.getByTestId("recorded-ride-summary")).toContainText("moving");
    await expect(row.getByTestId("recorded-ride-summary")).toContainText("total");

    const recordedSummary = await row.getByTestId("recorded-ride-summary").innerText();
    expect(catalogueRequests).toHaveLength(0);
    await row.getByRole("button", { name: "More actions for Recorded ride" }).click();
    await page.getByRole("menuitem", { name: "Details" }).click();
    const progress = row.getByTestId("recorded-road-progress");
    await expect(progress).toContainText("Ridden on mapped good roads:");
    await expect(progress).toContainText("New-to-you: Unknown");
    await expect(progress).toContainText("Partial catalogue coverage");
    expect(catalogueRequests).toHaveLength(1);
    const query = catalogueRequests[0]!.searchParams;
    expect([...query.keys()].sort()).toEqual(["bbox", "layers"]);
    expect(query.get("layers")).toBe("great-roads,gravel");
    await expect(row.getByTestId("recorded-ride-summary")).toHaveText(recordedSummary);

    await row.getByRole("button", { name: "More actions for Recorded ride" }).click();
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: "Download GPX" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.gpx$/i);
    const output = testInfo.outputPath(download.suggestedFilename());
    await download.saveAs(output);
    const gpx = await readFile(output, "utf8");
    expect(gpx).toContain("<trkpt");
    expect(gpx).toContain("<time>");
  });

  test("discards a recording only after explicit confirmation", async ({ page }) => {
    await page.goto("/");
    await chooseUnplannedRide(page, "record-a-ride");
    await expect(page.getByTestId("ride-activity")).toHaveText("Recording");
    await clickInRideSheet(page, "ride-stop", "ride-stop-confirm");
    await page.getByTestId("ride-discard").click();
    await expect(page.getByTestId("ride-terminal")).toContainText("Recording discarded");
    await page.reload();
    await expect(page.getByTestId("ride-recovery")).toContainText(/ready to ride\?/i);
  });
});
