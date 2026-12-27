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

    // It keeps its name.
    const nums = page.getByTestId("next-ride-card").first().locator(".og-next__nums");
    const card = page.getByTestId("next-ride-lead");
    await expect(card).toContainText("Lehigh test ride", { timeout: 20_000 });

    const before = (await nums.textContent()) ?? "";

    // Other rides leave from the rider, are not called by this ride's name, and one tap brings it back.
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation({ latitude: 40.1385, longitude: -75.4385 });
    await page.getByTestId("next-ask-open").click();
    const asked = page.waitForRequest((request) => request.url().includes("/api/route-plan") && request.method() === "POST");
    await page.getByTestId("next-ask-go").click();
    expect((await asked).postData()).toContain("40.1385");
    await expect(page.getByTestId("next-ask-open")).toContainText("2 h", { timeout: 20_000 });
    await expect(card).not.toContainText("Lehigh test ride");
    await page.getByTestId("next-go-back").click();
    await expect(card).toContainText("Lehigh test ride", { timeout: 20_000 });
    await expect(nums).toHaveText(before);
    await expect(page.getByTestId("next-go-back")).toHaveCount(0);
  });

  test("the X on a ride goes back to the plain map, and one tap undoes it", async ({ page }) => {
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation({ latitude: 40.1385, longitude: -75.4385 });
    await page.goto("/?ui=next");
    const lead = page.getByTestId("next-ride-lead");
    await expect(page.getByTestId("next-other")).toBeAttached({ timeout: 20_000 });
    const name = await lead.locator("strong").innerText();
    await page.getByTestId("next-close").click();
    await expect(lead).toHaveCount(0);
    await expect(page.getByTestId("next-find-rides")).toBeEnabled();
    await expect(page.getByTestId("next-close")).toHaveCount(0);
    await page.getByTestId("next-go-back").click();
    await expect(lead).toContainText(name, { timeout: 20_000 });
    await expect(page.getByTestId("next-go-back")).toHaveCount(0);
  });

  test("a tap meant for the button Start replaces does not start a ride", async ({ page }) => {
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation({ latitude: 40.1385, longitude: -75.4385 });
    // Pressed in the page the instant Start is there: a finger already on its way down.
    await page.addInitScript(() => {
      const watch = new MutationObserver(() => {
        const start = document.querySelector<HTMLButtonElement>('[data-testid="start-ride"]');
        if (start === null) return;
        watch.disconnect();
        setTimeout(() => { document.documentElement.dataset.pressed = "yes"; start.click(); }, 300);
      });
      watch.observe(document, { subtree: true, childList: true });
    });
    await page.goto("/?ui=next");
    await expect(page.locator("html")).toHaveAttribute("data-pressed", "yes", { timeout: 20_000 });
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.waitForTimeout(1_500);
    await expect(page.getByTestId("start-ride")).toBeVisible();
    await expect(page.getByTestId("ride-focus")).toHaveCount(0);
  });

  for (const way of ["the X", "a swipe"]) test(`"Go back to …" is put away with ${way}, and the plain map stays`, async ({ page }) => {
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation({ latitude: 40.1385, longitude: -75.4385 });
    await page.goto("/?ui=next");
    await expect(page.getByTestId("next-other")).toBeAttached({ timeout: 20_000 });
    await page.getByTestId("next-close").click();
    const back = page.getByTestId("next-go-back");
    await expect(back).toBeVisible();
    if (way === "the X") await page.getByTestId("next-note-away").click();
    else {
      const box = (await back.boundingBox())!;
      await page.mouse.move(box.x + 60, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 180, box.y + box.height / 2 + 4, { steps: 6 });
      await page.mouse.up();
    }
    await expect(back).toHaveCount(0);
    await expect(page.getByTestId("next-ride-lead")).toHaveCount(0);
    await expect(page.getByTestId("next-find-rides")).toBeEnabled();
  });

  test("a ride saved on the new home opens as saved, not as a second copy to save", async ({ page }) => {
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation({ latitude: 40.1385, longitude: -75.4385 });
    await page.goto("/?ui=next");
    const save = page.getByTestId("next-save");
    await expect(page.getByTestId("next-other")).toBeAttached({ timeout: 20_000 });
    const name = await page.getByTestId("next-ride-lead").locator("strong").innerText();
    await save.click();
    await expect(save).toHaveAttribute("aria-pressed", "true");
    await page.goto("/rides?tab=saved");
    await page.getByRole("button", { name: `Open ${name}` }).click();
    await expect(page.getByTestId("next-ride-lead")).toContainText(name, { timeout: 20_000 });
    await expect(save).toHaveAttribute("aria-pressed", "true");
  });
});
