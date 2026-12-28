import { expect, test } from "../lasting";

/** The road's part of a ride's details tells the water crossings on it, and a tap shows the first on the map. */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test("a ride with water crossings says where they are and that the river is up", async ({ page, context }, testInfo) => {
  const asked: { line: [number, number][] }[] = [];
  await page.route("**/api/water-crossings", async (route) => {
    asked.push(route.request().postDataJSON() as { line: [number, number][] });
    await route.fulfill({ json: { alongMeters: [1_600, 6_400], river: { name: "Pine Creek at Cedar Run", level: "very-high", awayMeters: 5_000 }, riversRead: true } });
  });
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 40.1385, longitude: -75.4385 });
  await page.goto("/");
  await expect(page.getByTestId("start-ride")).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId("next-grip").click();
  const water = page.getByTestId("ride-water");
  await expect(water).toContainText("2 water crossings on the map, at miles 1.0 and 4.0");
  await expect(water).toContainText("Pine Creek at Cedar Run, 3.1 mi away, is very high for today's date.");
  expect(asked[0]!.line.length).toBeGreaterThan(1);
  await water.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("water.png") });
  await water.getByRole("button", { name: /Show the first on the map/ }).click();
  await expect(page.getByTestId("next-planner")).not.toHaveAttribute("data-sheet", "full");
});
