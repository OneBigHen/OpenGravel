import { expect, test } from "@playwright/test";

import { placeEndpoint, plannerMap, pressPlan, settledExtent } from "./map-helpers";
import { RIDE_FIXTURE_DESTINATION, RIDE_FIXTURE_START } from "./ride-focus-helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });

test("a new ride never runs into the one still open, and one tap goes back to it", async ({ page }) => {
  // QA 2026-12-22: a loop planned over an open ride said Resume and joined its recording.
  test.setTimeout(120_000);
  await page.goto("/?edit");
  await expect(plannerMap(page)).toBeVisible();
  await settledExtent(page);
  await placeEndpoint(page, "start", RIDE_FIXTURE_START);
  await placeEndpoint(page, "finish", RIDE_FIXTURE_DESTINATION);
  await pressPlan(page);
  const start = page.getByTestId("route-summary").getByTestId("start-ride");
  await start.click();
  await expect(page.getByTestId("ride-focus")).toHaveAttribute("data-status", "ready");
  const pointer = (): Promise<string | null> => page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) => (localStorage.getItem(name) ?? "").includes("\"routeGeometryRef\""));
    return key === undefined ? null : (JSON.parse(localStorage.getItem(key)!) as { sessionId: string }).sessionId;
  });
  const openSession = await pointer();
  expect(openSession).toBeTruthy();

  await page.goto("/?edit");
  await expect(start).toHaveText("Resume", { timeout: 20_000 });
  await page.getByRole("button", { name: "Close route" }).click();
  await settledExtent(page);
  await placeEndpoint(page, "start", RIDE_FIXTURE_DESTINATION);
  await placeEndpoint(page, "finish", RIDE_FIXTURE_START);
  await pressPlan(page);
  await expect(start).toHaveText(/^Start/, { timeout: 20_000 });
  await start.click();
  const back = page.getByTestId("open-ride-back");
  await expect(back).toBeVisible();
  expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: "test-results/open-ride-guard.png" });
  await expect(page).toHaveURL(/\/\?edit=?$/);
  expect(await pointer()).toBe(openSession);
  await back.click();
  await expect(page.getByTestId("ride-focus")).toHaveAttribute("data-status", "ready");
  expect(await pointer()).toBe(openSession);
});

test("Resume takes the ride as it was edited, so it can still reroute", async ({ page }) => {
  // The open ride kept its old version: "Switch" to the newer one did nothing and rerouting stopped.
  test.setTimeout(120_000);
  await page.goto("/?edit");
  await expect(plannerMap(page)).toBeVisible();
  await settledExtent(page);
  await placeEndpoint(page, "start", RIDE_FIXTURE_START);
  await placeEndpoint(page, "finish", RIDE_FIXTURE_DESTINATION);
  await pressPlan(page);
  const start = page.getByTestId("route-summary").getByTestId("start-ride");
  await start.click();
  await expect(page.getByTestId("ride-focus")).toHaveAttribute("data-status", "ready");
  type Plan = { rideId: string; rideRevision: number; route: { routeId: string } };
  const open = (): Promise<{ sessionId: string; plan: Plan }[]> => page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("opengravel-vnext");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const all = request.result.transaction("rideSessions").objectStore("rideSessions").getAll();
      all.onsuccess = () => { request.result.close(); resolve(all.result.map((row) => row.state)); };
      all.onerror = () => reject(all.error);
    };
  }));
  await expect.poll(async () => (await open()).length).toBe(1);
  const [before] = await open();

  await page.goto("/?edit");
  await expect(start).toHaveText("Resume", { timeout: 20_000 });
  await page.getByRole("button", { name: "Swap start and destination" }).click();
  await expect(start).toBeEnabled({ timeout: 20_000 });
  await expect(start).toHaveText("Resume");
  await start.click();
  await expect(page.getByTestId("ride-focus")).toHaveAttribute("data-status", "ready");
  await expect.poll(async () => (await open())[0]!.plan.rideRevision).toBeGreaterThan(before!.plan.rideRevision);
  const after = await open();
  expect(after).toHaveLength(1);
  expect([after[0]!.sessionId, after[0]!.plan.rideId]).toEqual([before!.sessionId, before!.plan.rideId]);
});
