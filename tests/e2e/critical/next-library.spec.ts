import { expect, test } from "@playwright/test";

/**
 * The redesign's Library (`/?ui=next`), off unless asked for: Explore and My
 * rides are one place with four tabs, on the same pages everyone else uses.
 */
const GPX = `<gpx version="1.1"><metadata><name>Lehigh test ride</name></metadata><trk><name>Lehigh test ride</name><trkseg>${Array.from({ length: 30 }, (_, i) => `<trkpt lon="${-75.4 + i * 0.01}" lat="${40.6 + i * 0.01}"></trkpt>`).join("")}</trkseg></trk></gpx>`;

test.describe("the redesigned library", () => {
  test.use({ viewport: { width: 440, height: 956 }, hasTouch: true });

  test("everyone else keeps Explore and My rides", async ({ page }) => {
    await page.goto("/explore");
    await expect(page.getByRole("heading", { name: "Explore", exact: true })).toBeVisible();
    await expect(page.getByTestId("library-tabs")).toHaveCount(0);
    await expect(page.getByTestId("primary-nav").getByRole("link", { name: "My rides" })).toBeVisible();
  });

  test("one place, four tabs, two places in the bar", async ({ page }) => {
    await page.goto("/?ui=next");
    await page.getByRole("link", { name: "Library" }).click();
    await expect(page).toHaveURL(/\/explore/);
    await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
    const tabs = page.getByTestId("library-tabs");
    await expect(tabs.getByRole("link")).toHaveText(["Rides", "Things", "Saved", "Ridden"]);
    await expect(page.getByTestId("primary-nav").getByRole("navigation").getByRole("link")).toHaveText(["Ride", "Library"]);
    await expect(page.getByTestId("row-miles").first()).toHaveText(/^\d[\d.,]* mi$/);

    await tabs.getByRole("link", { name: "Ridden" }).click();
    await expect(page).toHaveURL(/\/rides\?tab=ridden/);
    await expect(tabs.getByRole("link", { name: "Ridden" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { name: "No ridden rides yet" })).toBeVisible();
    await expect(page.getByTestId("passport-link")).toBeVisible();
    await expect(page.getByTestId("primary-nav").getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page");

    // The tabs hold still from page to page, and the bar is there to leave by (today's My rides has none on a phone).
    const ridden = (await tabs.boundingBox())!;
    await tabs.getByRole("link", { name: "Rides" }).click();
    await expect(page).toHaveURL(/\/explore/);
    await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
    expect(Math.abs((await tabs.boundingBox())!.y - ridden.y)).toBeLessThanOrEqual(2);
    await tabs.getByRole("link", { name: "Things" }).click();
    await expect(tabs.getByRole("link", { name: "Things" })).toHaveAttribute("aria-current", "page");
    // Four tabs and nothing cut off or scrolling sideways on the smallest phone.
    await page.setViewportSize({ width: 320, height: 568 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    for (const tab of await tabs.getByRole("link").all()) expect((await tab.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  });

  test("a saved ride is a row with its miles, and opens on the new home", async ({ page }) => {
    await page.goto("/rides?tab=saved&ui=next");
    await page.getByLabel("Import GPX, KML, or KMZ").setInputFiles({ name: "test.gpx", mimeType: "application/gpx+xml", buffer: Buffer.from(GPX) });
    await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
    await expect(page.getByTestId("next-planner")).toBeVisible();
    await page.goto("/rides?tab=saved");
    const row = page.getByRole("button", { name: "Open Lehigh test ride" });
    await expect(row).toBeVisible();
    await expect(row.getByTestId("row-miles")).toHaveText(/^2\d(\.\d)? mi$/);
    await row.click();
    await expect(page.getByTestId("next-planner")).toBeVisible();
  });
});
