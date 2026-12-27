import { expect, test } from "@playwright/test";
import { openMapSearch, openManualPlanner } from "./search-helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });

test("the Library and saved rides remain accessible without a persistent tab bar", async ({ page }) => {
  await page.goto("/?edit");
  await expect(page.getByTestId("primary-nav")).toBeHidden();
  await page.getByTestId("app-menu").click();
  await expect(page.getByRole("link", { name: "Library", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Saved rides", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("app-menu")).toBeFocused();
});

test("a narrow night map has a quiet home and usable nearby search", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => localStorage.setItem("og-appearance", "night"));
  await page.goto("/?edit");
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
  await page.goto("/?edit");
  await openManualPlanner(page);
  await expect(page.getByTestId("planner-sheet")).toHaveAttribute("data-detent", "full");
  await expect(page.getByTestId("start-search")).toBeVisible();
  await expect(page.getByTestId("finish-search")).toBeVisible();
});
