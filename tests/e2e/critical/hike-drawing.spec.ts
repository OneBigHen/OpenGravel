import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });

test("a hike drawing remains on the map after reload without a road plan", async ({ page }) => {
  let planRequests = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/route-plan")) planRequests += 1;
  });
  await page.goto("/?edit");
  const map = page.locator("[data-map-load]").first();
  await expect(map).toHaveAttribute("data-map-load", "ready", { timeout: 45_000 });
  // Riders see no hike chrome on the map; the switch lives in Settings, one
  // tap into the menu (front door: the menu no longer carries it).
  await expect(page.getByTestId("hike-card")).toHaveCount(0);
  await page.getByTestId("app-menu").click();
  await expect(page.getByTestId("activity-hike")).toHaveCount(0);
  await page.getByTestId("app-menu-settings").click();
  await expect(page).toHaveURL(/\/settings$/);
  await page.getByRole("button", { name: "Show more settings" }).click();
  await page.getByTestId("activity-hike").click();
  await expect(page.getByTestId("activity-hike")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("primary-nav").getByRole("link", { name: "Ride", exact: true }).click();
  await expect(map).toHaveAttribute("data-map-load", "ready", { timeout: 45_000 });
  await expect(page.getByText("Press and hold the map to set a start and finish, or draw your hike.")).toBeVisible();
  await page.getByTestId("hike-draw-start").click();
  // On a phone the map's own edit toolbar owns drawing; the hike card steps aside.
  await expect(page.getByTestId("map-edit-done")).toBeVisible();
  await expect(page.getByTestId("hike-card")).toBeHidden();
  await expect(page.getByTestId("map-edit-bar")).toContainText("Trace your hike on the map");
  // Let the camera settle out of the gesture quiet window before the stroke.
  await page.waitForTimeout(750);
  await page.mouse.move(70, 400);
  await page.mouse.down();
  for (const [x, y] of [[90, 410], [115, 430], [140, 455], [165, 470], [190, 480], [220, 500], [250, 520]]) {
    await page.mouse.move(x!, y!, { steps: 3 });
  }
  await page.mouse.up();
  await expect(map).toHaveAttribute("data-map-scene", /sketchDraft:1/);
  await page.waitForTimeout(1_500);
  await page.getByTestId("map-edit-done").click();
  await expect(map).toHaveAttribute("data-map-scene", /sketch:1,sketchDraft:0/, { timeout: 15_000 });
  expect(planRequests).toBe(0);
  // The draft is written to disk shortly after the edit; a reload before then
  // would test a race, not the feature. The app marks the draft dirty until the
  // durable write lands, so wait for that marker to clear.
  const dirty = (): Promise<string | null> => page.evaluate(() => window.localStorage.getItem("opengravel-vnext-draft-dirty"));
  await expect.poll(dirty, { timeout: 5_000 }).toBe("1").catch(() => undefined);
  await expect.poll(dirty, { timeout: 15_000 }).not.toBe("1");
  await page.reload();
  await expect(page.getByTestId("hike-card")).toBeVisible();
  await expect(map).toHaveAttribute("data-map-scene", /sketch:1,sketchDraft:0/, { timeout: 20_000 });
  expect(planRequests).toBe(0);
});
