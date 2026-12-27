import { expect, test } from "@playwright/test";
import { placeEndpoint, plannerMap, pressPlan, settledExtent } from "./map-helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });

const OLD_START = { lat: 40.1385, lon: -75.4385 };
const OLD_FINISH = { lat: 40.1325, lon: -75.4335 };
const NEW_START = { lat: 40.1365, lon: -75.436 };

// The pin landed and the sheet stayed lowered and empty, so nothing said what to do next.
test("a new start after closing a ride brings the sheet back with the next step", async ({ page }, info) => {
  await page.goto("/?edit");
  await expect(plannerMap(page)).toBeVisible();
  await settledExtent(page);
  await placeEndpoint(page, "start", OLD_START);
  await placeEndpoint(page, "finish", OLD_FINISH);
  await pressPlan(page);
  await expect(page.getByTestId("status-line")).toHaveText("Ride ready.");
  await page.getByTestId("trip-close").click();
  await expect(page.getByTestId("undo-clear")).toBeVisible();
  await placeEndpoint(page, "start", NEW_START);
  await expect(page.getByTestId("finish-search")).toBeInViewport({ ratio: 1 });
  await info.attach("New start after closing a ride", { body: await page.screenshot(), contentType: "image/png" });
  // Once per start: a rider who lowers the sheet again keeps it lowered.
  await page.getByTestId("sheet-handle").click();
  await expect(page.getByTestId("planner-dock")).not.toHaveAttribute("data-detent", "half");
});
