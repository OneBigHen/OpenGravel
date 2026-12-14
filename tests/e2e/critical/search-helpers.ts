import { expect, type Page } from "@playwright/test";

export async function searchPlace(page: Page, query: string, slot: "start" | "finish" = "finish") {
  const compact = (page.viewportSize()?.width ?? 1440) <= 1180;
  const field = page.getByTestId(compact ? "top-place-search" : `${slot}-search`);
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

/** Map-first phones disclose categories; tablet/landscape keep their own layout. */
export async function findNearby(page: Page, id: string): Promise<void> {
  const trigger = page.getByTestId("nearby-places-toggle");
  if (await trigger.isVisible() && await trigger.getAttribute("aria-expanded") === "false") await trigger.click();
  await page.getByTestId(`search-chip-${id}`).click();
}

/** Starting without a route is an intentional two-step action on the phone map. */
export async function chooseUnplannedRide(page: Page, testId: "record-a-ride" | "just-ride"): Promise<void> {
  const trigger = page.getByTestId("ride-options-trigger");
  if (await trigger.isVisible() && !(await page.getByTestId(testId).isVisible())) await trigger.click();
  await page.getByTestId(testId).click();
}

/** Phones disclose Loop with the other ride actions; wider layouts keep it in the planner. */
export async function chooseLoop(page: Page): Promise<void> {
  const loop = page.getByTestId("loop-near-me");
  const ride = page.getByTestId("ride-options-trigger");
  if (await ride.isVisible() && !(await loop.isVisible())) await ride.click();
  await loop.click();
}
