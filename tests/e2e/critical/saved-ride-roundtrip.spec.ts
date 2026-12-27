import { chooseLoop } from "./search-helpers";
import { expect, test, type Page } from "@playwright/test";

import { plannerMap, pressPlan, settledExtent } from "./map-helpers";

/**
 * R3-1 "Saved means exact": the ride I saved, imported or picked opens as
 * exactly that line.
 *
 * Before this, opening a saved loop from My rides planned it again (three of
 * three tries gave a different ride), and "Open in planner" on an imported loop
 * asked the router for a ride from a place to itself ("Planning failed").
 */

const PHONE = { width: 440, height: 956 };
const RIDER = { latitude: 40.8757, longitude: -75.7324 };
const TITLE = "Saved exact loop";
const LOOP_GPX = "tests/fixtures/import/loop.gpx";

test.use({ viewport: PHONE, hasTouch: true, geolocation: RIDER, permissions: ["geolocation"] });
// Plan, save, reload, reopen, then plan again: several fixture plans with their
// 2 s latency window, so this one story gets more than the 30 s default.
test.setTimeout(120_000);

/** Every `/api/route-plan` request from now on: each one is the router being asked. */
function countPlanRequests(page: Page): { readonly count: () => number } {
  let count = 0;
  page.on("request", (request) => {
    if (request.url().includes("/api/route-plan")) count += 1;
  });
  return { count: () => count };
}

async function coldLoad(page: Page): Promise<void> {
  await page.goto("/?edit");
  await expect(plannerMap(page)).toBeVisible();
  await expect(plannerMap(page)).toHaveAttribute("data-map-load", "ready", { timeout: 30_000 });
  await settledExtent(page);
}

/** The planner's phone summary numbers: the big time, and the miles beside it. */
async function plannerNumbers(page: Page): Promise<{ readonly time: string; readonly miles: string }> {
  const summary = page.getByTestId("route-summary");
  await expect(summary).toBeVisible({ timeout: 30_000 });
  const time = (await summary.locator(".og-phone-summary__time").textContent())?.trim() ?? "";
  const facts = (await summary.locator(".og-phone-summary__arrive").textContent()) ?? "";
  const miles = /[\d.]+ mi/.exec(facts)?.[0] ?? "";
  return { time, miles };
}

test("a saved loop reopens from My rides as the same ride, with no new plan", async ({ page }, testInfo) => {
  await coldLoad(page);
  if (await page.getByTestId("ride-shape-loop").isVisible()) {
    await page.getByTestId("ride-shape-loop").check();
  } else {
    await chooseLoop(page);
  }
  await pressPlan(page);
  await expect(page.getByTestId("status-line")).toHaveText("Ride ready.", { timeout: 30_000 });
  const planned = await plannerNumbers(page);
  expect(planned.time).not.toBe("");
  expect(planned.miles).not.toBe("");

  // One tap saves under an automatic name; the rider renames it in place (R3-4).
  await page.getByTestId("summary-save").click();
  await expect(page.getByTestId("summary-save")).toHaveText("Saved");
  await page.getByTestId("ride-title-edit").click();
  await page.getByTestId("ride-title-input").fill(TITLE);
  await page.getByTestId("ride-title-input").press("Enter");
  await expect(page.getByTestId("phone-destination")).toHaveText(TITLE);
  await page.reload();
  await expect(plannerMap(page)).toBeVisible();

  await page.goto("/rides");
  const open = page.getByRole("button", { name: `Open ${TITLE}` });
  await expect(open).toBeVisible();
  const card = (await page.locator(".og-rides__row-open", { has: page.getByText(TITLE, { exact: true }) }).textContent()) ?? "";
  // The saved card states the numbers the planner showed when it was saved.
  expect(card).toContain(planned.miles);
  expect(card).toContain(planned.time);

  const plans = countPlanRequests(page);
  await open.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("next-ride-lead")).toContainText(TITLE, { timeout: 20_000 });
  // The same ride in the planner, where its stops are changed.
  await page.goto("/?edit");
  const reopened = await plannerNumbers(page);
  expect(reopened).toEqual(planned);
  await expect(page.getByTestId("start-ride")).toBeEnabled();
  // A saved ride is titled by its own name, in the same summary a fresh loop uses.
  await expect(page.getByTestId("phone-destination")).toHaveText(TITLE);
  await expect(page.getByText(/Restored your ride|Planning failed/)).toHaveCount(0);
  // Long enough for the restore rule and the settle window to have asked, if they would.
  await page.waitForTimeout(3_000);
  expect(plans.count()).toBe(0);
  expect(await plannerNumbers(page)).toEqual(planned);

  // Proof pictures for the PR (both themes); not compared against anything.
  await page.screenshot({ path: testInfo.outputPath("reopened-saved-phone-light.png") });
  // Auto follows the sun (R3-4), so the night picture asks for Night outright
  // rather than relying on the phone's dark switch at whatever hour CI runs.
  await page.evaluate(() => window.localStorage.setItem("og-appearance", "night"));
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night");
  await expect(page.getByTestId("phone-destination")).toHaveText(TITLE);
  await page.screenshot({ path: testInfo.outputPath("reopened-saved-phone-dark.png") });
  await page.evaluate(() => window.localStorage.removeItem("og-appearance"));
  await page.reload();
  await expect(page.getByTestId("phone-destination")).toHaveText(TITLE);

  // "Plan it again" is the one way to ask the router, and it says what changed.
  // It is a secondary action, under the ride in the sheet: open the sheet to reach it.
  const planAgain = page.getByTestId("plan-it-again");
  const sheet = page.getByTestId("planner-sheet");
  for (let step = 0; step < 2 && (await sheet.getAttribute("data-detent")) !== "full"; step += 1) {
    await page.getByTestId("sheet-handle").click();
  }
  await planAgain.scrollIntoViewIfNeeded();
  await planAgain.click();
  await expect(page.getByTestId("status-line")).toContainText("Planned again", { timeout: 30_000 });
  expect(plans.count()).toBeGreaterThan(0);
});

test("an imported loop opens as its own line, never as a failed plan", async ({ page }, testInfo) => {
  // Choosing the file is the whole flow: it is added and opened on the map.
  await page.goto("/rides");
  const plans = countPlanRequests(page);
  await page.getByLabel("Import GPX, KML, or KMZ").setInputFiles(LOOP_GPX);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("next-ride-lead")).toBeVisible({ timeout: 30_000 });
  await page.goto("/?edit");
  await expect(page.getByTestId("route-summary")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("start-ride")).toBeEnabled();
  await expect(page.getByText(/Planning failed/)).toHaveCount(0);
  // A loop is a loop from its start, never "To" the place it began.
  await expect(page.getByTestId("phone-destination")).not.toHaveText(/^To /);
  await page.waitForTimeout(3_000);
  expect(plans.count()).toBe(0);
  await page.screenshot({ path: testInfo.outputPath("imported-loop-phone-light.png") });
});
