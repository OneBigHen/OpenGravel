import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });

test("phone map shows only the actions needed before a ride", async ({ page }, info) => {
  await page.goto("/");
  const nearby = page.getByRole("button", { name: "Nearby places", exact: true });
  const gas = page.getByTestId("search-chip-gas");
  const ride = page.getByRole("button", { name: "Ride options", exact: true });
  await expect(page.getByTestId("primary-nav")).toBeHidden();
  await expect(gas).toBeHidden();
  await expect(page.getByTestId("record-a-ride")).toBeHidden();
  await expect(page.getByTestId("just-ride")).toBeHidden();
  await expect(page.getByTestId("surprise-me")).toBeHidden();
  const loop = page.getByTestId("loop-near-me");
  await expect(loop).toBeInViewport({ ratio: 1 });
  await expect(ride).toBeInViewport({ ratio: 1 });
  await info.attach("map home, day", { body: await page.screenshot(), contentType: "image/png" });

  await nearby.click();
  await expect(nearby).toHaveAttribute("aria-expanded", "true");
  await expect(gas).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(gas).toBeHidden();
  await expect(nearby).toBeFocused();
  await page.getByTestId("app-menu").click();
  await expect(page.getByRole("link", { name: "Explore rides", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "My rides", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  await ride.click();
  await expect(page.getByTestId("just-ride")).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("record-a-ride")).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("surprise-me")).toBeInViewport({ ratio: 1 });
  await info.attach("ride options, day", { body: await page.screenshot(), contentType: "image/png" });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Ride options" })).toBeHidden();
  await expect(ride).toBeFocused();
});

test("narrow night map leaves room to search and find a stop", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => localStorage.setItem("og-appearance", "night"));
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night");
  const nearby = page.getByTestId("nearby-places-toggle");
  await expect(nearby).toBeInViewport({ ratio: 1 });
  const home = await page.getByTestId("planner-sheet").boundingBox();
  expect(home?.height).toBeLessThanOrEqual(125);
  await nearby.click();
  await expect(page.getByRole("group", { name: "Nearby places", exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("search-chip-coffee")).toBeInViewport({ ratio: 1 });
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(320);
  await info.attach("nearby places at 320px, night", { body: await page.screenshot(), contentType: "image/png" });
});

test("ride options leads with the no-destination ride and explains each choice", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("ride-options-trigger").click();
  const dialog = page.getByRole("dialog", { name: "Ride options" });
  const choices = dialog.locator("button[data-testid]");
  await expect(choices).toHaveText([
    /Free Ride\s*Get road ideas as you go/,
    /Record\s*Save your GPS track/,
    /Surprise me\s*Plan a loop for me/,
  ]);
});
