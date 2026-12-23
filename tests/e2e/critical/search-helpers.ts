import { expect, type Page } from "@playwright/test";

export async function searchPlace(page: Page, query: string, slot: "start" | "finish" = "finish") {
  const compact = (page.viewportSize()?.width ?? 1440) <= 1180;
  const field = page.getByTestId(compact ? "top-place-search" : `${slot}-search`);
  if (compact) await searchHydrated(page);
  await field.fill(query);
  await field.press("Enter");
  await expect(page.getByTestId("place-sheet")).toBeVisible();
}

export async function directionsTo(page: Page, query = "Hawk Mountain Sanctuary") {
  await page.context().setGeolocation({ latitude: 40.8757, longitude: -75.7324 });
  await page.context().grantPermissions(["geolocation"]);
  await searchPlace(page, query);
  await page.getByTestId("place-directions").click();
  await expect(page.getByTestId("place-sheet")).toHaveCount(0);
}

export async function chooseStart(page: Page, query = "Jim Thorpe") {
  await searchPlace(page, query, "start");
  await page.getByTestId("place-sheet").getByRole("button", { name: "Start here" }).click();
}

/**
 * The phone layout is only known after hydration (the server renders the wide
 * one), so a helper that branches on it, or taps before it, waits for React to
 * own the page first.
 */
export async function searchHydrated(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    // `main#main` exists at every width (the desktop rail has no top search bar).
    const main = document.querySelector("main#main");
    return main !== null && Object.keys(main).some((key) => key.startsWith("__reactProps$"));
  });
}

export async function openMapSearch(page: Page): Promise<void> {
  // A tap before hydration focuses a plain field that never opens the shortcuts.
  await searchHydrated(page);
  await expect(page.locator("[data-testid='top-search'][data-map-first]")).toBeVisible();
  await page.getByTestId("top-place-search").click();
  await expect(page.getByRole("region", { name: "Search and ride shortcuts" })).toBeVisible();
}

export async function openMoreRideActions(page: Page): Promise<void> {
  const more = page.getByText("More ways to ride", { exact: true });
  await expect(more).toBeVisible();
  if (!(await more.evaluate((element) => element.closest("details")?.open))) await more.click();
}

export async function openManualPlanner(page: Page): Promise<void> {
  await openMapSearch(page);
  await openMoreRideActions(page);
  await page.getByTestId("open-manual-planner").click();
}

async function discloseMapSearch(page: Page, action: string): Promise<void> {
  await searchHydrated(page);
  const mapFirst = page.locator("[data-testid='top-search'][data-map-first]");
  // Which of the two this screen has is only known a moment after the page is up.
  await mapFirst.or(page.getByTestId(action)).first().waitFor({ timeout: 5_000 }).catch(() => undefined);
  if (await mapFirst.isVisible() &&
      !(await page.getByTestId(action).isVisible())) await openMapSearch(page);
}

/** Map-first phones disclose categories in search; wider layouts have their own. */
export async function findNearby(page: Page, id: string): Promise<void> {
  await discloseMapSearch(page, "nearby-places-toggle");
  const trigger = page.getByTestId("nearby-places-toggle");
  if (await trigger.isVisible() && await trigger.getAttribute("aria-expanded") === "false") await trigger.click();
  await page.getByTestId(`search-chip-${id}`).click();
}

export async function chooseUnplannedRide(page: Page, testId: "record-a-ride" | "just-ride"): Promise<void> {
  await discloseMapSearch(page, "just-ride");
  if (testId === "record-a-ride" && !(await page.getByTestId(testId).isVisible())) await openMoreRideActions(page);
  await page.getByTestId(testId).click();
}

export async function chooseLoop(page: Page): Promise<void> {
  await discloseMapSearch(page, "loop-near-me");
  await page.getByTestId("loop-near-me").click();
  if (await page.getByTestId("quick-loop-120").isVisible()) await page.getByTestId("quick-loop-120").click();
}
