import { findNearby } from "./search-helpers";
import { expect, test, type Page } from "@playwright/test";
import { connectedCoordinates, RIDER_FIX, WAWA, useConnectedRouteFixture } from "./connected-route-fixture";
import { clickMapAtCoordinate, expectDrawnScene, expectHealthyMap, fractionOf, plannerMap, settledExtent } from "./map-helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, geolocation: { latitude: 40.8757, longitude: -75.7324 }, permissions: ["geolocation"] });
test.beforeEach(async ({ page }) => { await useConnectedRouteFixture(page); await page.goto("/"); await expect(plannerMap(page)).toBeVisible(); await settledExtent(page); });
test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "wait" }); });

test("chip → result → card → Directions → visible route → swap → Start ride", async ({ page }) => {
  await expect(page.getByTestId("top-search")).toBeVisible();
  await expect(page.getByTestId("finish-search")).toHaveCount(0);
  await findNearby(page, "gas");
  await expect(page.getByTestId("category-results")).toBeVisible();
  await expect(page.getByTestId("clear-ride")).toBeHidden();
  await expect(page.getByTestId("planner-sheet")).toHaveAttribute("data-detent", "half");
  await page.getByTestId("category-result").first().click();
  await expect(page.getByTestId("place-sheet")).toContainText("Wawa Gas");
  await expect(page.getByTestId("clear-ride")).toBeHidden();
  await expectAboveSheet(page, [{ lat: 40.864, lon: -75.728 }]);
  await page.getByTestId("place-directions").click();
  await expect(page.getByTestId("route-summary")).toBeVisible();
  await expect(page.getByTestId("start-ride")).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("planner-sheet")).toHaveAttribute("data-detent", "half");
  const sheet = await page.getByTestId("planner-sheet").boundingBox();
  // The ride card (round 3) carries the three truth lines and Start, Save and
  // Share, so half is a little over half the screen; the route and both pins
  // still have to fit above it (expectAboveSheet below is the real check).
  expect(sheet!.y).toBeGreaterThanOrEqual(400);
  await expectDrawnScene(page, { routes: "2", points: "2" });
  const coordinates = connectedCoordinates();
  await expectAboveSheet(page, coordinates);
  // The From / To card replaces the search while a route is open (Google's directions view).
  await expect(page.getByTestId("top-search")).toHaveCount(0);
  // The one-line pill says "You" for a GPS start; its labels are adjacent text.
  await expect(page.getByTestId("trip-card").locator(".og-trip__label--start")).toHaveText("You");
  await expect(page.getByTestId("trip-card").locator(".og-trip__label--finish")).toContainText("Wawa Gas");
  await page.getByTestId("trip-swap").click();
  await expect(page.getByTestId("trip-card")).toContainText(/Wawa Gas[\s\S]*Your location/);
  await page.getByTestId("trip-edit").click();
  await expect(page.getByTestId("planner-sheet")).toHaveAttribute("data-detent", "full");
  await expect(page.getByTestId("start-value")).toHaveAttribute("data-coordinate", "40.8640, -75.7280");
  await expect(page.getByTestId("finish-value")).toHaveAttribute("data-coordinate", "40.8757, -75.7324");
  await page.getByTestId("back-to-options").click();
  await page.getByTestId("sheet-handle").press("ArrowDown");
  await expect(page.getByTestId("status-line")).toHaveText("Ride ready.");
  await expectAboveSheet(page, connectedCoordinates(WAWA, RIDER_FIX));
  await expectHealthyMap(page);
  await expect(page.getByText(/\bdraft\b/i)).toHaveCount(0);
  await page.getByTestId("start-ride").click();
  await expect(page).toHaveURL(/\/ride/);
  // Start goes straight to the ride (R3-4): no title page, no "Ride Focus".
  await expect(page.getByText(/Ride Focus/)).toHaveCount(0);
});

test("a category pin opens the same place card", async ({ page }) => {
  await findNearby(page, "gas");
  await expect(page.getByTestId("category-result")).toBeVisible();
  await settledExtent(page);
  await page.waitForTimeout(750);
  await clickMapAtCoordinate(page, { lat: 40.864, lon: -75.728 });
  await expect(page.getByTestId("place-sheet")).toContainText("Wawa Gas");
});

test("long-press → What's here → card", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "touches are injected over CDP");
  const map = plannerMap(page);
  await expect(page.getByTestId("start-value")).toHaveAttribute("data-coordinate", /.+/);
  await settledExtent(page);
  // A hold during the initial camera glide only stops it (map contract §2).
  await page.waitForTimeout(750);
  const cdp = await page.context().newCDPSession(page);
  const bounds = await map.boundingBox();
  const at = { x: bounds!.x + 110, y: bounds!.y + 280, id: 0 };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
  await page.waitForTimeout(550);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
  await expect(page.getByTestId("map-point-menu")).toBeVisible();
  await page.getByRole("button", { name: "What's here?" }).click();
  await expect(page.getByTestId("place-sheet")).toBeVisible();
  await expect(page.getByTestId("place-directions")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start here", exact: true })).toBeVisible();
  await expect(page.getByTestId("map-point-menu")).toHaveCount(0);
});

for (const width of [1024, 1440]) {
  test(`search opens the same card at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const input = page.getByTestId(width <= 1180 ? "top-place-search" : "finish-search");
    await input.fill("Hawk Mountain Sanctuary");
    await input.press("Enter");
    await expect(page.getByTestId("place-sheet")).toBeVisible();
    await expect(page.getByTestId("place-directions")).toBeVisible();
  });
}

test("denied location leaves the start editor focused", async ({ page }) => {
  await page.evaluate(() => {
    Object.defineProperty(navigator.geolocation, "watchPosition", { configurable: true,
      value: (_success: PositionCallback, failure: PositionErrorCallback) => {
        queueMicrotask(() => failure({ code: 1, message: "Denied for this test", PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }));
        return 123;
      } });
  });
  await page.getByTestId("top-place-search").fill("Hawk Mountain Sanctuary");
  await page.getByTestId("top-place-search").press("Enter");
  await page.getByTestId("place-directions").click();
  await expect(page.getByTestId("start-search")).toBeFocused();
  await expect(page.getByTestId("start-search-status")).toContainText("Location permission is off");
  await expect(page.getByTestId("phone-alternatives")).toHaveCount(0);
});

/** Check the actual published camera against the drawn fixture and authored endpoints. */
export async function expectAboveSheet(page: Page, coordinates: readonly { lat: number; lon: number }[]) {
  await expect.poll(async () => {
    const extent = await settledExtent(page);
    const map = await plannerMap(page).boundingBox();
    const sheet = await page.getByTestId("planner-sheet").boundingBox();
    // The search, or the From / To card that replaces it while a route is open.
    const top = await page.getByTestId("top-search").or(page.getByTestId("trip-card")).boundingBox();
    if (map === null || sheet === null) return false;
    return coordinates.every((coordinate) => {
      const fraction = fractionOf(extent, coordinate);
      const x = map.x + fraction.x * map.width, y = map.y + fraction.y * map.height;
      // Clear of the sheet: above it (a phone's bottom sheet) or beside it (a
      // landscape tablet's sheet floats at the left, DESIGN.md §5).
      const clearOfSheet = y <= sheet.y - 8 || x >= sheet.x + sheet.width + 8;
      return x >= map.x + 8 && x <= map.x + map.width - 8 && y >= (top === null ? map.y : top.y + top.height) + 8
        && y <= map.y + map.height - 8 && clearOfSheet;
    });
  }, { timeout: 15_000, message: "route and pins fit between the search chrome and the sheet" }).toBe(true);
}

const CLOCKS = [
  { name: "by day", at: "2026-11-14T17:00:00Z" },
  { name: "after dark", at: "2026-11-15T05:15:00Z" },
] as const;

for (const clock of CLOCKS) for (const width of [320, 1024]) {
  test(`shared detents frame a place and Directions at ${width}px ${clock.name}`, async ({ page }) => {
    await page.clock.setFixedTime(clock.at);
    await page.setViewportSize({ width, height: width === 320 ? 568 : 900 });
    if (width === 1024) {
      const handle = page.getByTestId("sheet-handle"), sheet = page.getByTestId("planner-sheet");
      await expect(handle).toBeVisible();
      await handle.press("ArrowUp");
      await expect(sheet).toHaveAttribute("data-detent", "half");
      await handle.press("ArrowUp");
      await expect(sheet).toHaveAttribute("data-detent", "full");
      await handle.press("ArrowDown");
      await handle.press("ArrowDown");
      await expect(sheet).toHaveAttribute("data-detent", "peek");
    }
    await findNearby(page, "gas");
    await page.getByTestId("category-result").first().click();
    await expectAboveSheet(page, [{ lat: 40.864, lon: -75.728 }]);
    await page.getByTestId("sheet-handle").press("ArrowUp");
    await expect(page.getByTestId("planner-sheet")).toHaveAttribute("data-detent", "full");
    await expectAboveSheet(page, [{ lat: 40.864, lon: -75.728 }]);
    await page.getByTestId("sheet-handle").press("ArrowDown");
    await expect(page.getByTestId("planner-sheet")).toHaveAttribute("data-detent", "half");
    await page.getByTestId("place-directions").click();
    await expect(page.getByTestId("route-options")).toBeVisible();
    // The destination reads like a loop (R3-4): the one summary, Start in view,
    // and the other choices one tap away behind Compare rides.
    await expect(page.getByTestId("route-summary")).toBeVisible();
    await expect(page.getByTestId("start-ride")).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("compare-rides")).toBeInViewport({ ratio: 1 });
    await expectDrawnScene(page, { routes: "2" });
    await expectAboveSheet(page, connectedCoordinates());
    // Options waits in the full sheet: at half it would be cut by the edge.
    await expect(page.getByTestId("route-options-settings")).toBeHidden();
    await page.getByTestId("sheet-handle").press("ArrowUp");
    await page.getByTestId("route-options-settings").click();
    await expect(page.getByTestId("planner-sheet")).toHaveAttribute("data-detent", "full");
    await expectAboveSheet(page, connectedCoordinates());
    // Options is a list of rows; Surface opens its own choice.
    await page.getByRole("button", { name: /^Surface/ }).click();
    await expect(page.getByTestId("surface-preference")).toBeVisible();
    const replan = page.waitForRequest((request) => request.url().includes("/api/route-plan") && request.method() === "POST"
      && request.postDataJSON().request.options.surfacePreference === "pavement");
    // Watched from before the tap: the words last only until the first answer.
    const updating = expect(page.getByTestId("status-line")).toHaveText("Updating ride…");
    await page.getByTestId("surface-preference-pavement").check();
    await replan;
    await updating;
    await expect(page.getByTestId("status-line")).toHaveText("Ride ready.");
  });
}

test("back from a nearby place restores the same results without searching again", async ({ page }) => {
  // No route geometry is asserted here. A quick dismissal legitimately aborts
  // the optional drive-time request; let it reach the server fixture directly.
  await page.unroute("**/api/route-plan");
  await page.setViewportSize({ width: 320, height: 568 });
  let searches = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/geocode" && url.searchParams.get("q") === "gas") searches++;
  });
  const nearby = page.getByTestId("nearby-places-toggle");
  await page.getByTestId("top-place-search").click();
  await nearby.click();
  await expect(page.getByRole("group", { name: "Nearby places", exact: true }).getByRole("group", { name: "Map layers" })).toHaveCount(0);
  await page.getByTestId("search-chip-gas").click();
  const row = page.getByTestId("category-result").filter({ hasText: "Wawa Gas" });
  await expect(row).toBeVisible();
  expect(searches).toBe(1);
  const count = await page.getByTestId("category-result").count();
  await row.click();
  await expect(page.getByTestId("place-sheet")).toContainText("Wawa Gas");
  await expect(page.getByTestId("place-directions")).toBeInViewport({ ratio: 1 });
  const back = page.getByRole("button", { name: "Back to results" });
  await expect(back).toBeInViewport({ ratio: 1 });
  await back.click();
  await expect(page.getByTestId("category-result")).toHaveCount(count);
  await expect(row).toBeFocused();
  await row.click();
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  expect(searches).toBe(1);
  await page.getByRole("button", { name: "Close results" }).click();
  await expect(page.getByTestId("category-results")).toHaveCount(0);
  await expect(page.getByTestId("top-place-search")).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("map-layers-toggle")).toBeVisible();
});
