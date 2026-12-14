import { expect, test } from "@playwright/test";
import { openMapSearch, openManualPlanner } from "./search-helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });

test("Explore and My rides remain accessible without a persistent tab bar", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("primary-nav")).toBeHidden();
  await page.getByTestId("app-menu").click();
  await expect(page.getByRole("link", { name: "Explore rides", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "My rides", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("app-menu")).toBeFocused();
});

test("a narrow night map has a quiet home and usable nearby search", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => localStorage.setItem("og-appearance", "night"));
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night");
  await expect(page.getByTestId("planner-sheet")).toBeHidden();
  await openMapSearch(page);
  const nearby = page.getByTestId("nearby-places-toggle");
  await expect(nearby).toBeInViewport({ ratio: 1 });
  await nearby.click();
  // Mornings promote Coffee to the smart "before you ride" chip; either is Coffee.
  const coffee = page.getByTestId("top-search").locator('[data-chip="coffee"]');
  await expect(coffee).toBeVisible();
  await coffee.click({ trial: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await info.attach("Nearby, narrow night", { body: await page.screenshot(), contentType: "image/png" });
  await page.keyboard.press("Escape");
  await expect(coffee).toBeHidden();
  await expect(nearby).toBeFocused();
});

test("manual route planning is reachable without an idle grab handle", async ({ page }) => {
  await page.goto("/");
  await openManualPlanner(page);
  await expect(page.getByTestId("planner-sheet")).toHaveAttribute("data-detent", "full");
  await expect(page.getByTestId("start-search")).toBeVisible();
  await expect(page.getByTestId("finish-search")).toBeVisible();
});

test("My rides on a phone is a page off the map: Back to map, no tab bar", async ({ page }) => {
  await page.goto("/rides");
  await expect(page.getByRole("heading", { name: "My rides", exact: true })).toBeVisible();
  await expect(page.getByTestId("primary-nav")).toBeHidden();
  const back = page.getByTestId("rides-back-to-map");
  await expect(back).toBeInViewport({ ratio: 1 });
  expect((await back.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await back.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("top-place-search")).toBeVisible();
});
