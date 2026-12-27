import { writeFileSync } from "node:fs";

import { expect, test, type Browser, type Page } from "@playwright/test";
import sharp from "sharp";

import { expectDrawnScene, plannerMap, pressPlan, settledExtent } from "../critical/map-helpers";
import { rideMapReady, startRide } from "../critical/ride-focus-helpers";
import { chooseLoop, directionsTo } from "../critical/search-helpers";

/**
 * Screenshot baselines (world-class round, package 1): "the app cannot
 * quietly get uglier".
 *
 * Twelve screens, a phone and a desktop, day and night, on the fixture map
 * and fixture routes. Every picture is compared pixel for pixel against the
 * checked-in baseline under `baselines.spec.ts-snapshots/`. A design change
 * updates the baseline in the same PR, with a DESIGN.md decision-log line.
 *
 * Baselines are recorded on the GitHub runner (workflow "Visual baselines",
 * run it with update=true), never on a laptop: fonts and GPU rasterisers differ.
 */

const DEVICES = [
  { name: "phone", viewport: { width: 440, height: 956 }, compact: true },
  { name: "desktop", viewport: { width: 1440, height: 900 }, compact: false },
] as const;
type Device = (typeof DEVICES)[number];

const THEMES = ["light", "dark"] as const;
const RIDER = { latitude: 40.8757, longitude: -75.7324 };
/** A fixed mid-afternoon in June: daylight, sunset and weather copy never drift. */
const FIXED_TIME = new Date("2026-06-15T14:00:00-04:00");

async function coldLoad(page: Page): Promise<void> {
  await page.goto("/");
  await expect(plannerMap(page)).toBeVisible();
  await expect(plannerMap(page)).toHaveAttribute("data-map-load", "ready", { timeout: 30_000 });
  await settledExtent(page);
}

/**
 * No picture may wait on a live forecast or show one: a slow weather service once left "Checking the
 * forecast…" in a shot. Every shot sees the service down, except rain already on the dirt, which is
 * the same soaking each time (it is read from the server's real clock, not the page's pinned one).
 */
async function pinWeather(page: Page): Promise<void> {
  await page.route(/\/api\/weather(\/|\?|$)/, (route) => route.fulfill({ status: 503, json: { error: "unavailable" } }));
  await page.route("**/api/weather/recent-rain", async (route) => {
    const asked = JSON.parse(route.request().postData() ?? "{}") as { points?: unknown[] };
    const readings = (asked.points ?? []).map(() => ({ inches48h: 0.9, hoursSinceRain: 3 }));
    await route.fulfill({ json: { readings } });
  });
}

/** Toasts and focus rings are transient: they must be gone before a picture. */
async function quiet(page: Page, keepFocus = false): Promise<void> {
  await expect(page.getByTestId("rider-toast")).toHaveCount(0, { timeout: 15_000 }).catch(() => {});
  if (!keepFocus) await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  if (await plannerMap(page).count()) await settledExtent(page);
  // The conditions card settles to a verdict or "Forecast unavailable"; never shoot it mid-check.
  await expect(page.getByTestId("route-weather-loading")).toHaveCount(0, { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(400);
}

async function plannedRoute(page: Page): Promise<void> {
  await coldLoad(page);
  await directionsTo(page);
  await expect(page.getByTestId("status-line")).toHaveText("Ride ready.", { timeout: 30_000 });
  await expectDrawnScene(page, { routes: "2" });
}

const STATES: Record<string, (page: Page, device: Device) => Promise<void>> = {
  "plan-idle": async (page) => coldLoad(page),
  "search-focused": async (page, device) => {
    await coldLoad(page);
    await page.getByTestId(device.compact ? "top-place-search" : "finish-search").click();
    if (device.compact) await expect(page.getByRole("region", { name: "Search and ride shortcuts" })).toBeVisible();
  },
  "layers-open": async (page) => {
    await coldLoad(page);
    await page.getByTestId("map-layers-toggle").click();
    await expect(page.getByRole("heading", { name: "Layers", exact: true })).toBeVisible();
  },
  "route-choices": plannedRoute,
  "route-sheet-expanded": async (page, device) => {
    await plannedRoute(page);
    if (device.compact) {
      // Options waits in the full sheet (at half it would be cut by the edge).
      await page.getByTestId("sheet-handle").press("ArrowUp");
      await page.getByTestId("route-options-settings").click();
      await expect(page.getByTestId("planner-sheet")).toHaveAttribute("data-detent", "full");
    }
  },
  "loop-planned": async (page, device) => {
    // The start is the rider's own position (geolocation is granted).
    await coldLoad(page);
    if (device.compact && !(await page.getByTestId("ride-shape-loop").isVisible())) {
      await chooseLoop(page);
    } else {
      await page.getByTestId("ride-shape-loop").check();
    }
    await pressPlan(page);
    await expect(page.locator('[data-testid^="route-card-"]').first()).toBeAttached({ timeout: 30_000 });
    await expect(page.getByTestId("status-line")).toHaveText("Ride ready.", { timeout: 30_000 });
  },
  // The ride fixture feed puts the rider on the fixture ride, so this is the
  // real riding view (maneuver, strip, buttons), not "head to the start".
  "active-ride": async (page) => {
    // No browser GPS here: the ride fixture feed is the position, and a granted
    // fix would move the camera off the fixture ride before it is placed.
    await page.context().clearPermissions();
    // The fixture rider walks the line once a second; hold it still after a few
    // fixes so two screenshots of the riding view can match.
    await page.addInitScript(() => window.localStorage.setItem("og.rideFixture.maxFixes", "4"));
    await startRide(page);
    await rideMapReady(page);
    await expect(page.getByText(/No GPS fix|Finding you/)).toHaveCount(0, { timeout: 20_000 }).catch(() => {});
    // The last moving fix has landed; give the camera and readouts two more
    // (still) fixes to settle, so both shots show the same 0.x mi left.
    await expect(page.locator('html[data-ride-fixture="held"]')).toBeAttached({ timeout: 30_000 });
    await page.waitForTimeout(2_200);
  },
  // The home riders open: rides from where they stand, one tap from Start.
  "next-home": async (page) => {
    await page.goto("/?ui=next");
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 30_000 });
    await expect(page.locator(".og-next__card--wait")).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId("next-planner").getByText("Finding good rides…")).toHaveCount(0);
  },
  // The new home's place search, empty: the stops and the roads worth riding.
  "next-where": async (page) => {
    await page.goto("/?ui=next");
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 30_000 });
    // The panel behind the search grows two rows once the last ride is in: a slow run showed them, a fast one did not.
    await expect(page.locator(".og-next__card--wait")).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId("next-keep")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("next-where-open").click();
    await expect(page.getByTestId("next-where")).toBeVisible();
    await expect(page.locator('.og-skeleton,[aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
  },
  // The Library the new home opens.
  "next-library": async (page) => {
    await page.goto("/explore?ui=next");
    await expect(page.getByRole("heading", { name: "Library" }).first()).toBeAttached();
    await expect(page.locator('.og-skeleton,[aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
  },
  // The question the time pill opens: how long, what kind, when to leave.
  "next-ask": async (page) => {
    await page.goto("/?ui=next");
    await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 30_000 });
    // As above: on a wide screen the rides stand beside the question, so the last one has to be in.
    await expect(page.locator(".og-next__card--wait")).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId("next-keep")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("next-ask-open").click();
    await expect(page.getByTestId("next-ask")).toBeVisible();
  },
  // One Library ride's own page, as a tap on the map opens it.
  "next-ride-page": async (page) => {
    await page.goto("/explore/sample-ridge-loop?ui=next");
    await expect(page.getByTestId("ride-page")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("ride-page-start")).toBeEnabled();
    await expect(page.locator('.og-skeleton,[aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
  },
  explore: async (page) => {
    await page.goto("/explore");
    await expect(page.getByRole("heading", { name: "Explore" }).first()).toBeVisible();
    await expect(page.locator('.og-skeleton,[aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
  },
  "rides-library": async (page) => {
    await page.goto("/rides");
    await expect(page.getByRole("heading", { name: "My rides" }).first()).toBeVisible();
    await expect(page.locator('.og-skeleton,[aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
  },
  settings: async (page) => {
    await page.goto("/settings");
    await expect(page.getByRole("heading", { name: "Settings" }).first()).toBeVisible();
    // Some sections (offline areas, reported spots) fill in after first paint and reflow the
    // columns; shoot only once every section is in and the page has stopped loading.
    await page.waitForLoadState("networkidle");
    await expect(page.getByText(/offline areas/i).first()).toBeVisible();
    await expect(page.getByText(/spots you reported/i).first()).toBeVisible();
    // The offline copy is fetched after the page, and the line about it changes once it is in.
    await expect(page.getByTestId("offline-shell-disclosure")).toContainText("without signal.", { timeout: 60_000 });
    await expect(page.locator('.og-skeleton,[aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
    await page.evaluate(() => document.fonts.ready);
  },
  "planner-error": async (page) => {
    await page.route("**/api/route-plan", (route) =>
      route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "unavailable" }) }),
    );
    await coldLoad(page);
    await directionsTo(page);
    await expect(page.getByTestId("planner-error")).toBeVisible({ timeout: 30_000 });
  },
};

for (const device of DEVICES) {
  for (const theme of THEMES) {
    test.describe(`${device.name} ${theme}`, () => {
      test.use({
        viewport: device.viewport,
        hasTouch: device.compact,
        isMobile: false,
        colorScheme: theme,
        reducedMotion: "reduce",
        locale: "en-US",
        timezoneId: "America/New_York",
        geolocation: RIDER,
        permissions: ["geolocation"],
      });

      for (const [state, reach] of Object.entries(STATES)) {
        test(state, async ({ page }) => {
          // Pin the look: Auto follows the sun, so a baseline recorded after dark
          // would show Night chrome under a "light" name.
          const look = theme === "dark" ? "night" : "day";
          await page.addInitScript((value) => { try { window.localStorage.setItem("og-appearance", value); } catch { /* storage off */ } }, look);
          await pinWeather(page);
          // Every screen starts at the same pinned moment. The ride screen's position feed needs time to
          // pass, so its clock starts there and runs on; the others stand still.
          if (state === "active-ride") await page.clock.install({ time: FIXED_TIME });
          else await page.clock.setFixedTime(FIXED_TIME);
          await reach(page, device);
          await quiet(page, state === "search-focused");
          await expect(page).toHaveScreenshot(`${state}-${device.name}-${theme}.png`, {
            animations: "disabled",
            caret: "hide",
            // The ride screen runs on the real clock, so its direction arrows land
            // a sub-pixel apart between runs (1 to 76 pixels seen in CI). Every
            // other state is frozen and must match exactly.
            maxDiffPixels: state === "active-ride" ? 200 : 0,
            // Clock readouts follow the wall clock on the ride screen (its
            // position feed needs real time), so they are masked, not frozen.
            mask: [page.locator('[data-metric="route.eta"], [data-metric="time.recorded"], [data-metric="time.moving"]')],
            timeout: 20_000,
          });
        });
      }
    });
  }
}

/**
 * BASELINE-CLOCK (#319): the gallery does not depend on the hour CI happens to run at.
 *
 * Each screen is drawn twice, in two fresh browsers whose clocks read mid-afternoon and just before
 * dawn (same look pinned, same weather, same place), and the two pictures must match byte for byte. If
 * anything on a screen follows the wall clock (a sunset line, a "tonight" greeting, a theme that
 * follows the sun), the pair differs and this fails on a runner of any hour, instead of only when the
 * recorded baselines meet an unlucky hour. The comparison is between the two pictures, so it needs no
 * recorded file and works on any machine.
 *
 * The ride screen is left out on purpose: its position feed needs the real clock (its baseline masks
 * the clock readouts).
 */
const HOURS = [new Date("2026-06-15T14:00:00-04:00"), new Date("2026-06-15T04:20:00-04:00")] as const;

async function drawAt(browser: Browser, device: Device, theme: (typeof THEMES)[number], state: string, when: Date): Promise<Buffer> {
  const context = await browser.newContext({
    viewport: device.viewport,
    hasTouch: device.compact,
    isMobile: false,
    colorScheme: theme,
    reducedMotion: "reduce",
    locale: "en-US",
    timezoneId: "America/New_York",
    geolocation: RIDER,
    permissions: ["geolocation"],
    baseURL: test.info().project.use.baseURL as string,
  });
  try {
    const page = await context.newPage();
    await pinWeather(page);
    const look = theme === "dark" ? "night" : "day";
    await page.addInitScript((value) => { try { window.localStorage.setItem("og-appearance", value); } catch { /* storage off */ } }, look);
    await page.clock.setFixedTime(when);
    await STATES[state]!(page, device);
    await quiet(page);
    // The nearby-place chips (Food, Coffee ...) and the weather pill follow the hour ON PURPOSE (breakfast
    // first in the morning, a moon at night); the pinned clock in the real gallery is what keeps them
    // still. Everything else on the screen must not care what time it is.
    return await page.screenshot({
      animations: "disabled",
      caret: "hide",
      mask: [page.locator(".og-search-chips, .og-top-search__bar, [data-testid='phone-weather'], .og-phone-summary__arrive, .og-phone-summary__meta")],
    });
  } finally {
    await context.close();
  }
}

/**
 * Two shots "look the same" when no pixel moved by more than a faint anti-aliasing step. Chromium can
 * shade a rounded card corner 1 or 2 colour steps apart between two browsers (20 pixels seen in CI on
 * Explore), which is not the hour changing anything. A real hour change (other chips, a moon, a different
 * label) moves hundreds of pixels by far more, so it still fails.
 */
const FAINT_STEP = 6;
const FAINT_PIXELS = 200;

async function looksTheSame(a: Buffer, b: Buffer): Promise<boolean> {
  if (a.equals(b)) return true;
  const [left, right] = await Promise.all([a, b].map((png) => sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })));
  if (left!.info.channels !== 4 || right!.info.channels !== 4) throw new Error("expected RGBA screenshots");
  if (left!.info.width !== right!.info.width || left!.info.height !== right!.info.height) return false;
  let faint = 0;
  for (let i = 0; i < left!.data.length; i += 4) {
    let step = 0;
    for (let c = 0; c < 4; c += 1) step = Math.max(step, Math.abs(left!.data[i + c]! - right!.data[i + c]!));
    if (step === 0) continue;
    if (step > FAINT_STEP) return false;
    faint += 1;
  }
  return faint <= FAINT_PIXELS;
}

for (const theme of THEMES) {
  test.describe(`any hour ${theme}`, () => {
    for (const state of Object.keys(STATES).filter((name) => !["active-ride", "route-sheet-expanded", "loop-planned", "planner-error", "next-home", "next-ask"].includes(name))) {
      // (These redraw their own animated or slow-settling content between two browsers; they are
      // pinned by the gallery's own clock instead, and their pair check is a follow-up. The ride
      // question names the next morning, "Tomorrow" at 2 pm and "Today" at 4 am, as it should.)
      test(`${state} looks the same at 2 pm and 4 am`, async ({ browser }, testInfo) => {
        const device = DEVICES[0];
        const afternoon = await drawAt(browser, device, theme, state, HOURS[0]);
        const predawn = await drawAt(browser, device, theme, state, HOURS[1]);
        const same = await looksTheSame(afternoon, predawn);
        if (!same) {
          writeFileSync(testInfo.outputPath("2pm.png"), afternoon);
          writeFileSync(testInfo.outputPath("4am.png"), predawn);
          // Is it the hour, or is the screen simply not repeatable? Draw 2 pm a second time to tell.
          const again = await drawAt(browser, device, theme, state, HOURS[0]);
          expect(await looksTheSame(afternoon, again), `${state} (${theme}) does not even repeat at the same hour`).toBe(true);
        }
        expect(same, `${state} (${theme}) changes with the hour of the day`).toBe(true);
      });
    }
  });
}
