import { expect, test } from "@playwright/test";

import { placeEndpoint, plannerMap, pressPlan, settledExtent } from "./map-helpers";
import { RIDE_FIXTURE_DESTINATION, RIDE_FIXTURE_START } from "./ride-focus-helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });

test("a new ride never runs into the one still open, and one tap goes back to it", async ({ page }) => {
  // QA 2026-12-22: a loop planned over an open ride said Resume and joined its recording.
  test.setTimeout(120_000);
  await page.goto("/");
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

  await page.goto("/");
  await expect(start).toHaveText("Resume", { timeout: 20_000 });
  await page.getByRole("button", { name: "Close route" }).click();
  await settledExtent(page);
  await placeEndpoint(page, "start", RIDE_FIXTURE_DESTINATION);
  await placeEndpoint(page, "finish", RIDE_FIXTURE_START);
  await pressPlan(page);
  await expect(start).toHaveText("Start", { timeout: 20_000 });
  await start.click();
  const back = page.getByTestId("open-ride-back");
  await expect(back).toBeVisible();
  expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: "test-results/open-ride-guard.png" });
  await expect(page).toHaveURL(/\/$/);
  expect(await pointer()).toBe(openSession);
  await back.click();
  await expect(page.getByTestId("ride-focus")).toHaveAttribute("data-status", "ready");
  expect(await pointer()).toBe(openSession);
});
