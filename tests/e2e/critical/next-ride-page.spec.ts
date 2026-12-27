import { expect, test, type Page } from "@playwright/test";

/**
 * The redesign's page for one Library ride (`/?ui=next`): the home's map and
 * sheet, and one Start that starts the ride. Off unless asked for.
 */
interface Place { readonly lon: number; readonly lat: number }
/** Half an hour of highway from the sample ride's start. */
const FAR: Place = { lon: -105.52, lat: 39.46 };
const NEAR = { longitude: -75.1, latitude: 40.18, accuracy: 10 };

async function openRide(page: Page): Promise<void> {
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation(NEAR);
  await page.goto("/explore/sample-ridge-loop?ui=next");
  await expect(page.getByTestId("ride-page")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("ride-page-start")).toBeEnabled();
}

/** The last row of the ride's page: the sheet all the way up, then the row. */
async function openOnHome(page: Page): Promise<void> {
  await page.getByTestId("ride-page-grip").click();
  await page.getByTestId("ride-page-grip").click();
  await page.getByTestId("ride-page-open").click();
}

test.describe("a library ride's page in the redesign", () => {
  test.use({ viewport: { width: 440, height: 956 }, hasTouch: true });

  test("everyone else keeps today's page", async ({ page }) => {
    await page.goto("/explore/sample-ridge-loop");
    await expect(page.getByTestId("ride-this")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("ride-page")).toHaveCount(0);
  });

  test("one Start starts the ride, with no second screen to press Start on", async ({ page }) => {
    await openRide(page);
    const name = await page.getByRole("heading", { level: 1 }).innerText();
    await expect(page.getByTestId("ride-page-numbers")).toContainText(/\d+(\.\d)? mi/);
    // The whole answer is on the first screen: name, numbers, Start and the way back.
    for (const part of [page.getByRole("heading", { level: 1 }), page.getByTestId("ride-page-numbers"), page.getByTestId("ride-page-start"), page.getByRole("link", { name: "Back to the Library" })]) await expect(part).toBeInViewport({ ratio: 1 });
    await page.getByTestId("ride-page-start").click();
    await expect(page).toHaveURL(/\/ride$/, { timeout: 60_000 });
    await expect(page.getByTestId("ride-focus")).toBeVisible();
    await page.goto("/");
    await expect(page.getByTestId("next-ride-lead")).toContainText(name, { timeout: 20_000 });
  });

  for (const saved of [false, true]) test(`far from the start, the whole day is one plan: there, the ride and back${saved ? ", also once it is saved and opened again" : ""} (#532, #533)`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation({ longitude: FAR.lon, latitude: FAR.lat, accuracy: 10 });
    // The fixture router has one canned line; here every way must really join the two places it was asked for.
    await page.route("**/api/route-plan", async (route) => {
      const { request } = route.request().postDataJSON() as { request: { origin: Place; destination: Place } };
      const response = await route.fetch();
      const body = await response.json();
      for (const candidate of body.bundle?.candidates ?? []) Object.assign(candidate, {
        geometry: [request.origin, request.destination], distanceMeters: 60_000, durationSeconds: 3_600, speedLimits: undefined,
        instructions: [
          { text: "Head out", type: "depart", distanceMeters: 60_000, durationSeconds: 3_600, geometryIndex: 0 },
          { text: "Arrive", type: "finish", distanceMeters: 0, durationSeconds: 0, geometryIndex: 1 },
        ],
      });
      await route.fulfill({ response, json: body });
    });
    await page.goto("/explore/sample-ridge-loop?ui=next");
    await page.getByTestId("approach-open").click();
    await expect(page.getByTestId("approach-fastest")).toContainText("mi");
    await page.getByTestId("approach-twisty").click();
    await expect(page.getByTestId("approach-day")).toContainText(/At the start .*Ride done /);
    await page.getByTestId("way-back-open").click();
    await page.getByTestId("way-back-fastest").click();
    await expect(page.getByTestId("approach-day")).toContainText("Back here");
    const asked: { origin?: unknown; profile?: string }[] = [];
    page.on("request", (request) => { if (request.url().endsWith("/api/route-plan")) asked.push(JSON.parse(request.postData() ?? "{}") as typeof asked[number]); });
    if (saved) {
      const name = await page.getByRole("heading", { level: 1 }).innerText();
      await page.getByTestId("ride-page-save").click();
      await expect(page.getByTestId("ride-page-save")).toHaveAttribute("aria-pressed", "true");
      // Another day: only what the phone keeps is left.
      await page.evaluate(() => window.sessionStorage.clear());
      await page.goto("/rides?tab=saved");
      await page.getByRole("button", { name: `Open ${name}` }).click();
      await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
      await page.getByTestId("start-ride").click();
    } else await page.getByTestId("ride-page-start").click();
    await expect(page.getByTestId("ride-focus")).toBeVisible({ timeout: 60_000 });
    // The ride screen asks for the very ways that were picked, from where the rider is now.
    let step = 0;
    await expect.poll(async () => {
      // A phone keeps reporting where it is; one old fix is not enough to plan from.
      step += 1;
      await page.context().setGeolocation({ longitude: FAR.lon, latitude: FAR.lat + step * 0.00001, accuracy: 10 });
      return JSON.stringify(asked);
    }, { timeout: 20_000 }).toContain("motorcycle_twisty");
    expect(JSON.stringify(asked)).toContain("motorcycle_fastest");
    await expect(page.getByTestId("ride-focus")).toContainText("then the way back", { timeout: 20_000 });
  });

  test("Start stops at a closed road until the rider has read it", async ({ page }) => {
    const unknown = { value: null, status: "unknown", confidence: null, provenance: [] };
    await page.route("**/api/ride-check", (route) => route.fulfill({ json: { closures: unknown, access: unknown, notices: [{ code: "road-closure-reported", message: "Mill Road reported closed: bridge out.", mile: 12 }] } }));
    await openRide(page);
    await expect(page.locator("#ride-page-warning")).toContainText("Mile 12: Mill Road reported closed");
    await page.getByTestId("ride-page-start").click();
    const gate = page.getByTestId("road-gate");
    await expect(gate).toContainText("Mill Road reported closed");
    await expect(page.getByTestId("road-gate-none")).toBeVisible();
    await page.getByTestId("road-gate-no").click();
    await expect(gate).toHaveCount(0);
    await expect(page.getByTestId("ride-page-start")).toBeEnabled();
    await page.getByTestId("ride-page-start").click();
    await page.getByTestId("road-gate-anyway").click();
    // Said once: the home it passes through does not ask the same thing again.
    await expect(page).toHaveURL(/\/ride$/, { timeout: 60_000 });
    await expect(page.getByTestId("ride-focus")).toBeVisible();
  });

  test("Start never runs over a ride that is still open", async ({ page }) => {
    await openRide(page);
    await page.getByTestId("ride-page-start").click();
    await expect(page.getByTestId("ride-focus")).toBeVisible({ timeout: 60_000 });
    await openRide(page);
    await page.getByTestId("ride-page-start").click();
    await expect(page.getByRole("alert").filter({ hasText: "still open" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("next-starting")).toHaveCount(0);
    await expect(page).toHaveURL(/\/$/);
    // It stays put: the refused start does not try again by itself.
    await page.reload();
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.waitForTimeout(1_500);
    await expect(page).toHaveURL(/\/$/);
  });

  /** Every stored line gone: what a full phone or an older version leaves behind. */
  const dropLines = (page: Page): Promise<void> => page.evaluate(async () => {
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const open = indexedDB.open(name!); open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); });
      if (db.objectStoreNames.contains("geometry")) await new Promise((resolve) => { const change = db.transaction("geometry", "readwrite"); change.objectStore("geometry").clear(); change.oncomplete = resolve; });
      db.close();
    }
  });

  test("other pages never cost the ride on the home its line", async ({ page }) => {
    await openRide(page);
    await openOnHome(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    for (const path of ["/explore", "/settings", "/rides", "/passport"]) {
      await page.goto(path);
      await page.waitForTimeout(1_500);
    }
    await page.goto("/");
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  });

  test("a ride whose line is gone from the phone is planned again, never stuck", async ({ page }) => {
    await openRide(page);
    await openOnHome(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.goto("/settings");
    await dropLines(page);
    await page.goto("/");
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 40_000 });
  });

  test("Resume goes back to the open ride while the home has nothing to plan with", async ({ page }) => {
    await openRide(page);
    await page.getByTestId("ride-page-start").click();
    await expect(page.getByTestId("ride-focus")).toBeVisible({ timeout: 60_000 });
    await dropLines(page);
    await page.route("**/api/route-plan", (route) => route.abort());
    await page.goto("/");
    const resume = page.getByTestId("start-ride").or(page.getByTestId("next-resume"));
    await expect(resume).toHaveText(/Resume|Go back to it/, { timeout: 20_000 });
    await expect(resume).toBeEnabled();
    await resume.click();
    await expect(page).toHaveURL(/\/ride$/);
  });

  test("back on the map before the first GPS fix the ride waits, and its Resume is the only one", async ({ page }) => {
    await openRide(page);
    // No fix ever comes (a garage): the ride screen never gets to use up the "start by itself" note.
    await page.context().setGeolocation(null);
    await page.getByTestId("ride-page-start").click();
    await expect(page.getByTestId("ride-focus")).toBeVisible({ timeout: 60_000 });
    await page.goto("/");
    await expect(page.getByTestId("start-ride")).toHaveText("Resume", { timeout: 20_000 });
    await expect(page.getByTestId("start-ride")).toBeEnabled();
    await page.waitForTimeout(2_000);
    await expect(page, "it does not start itself again").toHaveURL(/\/$/);
    await page.getByTestId("start-ride").click();
    await expect(page).toHaveURL(/\/ride$/);
    await expect(page.getByTestId("ride-focus")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("ride-metric-strip").or(page.getByTestId("ride-maneuver")).first()).toBeVisible();
    await page.waitForTimeout(1_500);
    await expect(page.getByTestId("ride-card-resume")).toHaveCount(0);
  });

  test("the ride opens on the home as itself, never as a nameless one first", async ({ page }) => {
    await openRide(page);
    const name = await page.getByRole("heading", { level: 1 }).innerText();
    const ground = (await page.getByTestId("ride-page-numbers").locator("> span").last().innerText()).trim();
    await page.getByTestId("ride-page-grip").click();
    const details = page.getByTestId("ride-page-details");
    await expect(details).toContainText("Closures not checked for this ride");
    // Climbs come first, as they do for a ride the home planned.
    await expect(details.getByTestId("elevation-profile")).toBeVisible();
    await page.evaluate(() => {
      const seen: string[] = []; Object.assign(window, { seen });
      new MutationObserver(() => document.querySelectorAll('[data-testid="next-ride-lead"] strong, .og-next__problem').forEach((element) => { const text = element.textContent ?? ""; if (!seen.includes(text)) seen.push(text); }))
        .observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await page.getByTestId("ride-page-grip").click();
    await page.getByTestId("ride-page-open").click();
    await expect(page.getByTestId("next-ride-lead")).toContainText(name, { timeout: 20_000 });
    await expect(page.getByTestId("next-ride-lead")).toContainText(ground, { ignoreCase: true });
    await expect(page.getByTestId("start-ride")).toBeEnabled();
    expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([name]);
  });

  test("a stop is added from the ride's own page: one tap opens the stop search on that ride (#533)", async ({ page }) => {
    await page.route("**/api/geocode/along", async (route) => {
      const { line } = route.request().postDataJSON() as { line: [number, number][] };
      const [lon, lat] = line[Math.floor(line.length / 2)]!;
      await route.fulfill({ json: { places: [{ id: "og:1", label: "Wawa, Ottsville, PA", name: "Wawa", context: "8 Durham Rd, Ottsville, PA", coordinate: { lat, lon }, provider: "opengravel", kind: "shop", alongMeters: 9_000 }] } });
    });
    await openRide(page);
    await page.getByTestId("ride-page-add-stop").click();
    const where = page.getByTestId("next-where");
    await expect(where.getByRole("button", { name: "Stop on this ride" })).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
    await where.getByRole("combobox").fill("wawa");
    await where.getByRole("option", { name: /Wawa/ }).first().click();
    await expect(where).toHaveCount(0);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("next-grip").click();
    await expect(page.getByTestId("next-details")).toContainText("Wawa");
    // Asked for once: a reload is the plain home.
    await page.reload();
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await expect(page.getByTestId("next-where")).toHaveCount(0);
  });

  test("leaving at another time keeps the ride's own line", async ({ page }) => {
    await openRide(page);
    await openOnHome(page);
    const card = page.getByTestId("next-ride-card").first();
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    const [id, numbers] = [await card.getAttribute("data-route-id"), await card.locator(".og-next__nums").innerText()];
    let planned = 0;
    page.on("request", (request) => { if (request.url().includes("/api/route-plan")) planned += 1; });
    // All the way up: half open, an answer about the weather can push the times below the edge.
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-grip").click();
    const leave = page.getByTestId("next-details").getByRole("group", { name: "Leave" });
    await leave.getByRole("radio", { name: /9 AM/ }).check();
    const lead = page.getByTestId("next-ride-lead");
    await expect(lead).toContainText(/Leaves .+ 9 AM/);
    await leave.getByRole("radio", { name: "Now" }).check();
    await expect(lead).not.toContainText("Leaves");
    // Longer than the planner waits before it plans a changed ride again.
    await page.waitForTimeout(1_500);
    expect(planned).toBe(0);
    expect(await card.getAttribute("data-route-id")).toBe(id);
    expect(await card.locator(".og-next__nums").innerText()).toBe(numbers);
  });

  test("a finger on the card or on Start pulls the sheet up, not only the handle", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "touches are injected over CDP");
    // QA 2026-12-22, iPhone simulator: the phone kept the swipe for scrolling and the sheet stayed down.
    const cdp = await page.context().newCDPSession(page);
    const pullUp = async (testId: string): Promise<void> => {
      const box = (await page.getByTestId(testId).first().boundingBox())!;
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let step = 1; step <= 12; step += 1) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - step * 22 }] }); await page.waitForTimeout(16); }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    for (const part of ["ride-page-numbers", "ride-page-start"]) {
      await openRide(page);
      await expect(page.getByTestId("ride-page")).toHaveAttribute("data-sheet", "low");
      await pullUp(part);
      await expect(page.getByTestId("ride-page")).not.toHaveAttribute("data-sheet", "low");
    }
    await expect(page).toHaveURL(/explore/);
    await page.goto("/");
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await pullUp("start-ride");
    await expect(page.getByTestId("next-planner")).not.toHaveAttribute("data-sheet", "low");
  });

  test("it fits the smallest phone, and Save keeps the ride", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await openRide(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByTestId("ride-page-start")).toBeInViewport({ ratio: 1 });
    const save = page.getByTestId("ride-page-save");
    await save.click();
    await expect(save).toHaveAttribute("aria-pressed", "true");
    const name = await page.getByRole("heading", { level: 1 }).innerText();
    await page.goto("/rides?tab=saved");
    await expect(page.getByRole("button", { name: `Open ${name}` })).toBeVisible();
  });
});
