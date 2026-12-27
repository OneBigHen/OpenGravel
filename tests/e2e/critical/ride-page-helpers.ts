import { expect, type Page } from "@playwright/test";

/** Everything the ride's own page says: on a phone the sheet starts low, beside a wide map it is all there. */
export async function openRideDetails(page: Page): Promise<void> {
  await expect(page.getByTestId("ride-page")).toBeVisible({ timeout: 30_000 });
  const details = page.getByTestId("ride-page-details");
  for (let step = 0; step < 2 && (await page.getByTestId("ride-page").getAttribute("data-sheet")) !== "full"; step += 1) {
    if (!(await page.getByTestId("ride-page-grip").isVisible())) break;
    await page.getByTestId("ride-page-grip").click();
  }
  await expect(details).not.toHaveAttribute("inert");
}
