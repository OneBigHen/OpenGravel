import { expect, test } from "../lasting";

import { plannerMap, settledExtent } from "./map-helpers";

/** The emergency card names the nearest emergency rooms with no signal at all, from the list the app carries. */
test.use({ viewport: { width: 390, height: 844 }, serviceWorkers: "allow" });
test.setTimeout(120_000);

test("in airplane mode, the emergency card still names the nearest emergency rooms", async ({ page, context }, testInfo) => {
  await page.goto("/");
  await expect(plannerMap(page)).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null), { timeout: 60_000 }).toBe(true);
  await context.setOffline(true);
  try {
    expect((await page.reload())?.fromServiceWorker()).toBe(true);
    await expect(plannerMap(page)).toHaveAttribute("data-map-load", "ready", { timeout: 30_000 });
    // A map still settling lets a press go: ask again until its menu is there.
    await settledExtent(page);
    await expect(async () => {
      await plannerMap(page).click({ button: "right", position: { x: 200, y: 260 } });
      await expect(page.getByTestId("map-point-menu")).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await page.getByText("Where am I? Emergency").click();
    const rooms = page.getByTestId("emergency-rooms");
    await expect(rooms.getByRole("listitem")).toHaveCount(2);
    await expect(rooms).toContainText(/Nearest emergency room.* mi (?:north|south|east|west)/);
    await expect(rooms.getByRole("link", { name: /^Call / }).first()).toHaveAttribute("href", /^tel:\+1\d{10}$/);
    await page.screenshot({ path: testInfo.outputPath("card-top.png") });
    await rooms.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("card-rooms.png") });
  } finally {
    await context.setOffline(false);
  }
});
