import { directionsTo } from "./search-helpers";
import { expect, test } from "@playwright/test";

import { plannerMap, pressPlan, settledExtent } from "./map-helpers";

test("planner content is server-rendered before browser hydration", async ({ request }) => {
  const response = await request.get("/");
  expect(response.ok()).toBeTruthy();
  const html = await response.text();

  expect(html).toContain("og-next--home");
  expect(html).not.toContain("Loading planner…");
});

test("Settings leads with the rider's bikes and keeps side settings behind More", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { level: 2 }).first()).toHaveText("Your bikes");
  // The side settings are one closed group, so the page leads with riding things.
  await expect(page.getByTestId("activity-ride")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Show more settings" })).toBeVisible();
  await page.getByRole("button", { name: "Show more settings" }).click();
  await expect(page.getByTestId("activity-ride")).toBeVisible();
  await expect(page.getByLabel("Share anonymous usage data")).toBeVisible();
});

test("unavailable device storage has a clean recovery path", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => {
    const device = window as typeof window & { offlineStorageBlocked: boolean };
    device.offlineStorageBlocked = true;
    const emptyDirectory = {
      async *entries() { /* An empty device after storage recovers. */ },
      async getDirectoryHandle() { return emptyDirectory; },
    };
    // On the prototype: Safari forgets what is put on the object itself.
    Object.defineProperty(StorageManager.prototype, "getDirectory", {
      configurable: true,
      value: async () => {
        if (device.offlineStorageBlocked) throw new DOMException("Transient device failure", "UnknownError");
        return emptyDirectory;
      },
    });
  });
  await page.goto("/settings");
  const offline = page.getByTestId("offline-maps");
  await expect(offline.getByRole("alert")).toContainText("storage could not be checked");
  await expect(offline.getByText("Device unavailable", { exact: true })).toBeVisible();
  await expect(offline.getByText("None yet", { exact: true })).toHaveCount(0);
  // With the device unknown there is nothing to download into, so the picker is not offered at all.
  await expect(offline.getByTestId("offline-download-open")).toHaveCount(0);
  await expect(offline.getByRole("button", { name: "Retry device storage" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);

  await page.evaluate(() => {
    (window as typeof window & { offlineStorageBlocked: boolean }).offlineStorageBlocked = false;
  });
  await offline.getByRole("button", { name: "Retry device storage" }).click();
  await expect(offline.getByText("None yet", { exact: true })).toBeVisible();
  await expect(offline.getByRole("alert")).toHaveCount(0);
  await expect(offline.getByTestId("offline-download-open")).toBeEnabled();
  expect(pageErrors).toEqual([]);
});

test("active bike carries into a new ride and local data can be exported or deleted", async ({ page, context }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  // This garage UI check has no live fuel provider. Keep its fuel result explicit.
  await page.route("**/api/map-layers/along", async (route) => {
    if (route.request().postDataJSON().layer === "fuel") await route.fulfill({ json: { available: true, stops: [] } });
    else await route.fallback();
  });
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ longitude: -75.44, latitude: 40.14, accuracy: 6 });
  await page.getByTestId("settings-save-home").click();
  await expect(page.getByRole("status")).toContainText("saved as Home on this device");
  await expect(page.getByTestId("settings-clear-home")).toBeEnabled();
  await page.getByTestId("settings-clear-home").click();
  await expect(page.getByRole("status")).toContainText("Saved Home was cleared");
  await expect(page.getByTestId("settings-clear-home")).toHaveCount(0);
  await page.getByTestId("settings-save-home").click();
  await expect(page.getByRole("status")).toContainText("saved as Home on this device");

  await page.getByRole("button", { name: "Add bike" }).click();
  await page.getByLabel("Bike name").fill("Trail bike");
  await page.getByLabel("Category").selectOption("adventure");
  await page.getByLabel("Fuel range (miles)").fill("60");
  await page.getByLabel("Reserve (miles)").fill("30");
  await page.getByRole("button", { name: "Save bike" }).click();
  await page.getByRole("button", { name: "Use for new rides" }).click();
  await expect(page.getByText("New rides use this bike", { exact: true })).toBeVisible();

  await page.goto("/?edit");
  await expect(plannerMap(page)).toBeVisible();
  await settledExtent(page);
  // Directions uses the rider's location and the active bike snapshot.
  await directionsTo(page);
  await pressPlan(page);
  await expect(page.locator('[data-testid^="route-card-"]').first()).toBeVisible();
  const prepare = page.getByTestId("prepare");
  if ((await prepare.getAttribute("open")) === null) await page.getByTestId("prepare-toggle").click();
  // The bike line reads the usable range (60 mi tank less the 30 mi reserve),
  // and the fuel line under it reads that same tank against the route.
  await expect(page.locator(".og-prepare__bike > span")).toContainText("Trail bike · 30 mi range");
  await expect(page.getByTestId("fuel-line")).toBeVisible();

  // One tap saves under an automatic name; the name is then edited in place (R3-4).
  await page.getByTestId("summary-save").click();
  await expect(page.getByTestId("summary-save")).toHaveText("Saved");
  await page.getByTestId("ride-title-edit").click();
  await page.getByTestId("ride-title-input").fill("Trail bike test ride");
  await page.getByTestId("ride-title-input").press("Enter");
  await expect(page.getByTestId("phone-destination")).toHaveText("Trail bike test ride");

  await page.goto("/settings");
  await page.getByRole("button", { name: "Export all data" }).click();
  await expect(page.getByRole("status")).toContainText("export was downloaded");
  await page.getByRole("button", { name: "Delete all data" }).click();
  await page.getByLabel("Type DELETE to confirm").fill("DELETE");
  await page.getByRole("button", { name: "Confirm delete" }).click();
  await expect(page.getByRole("status")).toContainText("Deleted this device's OpenGravel data");
  await expect(page.getByRole("status")).toContainText("rides, route geometry, sessions, recordings, imports, road and share records, bikes, Home, map and telemetry preferences, saved place names, and ride pointers");
  // The chosen look went with the rest, so this device is back on the look everyone gets.
  await page.goto("/rides");
  await expect(page.getByRole("heading", { name: "No saved rides yet" })).toBeVisible();
  expect(pageErrors).toEqual([]);
});
