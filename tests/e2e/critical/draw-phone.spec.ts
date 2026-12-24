import { expect, test, type CDPSession, type Page } from "@playwright/test";

import { plannerMap, settledExtent } from "./map-helpers";

/**
 * Freehand drawing with a thumb (rider report 2026-12-24: "doesn't work on
 * mobile"). From the home, with real touches: the pen is in hand at once, its
 * bar is on screen, two fingers move the map and it stays moved, Done brings the
 * home back with the drawn ride, and Cancel brings back the ride that was there.
 */

const RIDER = { latitude: 40.1385, longitude: -75.4385 };

type Point = { readonly x: number; readonly y: number };
const touch = (cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", points: readonly Point[]) =>
  cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((point, id) => ({ ...point, id })) });

/** Down, a thumb's rest, the drag, and the moment a hand needs to reach a button: Chrome drops a tap within 0.1 s of a drag. */
async function stroke(page: Page, cdp: CDPSession, from: Point, to: Point): Promise<void> {
  await touch(cdp, "touchStart", [from]);
  await page.waitForTimeout(600);
  for (let step = 1; step <= 16; step += 1) {
    const ratio = step / 16;
    await touch(cdp, "touchMove", [{ x: from.x + (to.x - from.x) * ratio, y: from.y + (to.y - from.y) * ratio + 40 * Math.sin(Math.PI * ratio) }]);
  }
  await touch(cdp, "touchEnd", []);
  await page.waitForTimeout(300);
}

async function tapDraw(page: Page): Promise<void> {
  await page.getByTestId("next-ask-open").tap();
  await page.getByRole("button", { name: "Draw a route" }).tap();
  await expect(page.getByTestId("map-edit-bar")).toHaveAttribute("data-mode", "drawing", { timeout: 20_000 });
}

async function openPen(page: Page): Promise<void> {
  await tapDraw(page);
  // The bar asks for a line only once there is a map to draw it on.
  await expect(page.getByTestId("map-edit-bar")).toHaveAttribute("data-map-ready", "true", { timeout: 20_000 });
}

test.describe("drawing a route on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test.skip(({ browserName }) => browserName !== "chromium", "touches are injected over CDP");
  test.setTimeout(120_000);

  test.beforeEach(async ({ page }) => {
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation(RIDER);
    await page.goto("/?ui=next");
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 30_000 });
  });

  test("Draw a route, draw with a thumb, Done", async ({ page }) => {
    const posted: unknown[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/route-plan")) posted.push(request.postDataJSON()?.request?.sketch);
    });
    const cdp = await page.context().newCDPSession(page);
    await openPen(page);
    for (const id of ["map-edit-undo", "map-edit-cancel", "map-edit-done"]) {
      await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 });
    }
    await expect(page.getByTestId("map-edit-done")).toBeDisabled();

    const map = plannerMap(page);
    await settledExtent(page);
    await stroke(page, cdp, { x: 70, y: 300 }, { x: 260, y: 340 });
    await expect(map).toHaveAttribute("data-map-scene", /sketchDraft:1(,|$)/);
    await expect(page.getByTestId("map-edit-bar")).toContainText("On roads", { timeout: 30_000 });

    // Two fingers move the map, draw nothing, and the next snap leaves it there.
    const before = await settledExtent(page);
    const pair = (shift: number): Point[] => [{ x: 130 - shift, y: 420 }, { x: 250 - shift, y: 420 }];
    await touch(cdp, "touchStart", pair(0));
    for (let step = 1; step <= 10; step += 1) await touch(cdp, "touchMove", pair(step * 7));
    await touch(cdp, "touchEnd", []);
    const moved = await settledExtent(page);
    expect(moved).not.toEqual(before);
    await expect(map).toHaveAttribute("data-map-scene", /sketchDraft:1(,|$)/);
    await stroke(page, cdp, { x: 300, y: 400 }, { x: 120, y: 560 });
    await expect(map).toHaveAttribute("data-map-scene", /sketchDraft:2(,|$)/);
    await page.waitForTimeout(5_000);
    expect(await settledExtent(page)).toEqual(moved);

    await page.getByTestId("map-edit-undo").tap();
    await expect(map).toHaveAttribute("data-map-scene", /sketchDraft:1(,|$)/);
    await page.getByTestId("map-edit-done").tap();
    await expect(page.getByTestId("next-planner")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 30_000 });
    await expect(plannerMap(page)).toHaveAttribute("data-map-scene", /sketch:1,/);
    // The line is the ride: where the phone stands is not marked as its start.
    await expect(plannerMap(page)).toHaveAttribute("data-map-scene", /points:0,/);
    expect(posted.filter(Boolean).at(-1)).toMatchObject({ endpointPolicy: "derive", slackMeters: expect.any(Number) });

    // Starting another drawing and thinking better of it keeps the drawn ride.
    await openPen(page);
    await page.getByTestId("map-edit-cancel").tap();
    await expect(page.getByTestId("next-planner")).toBeVisible();
    await expect(plannerMap(page)).toHaveAttribute("data-map-scene", /sketch:1,/);
  });

  test("the pen opens where the rider moved the map, not back at their dot", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    const middle = (extent: { minLon: number; maxLon: number }) => (extent.minLon + extent.maxLon) / 2;
    const width = (extent: { minLon: number; maxLon: number }) => extent.maxLon - extent.minLon;
    const home = await settledExtent(page);
    for (let swipe = 0; swipe < 2; swipe += 1) await stroke(page, cdp, { x: 320, y: 260 }, { x: 60, y: 260 });
    const moved = await settledExtent(page, 3);
    expect(middle(moved) - middle(home)).toBeGreaterThan(width(home));
    await openPen(page);
    const pen = await settledExtent(page, 3);
    expect(Math.abs(middle(pen) - middle(moved))).toBeLessThan(width(moved) * 0.1);
    expect(width(pen) / width(moved)).toBeGreaterThan(0.7);
    expect(width(pen) / width(moved)).toBeLessThan(1.5);
  });

  test("Cancel brings back the ride that was there", async ({ page }) => {
    const lead = await page.getByTestId("next-ride-lead").innerText();
    const cdp = await page.context().newCDPSession(page);
    await openPen(page);
    await stroke(page, cdp, { x: 70, y: 300 }, { x: 260, y: 340 });
    await page.getByTestId("map-edit-cancel").tap();
    await expect(page.getByTestId("next-planner")).toBeVisible();
    await expect(page.getByTestId("next-ride-lead")).toHaveText(lead, { useInnerText: true, timeout: 30_000 });
  });

  test("a thumb quicker than the map still leaves Cancel working", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await tapDraw(page);
    await stroke(page, cdp, { x: 70, y: 300 }, { x: 260, y: 340 });
    await page.getByTestId("map-edit-cancel").tap();
    await expect(page.getByTestId("next-planner")).toBeVisible();
  });

  test("a line drawn while the map still glides is kept", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await openPen(page);
    await settledExtent(page);
    const pair = (shift: number): Point[] => [{ x: 130 - shift, y: 420 }, { x: 250 - shift, y: 420 }];
    await touch(cdp, "touchStart", pair(0));
    for (let step = 1; step <= 6; step += 1) await touch(cdp, "touchMove", pair(step * 14));
    await touch(cdp, "touchEnd", []);
    await stroke(page, cdp, { x: 70, y: 300 }, { x: 260, y: 340 });
    await expect(plannerMap(page)).toHaveAttribute("data-map-scene", /sketchDraft:1(,|$)/);
  });
});
