import { expect, test, type Page } from "@playwright/test";

import type { RoutePlanRequestBody, RoutePlanSuccessBody } from "../../../src/application/planner/ports/route-plan-contract";
import { encodeLine } from "@/application/route-library/geometry";
import { encodeIndex } from "@/application/route-library/index-codec";

import { contrastRatio } from "../../helpers/contrast";
import { clickMapAtCoordinate, dragMap, placeEndpoint, settledExtent } from "./map-helpers";

/**
 * The home: it opens with rides
 * from where the rider is, one tap from Start, on the same ride today's planner
 * holds. Runs on the labelled route-plan fixture and the empty basemap.
 */

const RIDER = { latitude: 40.1385, longitude: -75.4385 };

async function openNext(page: Page): Promise<void> {
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation(RIDER);
  await page.goto("/");
  await expect(page.getByTestId("next-planner")).toBeVisible();
}

const cards = (page: Page) => page.getByTestId("next-ride-card");

const toHex = (rgb: string) => `#${rgb.match(/\d+/g)!.slice(0, 3).map((part) => Number(part).toString(16).padStart(2, "0")).join("")}`;

/** On a phone the answer changes in iOS Settings; Playwright's Safari keeps the first one for the life of the page. */
const LATE_YES = "this browser cannot change its mind about location while a page is open";

test.describe("the redesigned home", () => {
  test.use({ viewport: { width: 440, height: 956 }, hasTouch: true });

  test("is what a new rider opens, and the planner behind it has an address a reload keeps", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("next-planner")).toBeVisible();
    await page.goto("/?edit");
    await expect(page.getByTestId("next-return")).toBeVisible({ timeout: 20_000 });
    await page.reload();
    await expect(page.getByTestId("next-return")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("next-return").click();
    await expect(page.getByTestId("next-planner")).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
  });

  test("Ride in the menu leaves the planner, and Back returns to it", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/?edit");
    await expect(page.getByTestId("next-return")).toBeVisible({ timeout: 20_000 });
    await page.getByRole("navigation").getByRole("link", { name: "Ride", exact: true }).first().click();
    await expect(page.getByTestId("next-planner")).toBeVisible();
    await expect(page.getByTestId("next-return")).toHaveCount(0);
    await page.goBack();
    await expect(page.getByTestId("next-return")).toBeVisible({ timeout: 20_000 });
  });

  test("opens with rides, and Start is one tap", async ({ page }) => {
    await openNext(page);
    await expect(cards(page).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("next-ask-open")).toContainText("2 h");
    const start = page.getByTestId("start-ride");
    await expect(start).toBeEnabled({ timeout: 20_000 });
    expect((await start.boundingBox())!.height).toBeGreaterThanOrEqual(56);
    // A shared reset rule once outranked the button's own and left dark ink on copper.
    const look = await start.evaluate((node) => {
      const style = getComputedStyle(node);
      return { ink: style.color, copper: style.backgroundColor, weight: style.fontWeight };
    });
    expect(contrastRatio(toHex(look.ink), toHex(look.copper))).toBeGreaterThanOrEqual(4.5);
    expect(look.weight).toBe("800");
    await start.click();
    await expect(page).toHaveURL(/\/ride$/);
  });

  test("a ride said in one line is the ride asked for, and its stop is picked from real places (#534)", async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
    await page.getByTestId("next-ask-open").click();
    await page.getByTestId("next-say").fill("three hours of twisty roads, stop for coffee");
    await expect(page.getByTestId("next-say-heard")).toHaveText("3 h · Twisty pavement · Coffee stop, you pick where");
    await page.getByTestId("next-ask-go").click();
    await expect(page.getByTestId("next-ask-open")).toContainText("3 h");
    await page.getByTestId("next-wanted-stop").click({ timeout: 20_000 });
    await expect(page.getByTestId("next-where").getByRole("combobox")).toHaveValue("coffee");
    await expect(page.getByRole("button", { name: "Stop on this ride" })).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Back to the map" }).click();
    await page.getByRole("button", { name: "No stop" }).click();
    await expect(page.getByTestId("next-wanted-stop")).toHaveCount(0);
  });

  test("words change the ride there is: a stop alone keeps it, and shorter makes it shorter (#534)", async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
    const card = page.getByTestId("next-ride-card").first();
    const id = await card.getAttribute("data-route-id");
    await page.getByTestId("next-ask-open").click();
    await page.getByTestId("next-say").fill("add gas");
    await page.getByTestId("next-ask-go").click();
    await expect(page.getByTestId("next-where").getByRole("combobox")).toHaveValue("gas");
    await page.getByTestId("next-where").getByRole("button", { name: "Back to the map" }).click();
    expect(await card.getAttribute("data-route-id")).toBe(id);
    await page.getByTestId("next-ask-open").click();
    await page.getByTestId("next-say").fill("shorter");
    await expect(page.getByTestId("next-say-heard")).toContainText("1 h");
    await page.getByTestId("next-ask-go").click();
    await expect(page.getByTestId("next-ask-open")).toContainText("1 h");
  });

  test("a trip said in one line: the place is picked, then its stop, and the words go on changing it (#534)", async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
    const say = async (words: string): Promise<void> => {
      await page.getByTestId("next-ask-open").click();
      await page.getByTestId("next-say").fill(words);
      await page.getByTestId("next-ask-go").click();
    };
    const where = page.getByTestId("next-where");
    await say("take me to Hawk Mountain, the curvy way, then gas");
    await expect(where.getByRole("combobox")).toHaveValue("Hawk Mountain");
    // Named by what it asks for: a loop the home was still thinking up can go out in between.
    const planned = page.waitForRequest((request) => request.url().endsWith("/api/route-plan") && (request.postData() ?? "").includes("mostly-pavement"));
    await page.getByTestId("next-place-search-results").getByTestId("place-option").first().click();
    await planned;
    await expect(page.getByTestId("next-ask-open")).toContainText("Hawk Mountain", { timeout: 20_000 });
    await page.getByTestId("next-wanted-stop").click({ timeout: 20_000 });
    await expect(where.getByRole("combobox")).toHaveValue("gas");
    await page.getByTestId("next-place-search-results").getByTestId("place-option").first().click();
    await expect(where).toHaveCount(0);
    await expect(page.getByTestId("next-wanted-stop")).toHaveCount(0);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    const dirt = page.waitForRequest((request) => request.url().endsWith("/api/route-plan"));
    await say("more gravel");
    expect((await dirt).postData()).toContain("dirt-preferred");
    await expect(page.getByTestId("next-ask-open")).toContainText("Hawk Mountain", { timeout: 20_000 });
    const without = page.waitForRequest((request) => request.url().endsWith("/api/route-plan"));
    await say("skip the gas");
    expect(((await without).postDataJSON() as { request: { stops?: unknown[] } }).request.stops ?? []).toHaveLength(0);
  });

  test("several places said in one line are picked one by one, then planned once in that order (#534)", async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
    const trips: { stops?: { label?: string }[] }[] = [];
    page.on("request", (request) => {
      if (!request.url().endsWith("/api/route-plan")) return;
      const { request: asked } = request.postDataJSON() as { request: { stops?: { label?: string }[] } };
      if ((asked.stops ?? []).length > 0) trips.push(asked);
    });
    await page.getByTestId("next-ask-open").click();
    await page.getByTestId("next-say").fill("take me to Allentown, then Hawk Mountain, then Jim Thorpe");
    await expect(page.getByTestId("next-say-heard")).toContainText("To Allentown, then Hawk Mountain, then Jim Thorpe, you pick which");
    await page.getByTestId("next-ask-go").click();
    const field = page.getByTestId("next-where").getByRole("combobox");
    for (const [words, step] of [["Allentown", "Place 1 of 3, then Hawk Mountain, Jim Thorpe"], ["Hawk Mountain", "Place 2 of 3, then Jim Thorpe"], ["Jim Thorpe", "Place 3 of 3"]] as const) {
      await expect(page.getByTestId("next-where-step")).toHaveText(step);
      await expect(field).toHaveValue(words);
      await page.getByTestId("next-place-search-results").getByTestId("place-option").first().click();
    }
    await expect(page.getByTestId("next-where")).toHaveCount(0);
    await expect.poll(() => trips.length, { timeout: 20_000 }).toBeGreaterThan(0);
    expect(trips[0]?.stops).toHaveLength(2);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  });

  test("the long way to a place is asked for with the extra time its roads need", async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
    await page.getByTestId("next-ask-open").click();
    await page.getByTestId("next-say").fill("take the long way to Hawk Mountain");
    await expect(page.getByTestId("next-say-heard")).toHaveText("To Hawk Mountain, you pick which · Extra time for good roads");
    await page.getByTestId("next-ask-go").click();
    const asked = page.waitForRequest((request) => request.url().endsWith("/api/route-plan"));
    await page.getByTestId("next-place-search-results").getByTestId("place-option").first().click();
    expect(((await asked).postDataJSON() as { request: { options: { rideBudget?: string } } }).request.options.rideBudget).toBe("scenic");
    await expect(page.getByTestId("next-longer")).toContainText("extra time", { timeout: 20_000 });
  });

  test("says so when a ride starts somewhere else than the rider stands", async ({ page }) => {
    const notice = "Starts 0.2 mi away. The road at your start isn't open to motorcycles.";
    await page.route("**/api/route-plan", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const candidate of body.bundle?.candidates ?? []) candidate.warnings = [...candidate.warnings, { id: "start:moved", code: "start-moved", severity: "warning", message: notice }];
      await route.fulfill({ response, json: body });
    });
    await openNext(page);
    await expect(page.getByTestId("next-notice")).toHaveText(notice, { timeout: 20_000 });
    await expect(page.getByTestId("start-ride")).toBeInViewport({ ratio: 1 });
    // The second answer may still be on its way.
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("where no loops are made it says so and offers the library, not another try", async ({ page }) => {
    // Ithaca, 2026-12-23: "try a shorter ride time", which could never work.
    await page.route("**/api/route-plan", (route) => route.fulfill({
      status: 422, contentType: "application/json",
      body: JSON.stringify({ error: { code: "outside-coverage", message: "Loops are planned only in the Mid-Atlantic for now, New York to northern Virginia.", recoverable: false } }),
    }));
    await openNext(page);
    await expect(page.getByTestId("next-empty")).toContainText("No loops here yet", { timeout: 20_000 });
    await expect(page.getByTestId("next-find-rides")).toHaveCount(0);
    await page.getByTestId("next-library-near").click();
    await expect(page).toHaveURL(/\/explore$/);
  });

  test("the Library and back shows the same rides without planning them again", async ({ page }) => {
    // QA 2026-12-22: coming back took 5.6 s, for the rides that had just been on screen.
    let asked = 0;
    let answered = 0;
    const plans = (url: string): boolean => url.endsWith("/api/route-plan");
    page.on("request", (request) => { if (plans(request.url())) asked += 1; });
    page.on("requestfinished", (request) => { if (plans(request.url())) answered += 1; });
    await openNext(page);
    await expect(cards(page).first()).toBeVisible({ timeout: 20_000 });
    // The first ride, then the rest of the set.
    await expect.poll(() => answered).toBe(2);
    // The sunset line counts minutes from now, so it may tick over in between.
    const shown = async (): Promise<string[]> => (await cards(page).allInnerTexts()).map((text) => text.replace(/.* after sunset\n?/, ""));
    const before = await shown();
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Library" }).click();
    await expect(page).toHaveURL(/\/explore/);
    await page.getByRole("link", { name: "Ride", exact: true }).click();
    await expect(cards(page).first()).toBeVisible();
    await expect.poll(shown).toEqual(before);
    expect(asked).toBe(2);
    // "Show other rides" is still a new plan.
    await page.getByTestId("next-other").click();
    await expect.poll(() => asked).toBeGreaterThan(2);
  });

  test("never shows today's planner on the way in", async ({ page }) => {
    // Seen on the iPhone, 2026-12-23: a third of a second of the old search bar.
    await page.addInitScript(() => {
      const seen: string[] = [];
      Object.assign(window, { __seen: seen });
      const look = (): void => {
        const old = document.querySelector(".og-planner");
        if (old !== null && getComputedStyle(old).visibility === "visible") seen.push("today's planner");
        requestAnimationFrame(look);
      };
      look();
    });
    await openNext(page);
    expect(await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen)).toEqual([]);
  });

  test("opens on rides without offering a button in between", async ({ page }) => {
    await page.addInitScript(() => {
      const seen: string[] = [];
      Object.assign(window, { __seen: seen });
      new MutationObserver(() => {
        const button = document.querySelector<HTMLButtonElement>("[data-testid=next-find-rides]:not([disabled])");
        if (button !== null) seen.push(button.innerText);
      }).observe(document, { childList: true, subtree: true, attributes: true });
    });
    await openNext(page);
    await expect(cards(page).first()).toBeVisible({ timeout: 20_000 });
    expect(await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen)).toEqual([]);
  });

  test("the first map has rides on it, and a tap on one opens its page", async ({ page }) => {
    const id = "sample-ridge-loop";
    const line = Array.from({ length: 21 }, (_, step) => ({ lon: -76.4 + step * 0.05, lat: 40.8 }));
    await page.route("**/api/route-library/opening", (route) => route.fulfill({ json: { rides: [{ id, gravel: true, line: encodeLine(line) }, { id: "road", gravel: false, line: encodeLine(line.map(p => ({ ...p, lat: 41.2 }))) }] } }));
    await page.goto("/");
    const group = page.getByRole("group", { name: "Rides on the map" });
    await expect(group.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("next-empty")).toContainText("2 rides to explore");
    await group.getByRole("button", { name: "Gravel" }).click();
    await expect(page.getByTestId("next-empty")).toContainText("1 ride to explore");
    await expect(group.getByRole("button", { name: "Gravel" })).toHaveAttribute("aria-pressed", "true");
    await clickMapAtCoordinate(page, line[10]!);
    await expect(page).toHaveURL(new RegExp(`/explore/${id}$`));
  });

  test("asks for location only when the rider taps", async ({ page, browserName }) => {
    test.skip(browserName === "webkit", LATE_YES);
    await page.goto("/");
    await expect(page.getByTestId("next-empty")).toBeVisible();
    // Refused: say why, and offer another way to start.
    await page.getByTestId("next-find-rides").click();
    await expect(page.getByTestId("next-pick-start")).toBeVisible();
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation(RIDER);
    await page.getByTestId("next-find-rides").click();
    await expect(cards(page).first()).toBeVisible({ timeout: 20_000 });
  });

  test("the arrow says why it can't find the rider, and centres on them when it can, even after a pan (#513)", async ({ page, browserName }) => {
    test.skip(browserName === "webkit", LATE_YES);
    await page.goto("/");
    await expect(page.getByTestId("next-empty")).toBeVisible();
    await settledExtent(page);
    // No permission: a line that says so, never a silent button.
    await page.getByTestId("next-find").click();
    await expect(page.getByTestId("next-locate-failure")).toContainText("Location is off");
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation(RIDER);
    // The rider has looked around first: the arrow still brings the map back to them.
    await dragMap(page, { x: 0.5, y: 0.3 }, { dx: -160, dy: 90 });
    await page.getByTestId("next-find").click();
    await expect(page.getByTestId("next-locate-failure")).toHaveCount(0);
    await expect.poll(async () => {
      const at = await settledExtent(page);
      return at.minLon < RIDER.longitude && RIDER.longitude < at.maxLon && at.minLat < RIDER.latitude && RIDER.latitude < at.maxLat && at.maxLon - at.minLon < 0.5;
    }, { timeout: 15_000 }).toBe(true);
  });

  test("a rider who has gone somewhere else gets loops from there, not from last time's start", async ({ page }) => {
    // The iPhone app, 2026-12-23: in Nazareth it offered loops from Norristown, 45 miles away.
    await openNext(page);
    await expect(cards(page).first()).toBeVisible({ timeout: 20_000 });
    const starts: string[] = [];
    page.on("request", (request) => { if (request.url().includes("/api/route-plan")) starts.push(request.postData() ?? ""); });
    await page.addInitScript(() => { const real = Date.now.bind(Date); Date.now = () => real() + 3_600_000; });

    // An hour later in the same place: the same rides, nothing planned again.
    await page.reload();
    await expect(cards(page).first()).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1_500);
    expect(starts.filter((body) => body.includes("40.76"))).toHaveLength(0);

    await page.context().setGeolocation({ latitude: 40.7639, longitude: -75.2933 });
    await page.reload();
    await expect.poll(() => starts.some((body) => body.includes("40.7639")), { timeout: 20_000 }).toBe(true);
    await expect(cards(page).first()).toBeVisible({ timeout: 20_000 });
  });

  for (const days of [0.8, 2]) test(`a trip left alone for ${days} days ${days > 1 ? "makes room for rides from here" : "is still there"}`, async ({ page }) => {
    // Owner, 2026-12-27: "the app does a good job of remembering last route but sometimes its too good".
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("next-where-open").click();
    await page.getByRole("combobox").fill("Jim Thorpe");
    await page.getByTestId("place-option").first().click();
    const lead = page.getByTestId("next-ride-lead");
    await expect(lead).toContainText("Jim Thorpe", { timeout: 20_000 });
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.waitForTimeout(1_000);
    await page.addInitScript((ahead) => { const real = Date.now.bind(Date); Date.now = () => real() + ahead; }, days * 86_400_000);
    await page.reload();
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    if (days < 1) return expect(lead).toContainText("Jim Thorpe");
    await expect(lead).not.toContainText("Jim Thorpe");
    await page.getByTestId("next-go-back").click();
    await expect(lead).toContainText("Jim Thorpe", { timeout: 20_000 });
  });

  test("opening on last time's ride keeps one screen and one map", async ({ page }) => {
    // The whole planner was built a second time as the saved ride came in: the map
    // flashed, and what a rider had started doing was gone.
    await openNext(page);
    await expect(cards(page).first()).toBeVisible({ timeout: 20_000 });
    await page.addInitScript(() => {
      const maps = new Set<Element>();
      const look = (): void => { document.querySelectorAll(".og-map").forEach((map) => maps.add(map)); document.documentElement.dataset["mapsSeen"] = String(maps.size); };
      new MutationObserver(look).observe(document, { childList: true, subtree: true });
    });
    await page.reload();
    await expect(cards(page).first()).toBeVisible({ timeout: 20_000 });
    await settledExtent(page);
    await expect(page.locator("html")).toHaveAttribute("data-maps-seen", "1");
  });

  test("a trip is named after the place it goes to", async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("next-where-open").click();
    await page.getByRole("combobox").fill("Jim Thorpe");
    await page.getByTestId("place-option").first().click();
    await expect(page.getByTestId("next-ride-lead").locator("strong")).toHaveText("Jim Thorpe", { timeout: 20_000 });
  });

  test("a toll bridge that saves the trip real miles is offered, and taken off again", async ({ page }) => {
    await page.route("**/api/toll-way", (route) => route.fulfill({ json: { road: "Milford-Montague Toll Bridge", extraMeters: 81_529, extraSeconds: 5_417 } }));
    const asked: string[] = [];
    await page.route("**/api/route-plan", async (route) => {
      const policy = (route.request().postDataJSON() as RoutePlanRequestBody).request.options.tollPolicy;
      asked.push(policy);
      const response = await route.fetch();
      const body = await response.json();
      if (policy !== "avoid") for (const candidate of body.bundle?.candidates ?? []) candidate.warnings = [...candidate.warnings, { id: "toll", code: "toll-on-route", severity: "warning", message: "Has a toll" }];
      await route.fulfill({ response, json: body });
    });
    await openNext(page);
    await expect(cards(page).first()).toBeVisible({ timeout: 20_000 });
    const toll = page.getByTestId("next-toll");
    // A loop never needs a toll road, so it is never asked about.
    await expect(toll).toHaveCount(0);
    await page.getByTestId("next-where-open").click();
    await page.getByRole("combobox").fill("Jim Thorpe");
    await page.getByTestId("place-option").first().click();
    await expect(toll).toContainText("Milford-Montague Toll Bridge saves about 51 mi", { timeout: 20_000 });
    await expect(page.getByTestId("start-ride")).toBeInViewport({ ratio: 1 });
    await toll.getByRole("button", { name: "Take it" }).click();
    await expect(toll).toContainText("has a toll. Without it: about 51 mi more", { timeout: 20_000 });
    expect(asked.at(-1)).toBe("allow-with-warning");
    await toll.getByRole("button", { name: "Avoid it" }).click();
    await expect(toll).toContainText("saves about 51 mi", { timeout: 20_000 });
    expect(asked.at(-1)).toBe("avoid");
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("a longer ride with the roads asked for is offered, taken, and given back", async ({ page }) => {
    const asked: (string | undefined)[] = [];
    await page.route("**/api/route-plan", async (route) => {
      const budget = (route.request().postDataJSON() as RoutePlanRequestBody).request.options.rideBudget;
      asked.push(budget);
      const response = await route.fetch();
      const body = await response.json();
      if (budget !== "scenic") for (const candidate of body.bundle?.candidates ?? []) candidate.warnings = [...candidate.warnings, { id: "ride:longer", code: "longer-ride", severity: "info", message: "11 mi of dirt road if you ride 39 min longer." }];
      await route.fulfill({ response, json: body });
    });
    await openNext(page);
    await expect(cards(page).first()).toBeVisible({ timeout: 20_000 });
    const longer = page.getByTestId("next-longer");
    // A loop already has its own time.
    await expect(longer).toHaveCount(0);
    const go = async (place: string) => {
      await page.getByTestId("next-where-open").click();
      await page.getByRole("combobox").fill(place);
      await page.getByTestId("place-option").first().click();
    };
    await go("Jim Thorpe");
    await expect(longer).toContainText("11 mi of dirt road if you ride 39 min longer.", { timeout: 20_000 });
    await expect(page.getByTestId("start-ride")).toBeInViewport({ ratio: 1 });
    await longer.getByRole("button", { name: "Take it" }).click();
    await expect(longer).toContainText("extra time for its roads", { timeout: 20_000 });
    expect(asked.at(-1)).toBe("scenic");
    await longer.getByRole("button", { name: "Shorter" }).click();
    await expect(longer).toContainText("39 min longer", { timeout: 20_000 });
    expect(asked.at(-1)).toBe("balanced");
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("a road typed in the search finds the ready-made ride on it, above the places", async ({ page }) => {
    await page.route("**/api/route-library/manifest", (route) => route.fulfill({ json: { version: "t1" } }));
    await page.route("**/api/route-library/t1/index.json*", (route) => route.fulfill({ json: encodeIndex({ version: "t1", precision: 5, sources: ["BestBikingRoads"], stateCounts: { PA: 1 },
      rows: [{ id: "pa-611", n: "Route 611 North", k: "road", t: "twisty", q: 5, mi: 38, st: ["PA"], p: [40.69, -75.21], pp: "start", bb: null, f: 0, s: 0, c: null, sf: null }] }) }));
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("next-where-open").click();
    await page.getByRole("combobox").fill("rt 611");
    await expect(page.getByTestId("next-rides-named").getByRole("link")).toHaveAttribute("href", "/explore/pa-611");
    await page.getByRole("combobox").fill("gas");
    await expect(page.getByTestId("next-rides-named")).toHaveCount(0);
  });

  test("choosing another card chooses that ride", async ({ page }) => {
    await openNext(page);
    await expect(cards(page).nth(1)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("next-other")).toBeAttached({ timeout: 20_000 });
    await expect(cards(page).first()).toHaveAttribute("aria-pressed", "true");
    // Every ride is on screen to be compared: nothing to swipe for, and a tap is the choice.
    const before = await page.getByTestId("next-ride-lead").locator("strong").innerText();
    const width = page.viewportSize()!.width;
    for (const card of await cards(page).all()) {
      const box = (await card.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    await cards(page).nth(1).click();
    await expect(cards(page).nth(1)).toHaveAttribute("aria-pressed", "true");
    await expect(cards(page).first()).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("next-ride-lead").locator("strong")).not.toHaveText(before);
  });

  for (const act of ["reading about", "saving"] as const) {
    test(`${act} a ride keeps it when a better one turns up later`, async ({ page }) => {
      // QA 2026-12-22: a rider read about one ride, and Save and Start took another that had just come in.
      let letIn: () => void = () => undefined;
      const later = new Promise<void>((resolve) => { letIn = resolve; });
      let full = false;
      await page.route("**/api/route-plan", async (route) => {
        const asked = route.request().postDataJSON() as { request: { options: { includeAlternatives: boolean } } };
        const response = await route.fetch();
        if (!asked.request.options.includeAlternatives) return route.fulfill({ response });
        const body = await response.json() as { bundle: { candidates: { id: string }[]; roles: Record<string, string | null>; selectedRouteId: string } };
        const other = body.bundle.candidates.find((candidate) => candidate.id !== body.bundle.selectedRouteId)!.id;
        body.bundle.selectedRouteId = other;
        body.bundle.roles["best-ride"] = other;
        await later;
        await route.fulfill({ response, json: body });
        full = true;
      });
      await openNext(page);
      const lead = cards(page).first();
      await expect(lead).toBeVisible({ timeout: 20_000 });
      // The lead's time and miles read the same at either height of the sheet; the switch row below does not.
      const miles = async (): Promise<string> => (await page.getByTestId("next-ride-lead").locator(".og-next__big").textContent()) ?? "";
      const read = await miles();
      if (act === "saving") {
        await page.getByTestId("next-save").click();
        await expect(page.getByTestId("next-save")).toHaveAttribute("aria-pressed", "true");
      } else {
        await page.getByTestId("next-grip").click();
        await expect(page.getByTestId("next-planner")).toHaveAttribute("data-sheet", "mid");
      }
      letIn();
      await expect.poll(() => full).toBe(true);
      await expect(page.getByTestId("next-other")).toBeAttached({ timeout: 20_000 });
      expect(await miles()).toBe(read);
      await expect(lead).toHaveAttribute("aria-pressed", "true");
    });
  }

  /** The first ride at once, and the rest of the set only when the test lets it go. */
  async function openWithLateRest(page: Page): Promise<{ readonly letGo: () => void }> {
    let asked = 0;
    let letGo = (): void => undefined;
    const gone = new Promise<void>((resolve) => { letGo = resolve; });
    await page.route("**/api/route-plan", async (route) => {
      asked += 1;
      if (asked === 2) await gone;
      await route.continue();
    });
    await openNext(page);
    await expect(cards(page).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("next-checking")).toBeVisible();
    return { letGo };
  }

  test("the rest of the rides may take 15 seconds: what is tapped, panned, saved or shared meanwhile stays", async ({ page }) => {
    test.setTimeout(90_000);
    const since = Date.now();
    const { letGo } = await openWithLateRest(page);
    const first = await cards(page).first().getAttribute("data-route-id");
    const lead = page.getByTestId("next-ride-lead");
    const name = await lead.locator("strong").innerText();

    // Looks at it on the map, reads about it, keeps it, shares it: none of that waits for the search.
    const map = (await page.getByTestId("next-planner").locator(".og-next__map").boundingBox())!;
    await page.mouse.move(map.x + 180, map.y + 250);
    await page.mouse.down();
    await page.mouse.move(map.x + 260, map.y + 330, { steps: 6 });
    await page.mouse.up();
    await page.getByTestId("next-grip").click();
    await expect(page.getByTestId("next-details")).toContainText("Weather and light", { timeout: 15_000 });
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-save").click();
    await expect(page.getByTestId("next-save")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("next-share").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByTestId("next-checking")).toBeVisible();

    await page.waitForTimeout(Math.max(0, 15_000 - (Date.now() - since)));
    letGo();
    await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
    await expect.poll(() => cards(page).count()).toBeGreaterThan(1);
    // The same ride, still chosen, still saved, and still where it stood.
    await expect(cards(page).first()).toHaveAttribute("data-route-id", first!);
    await expect(cards(page).first()).toHaveAttribute("aria-pressed", "true");
    await expect(lead.locator("strong")).toHaveText(name);
    await expect(page.getByTestId("next-save")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("start-ride")).toBeEnabled();
  });

  test("Start does not wait for the rest of the rides", async ({ page }) => {
    const { letGo } = await openWithLateRest(page);
    await page.getByTestId("start-ride").click();
    await expect(page).toHaveURL(/\/ride$/);
    letGo();
    await expect(page).toHaveURL(/\/ride$/);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("back by a time: every ride says what is left, a stop is counted without planning again, and a reload keeps it", async ({ page }) => {
    let asked = 0;
    page.on("request", (request) => { if (request.url().endsWith("/api/route-plan")) asked += 1; });
    await openNext(page);
    await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
    await page.getByTestId("next-ask-open").click();
    await page.getByTestId("next-ask-back-by").check({ force: true });
    // Twenty minutes from now there is no ride to be had, and the panel says so instead of asking for one.
    const clock = (minutes: number) => page.evaluate((ahead) => new Date(Date.now() + ahead * 60_000).toTimeString().slice(0, 5), minutes);
    await page.getByTestId("next-back-by-time").fill(await clock(20));
    await expect(page.getByTestId("next-back-by-left")).toContainText("no time for a ride");
    await expect(page.getByTestId("next-ask-go")).toBeDisabled();
    await page.getByTestId("next-back-by-time").fill(await clock(150));
    await expect(page.getByTestId("next-back-by-left")).toContainText("of riding, 10 min in hand");
    await page.getByTestId("next-ask-go").click();
    await expect(page.getByTestId("next-ask-open")).toContainText(/^By \d/);
    await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
    const spare = async (): Promise<number> => {
      const text = await cards(page).first().innerText();
      const [, hours, minutes, only, word] = /(?:(\d+):(\d\d)|(\d+) min),? (spare|late|tight)/.exec(text)!;
      return (hours === undefined ? Number(only) : Number(hours) * 60 + Number(minutes)) * (word === "late" ? -1 : 1);
    };
    const before = await spare();
    const plans = asked;
    await page.getByTestId("next-clock-stop").click();
    await expect(page.getByTestId("next-clock")).toContainText("15 min stopped");
    // The clock may have ticked over in between.
    expect([15, 16]).toContain(before - await spare());
    await expect(page.getByTestId("next-ends-at")).toContainText("Home ~");
    await page.reload();
    await expect(page.getByTestId("next-clock")).toContainText("15 min stopped", { timeout: 20_000 });
    expect(asked).toBe(plans);
    // Closing the ride forgets the time with it, and going back brings both back.
    await page.getByTestId("next-close").click();
    await expect(page.getByTestId("next-ask-open")).not.toContainText(/^By/);
    await page.getByRole("button", { name: /^Go back to/ }).click();
    await expect(page.getByTestId("next-clock")).toContainText("15 min stopped", { timeout: 20_000 });
    // A length asked for instead ends it.
    await page.getByTestId("next-ask-open").click();
    await page.locator("input[name=og-next-time]").nth(1).check({ force: true });
    await page.getByTestId("next-ask-go").click();
    await expect(page.getByTestId("next-clock")).toHaveCount(0);
    await expect(page.getByTestId("next-ask-open")).toContainText("2 h");
  });

  test("keep this stretch: one tap plans nothing, its ends move, new rides go along it, and it can be let go", async ({ page }) => {
    const asked: RoutePlanRequestBody[] = [];
    let refuse = false;
    await page.route("**/api/route-plan", async (route) => {
      asked.push(route.request().postDataJSON() as RoutePlanRequestBody);
      if (!refuse) {
        // The canned rides are a mile long: the same shapes at the size of a ride, so there is a part of one to keep.
        // The canned router refuses roads it does not know. Asked for rides along the kept one, it gives the same rides again: they do go along it.
        const ask = asked.at(-1)!;
        const response = await route.fetch({ postData: JSON.stringify({ ...ask, request: { ...ask.request, roadSpans: [], stops: [] } }) });
        const body = await response.json() as RoutePlanSuccessBody;
        if (!response.ok() || body.bundle === undefined) { await route.fulfill({ response }); return; }
        const candidates = body.bundle.candidates.map((candidate) => {
          const from = candidate.geometry[0]!;
          return { ...candidate, distanceMeters: candidate.distanceMeters * 20, durationSeconds: candidate.durationSeconds * 20,
            geometry: candidate.geometry.map(({ lon, lat }) => ({ lon: from.lon + (lon - from.lon) * 20, lat: from.lat + (lat - from.lat) * 20 })) };
        });
        await route.fulfill({ response, json: { ...body, bundle: { ...body.bundle, candidates } } });
        return;
      }
      await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: { code: "constraint-conflict", message: "No eligible route honors your 1 road span.", recoverable: true } }) });
    });
    await openNext(page);
    // A first ride is asked for quickly and the rest after it: both are in before the tap that must ask for nothing.
    await expect.poll(() => asked.some(({ request }) => request.options.includeAlternatives === true), { timeout: 20_000 }).toBe(true);
    await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
    const plans = asked.length;
    const line = await cards(page).first().getAttribute("data-route-id");
    await page.getByTestId("next-keep").click();
    const kept = page.getByTestId("next-kept");
    await expect(kept).toBeVisible();
    expect((await kept.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(cards(page).first()).toHaveAttribute("data-route-id", line!);

    // Its ends move along the ride, by the keyboard too, and the ride stays the one on screen.
    const length = await kept.innerText();
    await kept.click();
    await expect(page.getByTestId("next-kept-ends")).toBeVisible();
    await expect(cards(page)).toHaveCount(0);
    await page.getByTestId("next-kept-to").focus();
    for (let step = 0; step < 6; step += 1) await page.keyboard.press("ArrowLeft");
    await expect(page.getByTestId("next-kept-ends")).toContainText("mi earlier");
    await page.getByTestId("next-kept-done").click();
    await expect(kept).not.toHaveText(length);
    expect(asked).toHaveLength(plans);

    // It is there after a reload, and the next rides are asked for along it.
    await page.reload();
    await expect(kept).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
    refuse = true;
    await page.getByTestId("next-other").click();
    await expect(page.getByTestId("next-empty")).toContainText("No ride like that goes along", { timeout: 20_000 });
    expect(asked.at(-1)!.request.roadSpans).toHaveLength(1);
    expect(asked.at(-1)!.request.stops.length).toBeGreaterThanOrEqual(2);

    // Nothing goes along it: one tap lets it go and brings rides back.
    refuse = false;
    await page.getByTestId("next-let-go").click();
    await expect(cards(page).first()).toBeVisible({ timeout: 20_000 });
    await expect(kept).toHaveCount(0);
    expect(asked.at(-1)!.request.roadSpans ?? []).toHaveLength(0);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("turning the phone keeps the rides in view", async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
    await expect(cards(page).first()).toBeVisible();
    for (const size of [{ width: 844, height: 390 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size);
      await expect(page.getByTestId("start-ride")).toBeInViewport({ ratio: 1 });
      await expect(cards(page).first()).toBeInViewport({ ratio: 1 });
      // The whole width the map sees, in degrees: a loop of two hours is never half a country wide.
      await expect.poll(async () => Number(await page.locator("[data-map-zoom]").first().getAttribute("data-map-zoom")), { timeout: 10_000 }).toBeGreaterThan(7);
    }
  });

  test("a phone on its side has the ride beside its map, whatever was open before the turn", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openNext(page);
    await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
    await expect(cards(page).first()).toBeVisible();
    // All the way open, then turned.
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-grip").click();
    await expect(page.getByTestId("next-planner")).toHaveAttribute("data-sheet", "full");
    const sheet = page.getByRole("region", { name: "Rides", exact: true });
    for (const size of [{ width: 844, height: 390 }, { width: 667, height: 375 }, { width: 568, height: 320 }]) {
      await page.setViewportSize(size);
      const panel = (await sheet.boundingBox())!;
      expect(panel.x + panel.width, "the map keeps its side").toBeLessThan(size.width * 0.62);
      const onMap = [page.getByTestId("next-where-open"), page.getByTestId("next-find"), page.getByRole("button", { name: /layers/i }).first()];
      const boxes = [panel];
      for (const control of onMap) {
        await expect(control).toBeInViewport({ ratio: 1 });
        boxes.push((await control.boundingBox())!);
      }
      for (const [index, a] of boxes.entries()) for (const b of boxes.slice(index + 1)) {
        expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, `${size.width}: nothing on top of another`).toBe(true);
      }
      // The climb is a scroll away, and Start stays where the thumb is.
      const start = page.getByTestId("start-ride");
      await expect(start).toBeInViewport({ ratio: 1 });
      await sheet.evaluate((node) => { node.scrollTop = node.scrollHeight; });
      expect(await sheet.evaluate((node) => node.scrollTop)).toBeGreaterThan(40);
      await expect(start).toBeInViewport({ ratio: 1 });
      await start.click({ trial: true });
    }
    // The weather opens to be read, and a swipe on the details leaves what was open alone.
    await page.setViewportSize({ width: 844, height: 390 });
    const air = page.locator(".og-next__air .og-conditions__pill");
    if (await air.count() > 0) {
      await air.click();
      const weather = (await page.locator(".og-next__air .og-conditions__panel").boundingBox())!;
      expect(weather.height).toBeGreaterThan(80);
      expect(weather.y).toBeGreaterThanOrEqual(0);
      await page.keyboard.press("Escape");
    }
    await page.getByTestId("next-details").evaluate((node) => {
      const box = node.getBoundingClientRect();
      const finger = (y: number) => ({ identifier: 1, target: node, clientX: box.x + 40, clientY: y });
      for (const [type, y] of [["touchstart", 150], ["touchmove", 220], ["touchmove", 320], ["touchend", 320]] as const) {
        // A plain event with the fingers on it: Safari does not let a page build a real one.
        node.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchend" ? [] : [finger(y)], changedTouches: [finger(y)] }));
      }
    });
    // Back upright, the details are as they were.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("next-planner")).toHaveAttribute("data-sheet", "full");
  });

  test("a new question plans that kind of ride", async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("next-ask-open").click();
    await page.getByRole("radio", { name: "3 h" }).check();
    await page.getByRole("radio", { name: /Most dirt/ }).check();
    const asked = page.waitForRequest((request) => request.url().includes("/api/route-plan") && request.method() === "POST");
    await page.getByTestId("next-ask-go").click();
    const body = (await asked).postDataJSON() as { request: { options: { surfacePreference: string }; discovery: { targetMinutes: number } } };
    expect(body.request.discovery.targetMinutes).toBe(180);
    expect(body.request.options.surfacePreference).toBe("dirt-preferred");
    await expect(page.getByTestId("next-ask-open")).toHaveText("3 h · Most dirt");
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  });

  test("a place is found and planned without leaving the new home", async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("next-where-open").click();
    await expect(page.getByTestId("next-place-search")).toBeFocused();
    await page.getByTestId("next-place-search").fill("hawk");
    await page.getByTestId("next-place-search-results").getByTestId("place-option").first().click();
    await expect(page.getByTestId("next-where")).toHaveCount(0);
    await expect(page.getByTestId("next-ask-open")).toContainText("Hawk Mountain", { timeout: 20_000 });
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    // Next time it is one tap away.
    await page.getByTestId("next-where-open").click();
    await expect(page.getByTestId("place-option-recent")).toContainText("Hawk Mountain");
  });

  test("another ride never runs into the one still open", async ({ page }) => {
    // QA 2026-12-22, iPhone simulator: Start said Resume on a new ride to Jim Thorpe, and would have added it to the old recording.
    await openNext(page);
    const start = page.getByTestId("start-ride");
    await expect(start).toBeEnabled({ timeout: 20_000 });
    await start.click();
    await expect(page).toHaveURL(/\/ride$/);
    await expect(page.getByTestId("ride-focus")).toBeVisible();
    await page.goto("/");
    await expect(start).toHaveText("Resume", { timeout: 20_000 });
    await page.getByTestId("next-ask-open").click();
    await page.getByRole("radio", { name: "3 h" }).check();
    await page.getByTestId("next-ask-go").click();
    await expect(page.getByTestId("next-ask-open")).toContainText("3 h");
    await expect(start).toHaveText(/^Start.*Home ~\d/, { timeout: 20_000 });
    await expect(start).toBeEnabled();
    await start.click();
    await expect(page.getByRole("alert").filter({ hasText: "still open" })).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    // Half open, the note about the open ride stands clear of the buttons over the sheet.
    await page.setViewportSize({ width: 402, height: 800 });
    if (await page.getByTestId("next-planner").getAttribute("data-sheet") === "low") await page.getByTestId("next-grip").click();
    await expect(page.getByTestId("next-planner")).toHaveAttribute("data-sheet", "mid");
    await expect.poll(async () => {
      const [note, find] = await Promise.all([page.getByTestId("next-resume").boundingBox(), page.getByTestId("next-find").boundingBox()]);
      return find!.y - (note!.y + note!.height);
    }).toBeGreaterThanOrEqual(0);
    await page.getByTestId("next-resume").click();
    await expect(page.getByTestId("ride-focus")).toBeVisible();
  });

  test("the details open from the grip, and the same ride opens in today's planner and back", async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("next-grip").click();
    await expect(page.getByTestId("next-ride-truth")).toBeVisible();
    // Half open, the last rows are below the edge of the screen: up once more.
    await page.getByTestId("next-grip").click();
    await page.getByRole("button", { name: /Change stops/ }).click();
    await expect(page.getByTestId("route-summary")).toBeVisible();
    await page.getByTestId("next-return").click();
    await expect(cards(page).first()).toBeVisible();
  });

  test("drawing starts from the details with the pen in hand, and Cancel brings the ride back", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    const name = await page.getByTestId("next-ride-lead").innerText();
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-draw").click();
    await expect(page.getByTestId("map-edit-bar")).toHaveAttribute("data-mode", "drawing");
    await expect(page.getByTestId("map-edit-bar")).toHaveAttribute("data-map-ready", "true", { timeout: 20_000 });
    await expect(page.getByTestId("next-return")).toHaveCount(0);
    await page.getByTestId("map-edit-cancel").click();
    await expect(page.getByTestId("next-ride-lead")).toHaveText(name, { timeout: 20_000, useInnerText: true });
  });

  test("the app closed with the pen out comes back on the ride that was there", async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("next-where-open").click();
    await page.getByRole("combobox").fill("Jim Thorpe");
    await page.getByTestId("place-option").first().click();
    await expect(page.getByTestId("next-ride-lead")).toContainText("Jim Thorpe", { timeout: 20_000 });
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-draw").click();
    await expect(page.getByTestId("map-edit-bar")).toHaveAttribute("data-map-ready", "true", { timeout: 20_000 });
    // Long enough for anything that was going to be stored to have been.
    await page.waitForTimeout(2_000);
    await page.reload();
    await expect(page.getByTestId("next-ride-lead")).toContainText("Jim Thorpe", { timeout: 20_000 });
  });

  for (const reopened of [false, true]) test(`a line drawn and then cancelled leaves the ride that was there${reopened ? ", also after the app was closed" : ""}`, async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    if (reopened) {
      await page.reload();
      await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    }
    const name = await page.getByTestId("next-ride-lead").innerText();
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-draw").click();
    const bar = page.getByTestId("map-edit-bar");
    await expect(bar).toHaveAttribute("data-map-ready", "true", { timeout: 20_000 });
    const box = (await page.getByTestId("planner-map").boundingBox())!;
    const snapped = page.waitForResponse((response) => response.url().includes("/api/route-plan") && (response.request().postDataJSON() as RoutePlanRequestBody).request.sketch !== undefined, { timeout: 30_000 });
    await page.mouse.move(box.x + 120, box.y + 320);
    await page.mouse.down();
    await page.mouse.move(box.x + 220, box.y + 380, { steps: 8 });
    await page.mouse.move(box.x + 300, box.y + 480, { steps: 8 });
    await page.mouse.up();
    await snapped;
    await expect(bar).toContainText("On roads", { timeout: 20_000 });
    await page.getByTestId("map-edit-cancel").click();
    await expect(page.getByTestId("next-ride-lead")).toHaveText(name, { timeout: 20_000, useInnerText: true });
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  });

  test("a ride is called the same after the app was closed, though the rides beside it are gone", async ({ page }) => {
    // Both rides mostly on one road: beside each other the second is named after another of its roads.
    await page.route("**/api/route-plan", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const [index, candidate] of (body.bundle?.candidates ?? []).entries()) {
        candidate.instructions = ["Morgantown Road", `Side ${"ABCDEFGH"[index]} Road`].map((roadName, at) => ({ type: "continue", text: `Continue onto ${roadName}`, distanceMeters: 9_000 - at * 4_000, durationSeconds: 600, geometryIndex: at, roadName }));
      }
      await route.fulfill({ response, json: body });
    });
    await openNext(page);
    await expect(page.getByTestId("next-checking")).toHaveCount(0, { timeout: 20_000 });
    await cards(page).nth(1).click();
    const name = page.getByTestId("next-ride-lead").locator("strong").first();
    await expect(name).toHaveText(/^Side [A-H] Rd loop$/);
    const called = await name.innerText();
    await page.reload();
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await expect(cards(page)).toHaveCount(1);
    await expect(name).toHaveText(called);
    // The quiet look for a ride with more gravel may still be on its way.
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("changing stops on a small phone keeps its way back clear of the search box", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-grip").click();
    await page.getByRole("button", { name: "Change stops" }).click();
    const back = await page.getByTestId("next-return").boundingBox();
    const trip = await page.locator(".og-trip").boundingBox();
    expect(back!.height).toBeLessThanOrEqual(46);
    expect(back!.y).toBeGreaterThanOrEqual(trip!.y + trip!.height);
  });

  test("a ride can leave tomorrow, and is planned for then", async ({ page }) => {
    const asked: (boolean | undefined)[] = [];
    page.on("request", (request) => {
      if (!request.url().includes("/api/route-plan")) return;
      asked.push((request.postDataJSON() as RoutePlanRequestBody).request.options.departureNow);
    });
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    expect(new Set(asked)).toEqual(new Set([true]));
    await page.getByTestId("next-ask-open").click();
    await page.getByRole("group", { name: "Leave" }).getByRole("radio", { name: /9 AM/ }).check();
    asked.length = 0;
    await page.getByTestId("next-ask-go").click();
    await expect(page.getByTestId("next-ask-open")).toContainText("9 AM");
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    expect(new Set(asked)).toEqual(new Set([false]));
    // It is still tomorrow's ride after a reload.
    await page.reload();
    await expect(page.getByTestId("next-ask-open")).toContainText("9 AM", { timeout: 20_000 });
  });

  test("a saved ride can be kept for no signal", async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await expect(page.getByRole("switch", { name: "Keep for no signal" })).toHaveCount(0);
    await page.getByTestId("next-save").click();
    await expect(page.getByTestId("next-save")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("switch", { name: "Keep for no signal" })).toBeVisible();
  });

  test("holding the map offers a ride there, a stop and loops from there", async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    const hold = async (row: string): Promise<void> => {
      // The opening fit has to come to rest before a deliberate hold.
      await page.waitForTimeout(750);
      await page.getByTestId("planner-map").click({ button: "right", position: { x: 120, y: 330 } });
      await expect(page.getByTestId("map-point-spot")).toBeVisible();
      await expect(page.getByTestId("map-point-name")).toContainText(" away");
      await page.getByTestId("map-point-menu").getByRole("button", { name: row }).click();
      await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    };
    await hold("Loops from here");
    await expect(page.getByTestId("next-other")).toBeVisible();
    await hold("Ride here");
    // A way to a place, not a loop: nothing to ask "other rides" of.
    await expect(page.getByTestId("next-other")).toHaveCount(0);
    // The ride on screen goes along with the question, so it is not swapped for another. The ride before may still be asking for its others.
    const asked = page.waitForRequest((request) => request.url().endsWith("/api/route-plan") && (request.postDataJSON() as RoutePlanRequestBody).request.stops.length > 0);
    await hold("Add as a stop");
    const { request } = (await asked).postDataJSON() as RoutePlanRequestBody;
    expect(request.stops).toHaveLength(1);
    expect(request.keepLine?.length).toBeGreaterThan(1);
    await page.getByTestId("next-grip").click();
    const stop = page.getByTestId("next-stop");
    await expect(stop).toHaveCount(1);
    await stop.getByRole("button", { name: /^Remove/ }).click();
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await expect(stop).toHaveCount(0);
  });

  test("the map's layers open from the home and give the rides back", async ({ page }) => {
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("map-layers").getByRole("button", { name: /Layers/ }).first().click();
    await expect(page.getByRole("heading", { name: "Layers" })).toBeVisible();
    // Nothing is on until the rider turns it on: the rides are the map.
    await expect(page.getByText(/\d active/)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("start-ride")).toBeVisible();
  });

  test("on a tablet nothing lies over the open Layers", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await openNext(page);
    await expect(page.getByTestId("next-find")).toBeVisible();
    await page.getByTestId("map-layers").getByRole("button", { name: /Layers/ }).first().click();
    await expect(page.getByRole("heading", { name: "Layers" })).toBeVisible();
    await expect(page.getByTestId("next-find")).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("next-find")).toBeVisible();
  });
});

test.describe("a rider's own ride on the redesigned home", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a ride to a place is planned as it is, never swapped for a loop", async ({ page }) => {
    const asked: { shape?: string; finish?: unknown }[] = [];
    await page.route("**/api/route-plan", async (route) => {
      asked.push(route.request().postDataJSON() as { shape?: string });
      await route.abort();
    });
    await page.goto("/?edit");
    await placeEndpoint(page, "start", { lon: -75.4385, lat: 40.1385 });
    await placeEndpoint(page, "finish", { lon: -75.4335, lat: 40.1325 });
    await expect.poll(() => asked.length, { timeout: 20_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(1_000);
    await page.goto("/");
    const before = asked.length;
    const again = page.getByTestId("next-find-rides");
    await expect(again).toBeEnabled({ timeout: 20_000 });
    await expect(page.getByTestId("next-ask-open")).not.toContainText("2 h");
    await again.click();
    await expect.poll(() => asked.length, { timeout: 20_000 }).toBeGreaterThan(before);
    expect(JSON.stringify(asked.at(-1))).not.toContain('"discovery":{');
  });

  test("a great road on the map becomes part of the loops", async ({ page }) => {
    let road: { lon: number; lat: number } | null = null;
    await page.route("**/api/map-layers?*", async (route) => {
      const [west, south, east, north] = new URL(route.request().url()).searchParams.get("bbox")!.split(",").map(Number) as [number, number, number, number];
      road ??= { lon: west + (east - west) * 0.75, lat: south + (north - south) * 0.7 };
      const reach = (east - west) * 0.03;
      await route.fulfill({ json: { features: [{
        id: "twisty:swamp-creek", layerId: "great-roads", name: "Swamp Creek Road", detail: "Twisty · 4.1 mi", weight: 1000,
        geometry: { type: "LineString", coordinates: [[road.lon - reach, road.lat], [road.lon, road.lat], [road.lon + reach, road.lat]] },
      }], unavailable: [] } });
    });
    const asked: RoutePlanRequestBody["request"][] = [];
    page.on("request", (request) => { if (request.url().includes("/api/route-plan") && request.method() === "POST") asked.push((request.postDataJSON() as RoutePlanRequestBody).request); });
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("map-layers").getByRole("button", { name: /Layers/ }).first().click();
    await page.getByRole("button", { name: /Fun roads/ }).first().click();
    await page.keyboard.press("Escape");
    await expect.poll(() => road, { timeout: 20_000 }).not.toBeNull();
    const ride = page.getByTestId("info-feature-ride-road");
    await expect(async () => {
      await clickMapAtCoordinate(page, road!);
      await expect(ride).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 20_000 });
    // A real click: it fails while the ride panel lies over the road's card.
    await ride.click({ timeout: 3_000 });
    await expect(page.getByTestId("next-ask-open")).toContainText("Via Swamp Creek Rd");
    // In at one end and out at the other, and still a loop of the time asked.
    await expect.poll(() => asked.at(-1)?.stops.length).toBe(2);
    expect(asked.at(-1)!.discovery).toBeDefined();
  });

  test("Where to? offers the good roads near the rider, and one tap rides one", async ({ page }) => {
    await page.route("**/api/map-layers?*", async (route) => {
      const [west, south, east, north] = new URL(route.request().url()).searchParams.get("bbox")!.split(",").map(Number) as [number, number, number, number];
      const [lon, lat, reach] = [west + (east - west) * 0.7, south + (north - south) * 0.6, (east - west) * 0.03];
      const road = (id: string, name: string, dy: number) => ({
        id, layerId: "great-roads", name, detail: "Twisty · 4.1 mi", weight: 1000,
        geometry: { type: "LineString", coordinates: [[lon - reach, lat + dy], [lon, lat + dy + reach / 3], [lon + reach, lat + dy]] },
      });
      await route.fulfill({ json: { features: [road("a", "Swamp Creek Road", 0), road("b", "Twisty road", 0.02)], unavailable: [] } });
    });
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("next-where-open").click();
    const roads = page.getByTestId("next-good-roads");
    // One it can name; a road with no name is nothing to choose by.
    await expect(roads.getByRole("listitem")).toHaveCount(1);
    // How far away it is has to be read whole, not run off the screen (live, 2026-12-23).
    const away = (await roads.locator(".og-place-search__miles").boundingBox())!;
    expect(away.x + away.width).toBeLessThanOrEqual(page.viewportSize()!.width - 8);
    await page.getByTestId("next-where").getByRole("combobox").fill("gas");
    await expect(roads).toBeHidden();
    await page.getByTestId("next-where").getByRole("combobox").fill("");
    await roads.getByRole("button", { name: /Ride Swamp Creek Road/ }).click();
    await expect(page.getByTestId("next-ask-open")).toContainText("Via Swamp Creek Rd");
  });

  test("with a ride on the map, a place can be a stop on it", async ({ page, browserName }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const looked: { q: string; line: [number, number][] }[] = [];
    await page.route("**/api/geocode/along", async (route) => {
      const body = route.request().postDataJSON() as { q: string; line: [number, number][] };
      looked.push(body);
      const [lon, lat] = body.line[Math.floor(body.line.length / 2)]!;
      await route.fulfill({ json: { places: body.q === "wawa" ? [{ id: "og:1", label: "Wawa, Ottsville, PA", name: "Wawa", context: "8 Durham Rd, Ottsville, PA", coordinate: { lat, lon }, provider: "opengravel", kind: "shop", alongMeters: 20_000 }] : [] } });
    });
    const asked: { request: RoutePlanRequestBody["request"]; keepLine?: unknown[] }[] = [];
    page.on("request", (request) => { if (request.url().includes("/api/route-plan") && request.method() === "POST") asked.push(request.postDataJSON() as (typeof asked)[number]); });
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("next-where-open").click();
    const where = page.getByTestId("next-where");
    await expect(where.getByRole("button", { name: "New trip" })).toHaveAttribute("aria-pressed", "true");
    await where.getByRole("button", { name: "Back to the map" }).click();
    // "Add a stop" in the details opens the same search, already on the ride.
    await page.getByTestId("next-grip").click();
    await expect(page.getByTestId("next-planner")).toHaveAttribute("data-sheet", "mid");
    // Below the edge of the half-open sheet: the Tab key opens the rest, and never scrolls the whole screen.
    await page.getByTestId("next-ask-open").focus();
    // Safari's plain Tab stops at text fields only; Option-Tab is its every-control one.
    const nextControl = browserName === "webkit" ? "Alt+Tab" : "Tab";
    for (let tab = 0; tab < 40 && await page.getByTestId("next-planner").getAttribute("data-sheet") !== "full"; tab += 1) await page.keyboard.press(nextControl);
    await expect(page.getByTestId("next-planner")).toHaveAttribute("data-sheet", "full");
    expect(await page.getByTestId("next-planner").evaluate((home) => home.scrollTop)).toBe(0);
    await page.getByTestId("next-add-stop").click();
    await expect(where.getByRole("button", { name: "Stop on this ride" })).toHaveAttribute("aria-pressed", "true");
    // Nothing on the ride by that name: said, and the ordinary answers stand under it.
    await where.getByRole("combobox").fill("hawk");
    await expect(where.getByRole("status").filter({ hasText: "None on this ride" })).toBeVisible();
    await expect(where.getByRole("option").first()).toContainText("Hawk Mountain");
    await where.getByRole("combobox").fill("wawa");
    await expect(where.getByRole("option")).toContainText("Mile 12");
    await where.getByRole("option").click();
    await expect(where).toHaveCount(0);
    await expect(page.getByTestId("next-ask-open")).toContainText("Via Wawa");
    await expect(page.getByTestId("next-ask-open")).toBeInViewport();
    expect(looked.at(-1)!.line.length).toBeGreaterThan(1);
    await expect.poll(() => asked.at(-1)?.request.stops.length).toBe(1);
  });
  test("on a trip, a town typed as a stop is the town, and Gas is a stop on the way", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route("**/api/geocode/along", async (route) => {
      const body = route.request().postDataJSON() as { q: string; line: [number, number][] };
      const [lon, lat] = body.line[Math.floor(body.line.length / 2)]!;
      await route.fulfill({ json: { places: [{ id: "og:9", label: "Easton Nails, PA", name: body.q === "easton" ? "Easton Nails" : "Sunoco", context: "1 Main St", coordinate: { lat, lon }, provider: "opengravel", kind: "shop", alongMeters: 9_000 }] } });
    });
    await page.route("**/api/geocode?*", async (route) => {
      const q = new URL(route.request().url()).searchParams.get("q");
      if (q !== "easton") return route.fallback();
      return route.fulfill({ json: { places: [{ id: "og:2", label: "Easton, PA", name: "Easton", context: "Northampton County, PA", coordinate: { lat: 40.6884, lon: -75.2207 }, provider: "opengravel", kind: "town" }] } });
    });
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    await page.getByTestId("next-where-open").click();
    await page.getByTestId("next-place-search").fill("hawk");
    await page.getByTestId("next-place-search-results").getByTestId("place-option").first().click();
    await expect(page.getByTestId("next-ask-open")).toContainText("Hawk Mountain", { timeout: 20_000 });
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });

    const where = page.getByTestId("next-where");
    await page.getByTestId("next-where-open").click();
    await expect(where.getByRole("button", { name: "New trip" })).toHaveAttribute("aria-pressed", "true");
    await where.getByRole("group", { name: "Nearby" }).getByRole("button", { name: "Gas" }).click();
    await expect(where.getByRole("button", { name: "Stop on this ride" })).toHaveAttribute("aria-pressed", "true");
    await expect(where.getByRole("option").first()).toContainText("Sunoco");
    await where.getByRole("combobox").fill("easton");
    await expect(where.getByRole("option").first()).toContainText("Easton");
    await expect(where.getByRole("option").first()).not.toContainText("Nails");
    await expect(where.getByRole("option").nth(1)).toContainText("Easton Nails");
  });

  test("the phone's Back closes what is open before it leaves", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/settings");
    await openNext(page);
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
    const home = page.getByTestId("next-planner");
    await page.getByTestId("next-where-open").click();
    await expect(page.getByTestId("next-where")).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId("next-where")).toHaveCount(0);
    await expect(home).toBeVisible();
    // Two deep: the search opened from the details closes first, then the details.
    await page.getByTestId("next-grip").click();
    await page.getByTestId("next-grip").click();
    await expect(home).toHaveAttribute("data-sheet", "full");
    await page.getByTestId("next-add-stop").click();
    await expect(page.getByTestId("next-where")).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId("next-where")).toHaveCount(0);
    await expect(home).toHaveAttribute("data-sheet", "full");
    await page.goBack();
    await expect(home).toHaveAttribute("data-sheet", "low");
    // Closed by its own button, a sheet leaves no dead press behind.
    await page.getByTestId("next-where-open").click();
    await page.getByTestId("next-where").getByRole("button", { name: "Back to the map" }).click();
    await expect(page.getByTestId("next-where")).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/settings/);
  });
});
