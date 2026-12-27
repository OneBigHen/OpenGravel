import { expect, test } from "@playwright/test";

import { placeEndpoint, plannerMap, pressPlan, settledExtent } from "./map-helpers";
import { clickInRideSheet, RIDE_FIXTURE_DESTINATION, RIDE_FIXTURE_START } from "./ride-focus-helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });

test("a phone rider can compare, inspect the map, start, and undo a spot report", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/?edit");
  await expect(plannerMap(page)).toBeVisible();
  await settledExtent(page);
  await placeEndpoint(page, "start", RIDE_FIXTURE_START);
  await placeEndpoint(page, "finish", RIDE_FIXTURE_DESTINATION);
  await pressPlan(page);

  const summary = page.getByTestId("route-summary");
  const compare = summary.getByTestId("compare-rides");
  await compare.click();
  const alternatives = page.getByTestId("phone-alternatives");
  const alternate = alternatives.locator('button[data-testid^="route-option-"][aria-pressed="false"]').first();
  await expect(summary.getByTestId("ride-comparison-reference")).toContainText("Compared with Fastest");
  const compareStatus = summary.getByTestId("ride-comparison-selected");
  const alternateName = await alternate.locator(".og-phone-choice__role").innerText();
  await expect(alternatives.getByTestId("ride-tradeoff-facts").filter({ hasText: "Time baseline" })).toHaveCount(1);
  await expect(alternatives.getByTestId("ride-tradeoff-facts").filter({ hasText: "Surface unknown" }).first()).toBeVisible();
  const alternateId = await alternate.getAttribute("data-testid");
  expect(alternateId).toBeTruthy();
  await alternate.click();
  // Reopen if selection took the rider back to the summary.
  if (!(await alternatives.isVisible())) await compare.click();
  await expect(alternatives.getByTestId(alternateId!)).toHaveAttribute("aria-pressed", "true");
  await expect(compareStatus).toContainText(`Selected: ${alternateName}`);
  await expect(summary.getByTestId("ride-comparison-reference")).toContainText("Compared with Fastest");
  const optionSizes = await alternatives.locator("button").evaluateAll((buttons) =>
    buttons.map((button) => ({ height: button.getBoundingClientRect().height, width: button.clientWidth, content: button.scrollWidth })),
  );
  for (const size of optionSizes) {
    expect(size.height).toBeGreaterThanOrEqual(56);
    expect(size.content).toBeLessThanOrEqual(size.width + 1);
  }
  await expect(compare).toContainText("Back to ride");
  const comparisonMap = summary.getByRole("button", { name: "Full map" });
  await comparisonMap.press("Enter");
  await expect(alternatives).toBeHidden();
  await page.getByRole("button", { name: "Show ride" }).press("Enter");
  await expect(comparisonMap).toBeFocused();
  await expect(alternatives.getByTestId(alternateId!)).toHaveAttribute("aria-pressed", "true");
  await expect(compareStatus).toContainText(`Selected: ${alternateName}`);
  await compare.click();

  const facts = summary.getByTestId("peek-facts");
  const chosenFacts = await facts.textContent();
  expect(chosenFacts?.trim()).toBeTruthy();
  const fullMap = summary.getByRole("button", { name: "Full map" });
  await fullMap.press("Enter");
  const showRide = page.getByRole("button", { name: "Show ride" });
  await expect(showRide).toBeFocused();
  await expect(summary).toBeHidden();
  await showRide.press("Enter");
  await expect(fullMap).toBeFocused();
  await expect(facts).toHaveText(chosenFacts!);

  await compare.click();
  await expect(alternatives.getByTestId(alternateId!)).toHaveAttribute("aria-pressed", "true");
  await compare.click();
  await summary.getByRole("button", { name: "Start ride" }).click();
  await expect(page).toHaveURL(/\/ride$/);
  await expect(page.getByTestId("ride-focus")).toHaveAttribute("data-status", "ready");

  const reports = () => page.evaluate((): { kind: string }[] => JSON.parse(localStorage.getItem("og-rider-reports") ?? "[]"));
  await expect.poll(reports).toEqual([]);
  await clickInRideSheet(page, "ride-menu-road-blocked-row", "road-blocked-sheet");
  await page.getByTestId("road-blocked-gate").click();
  await expect.poll(reports).toEqual([expect.objectContaining({ kind: "gate-closed" })]);
  await page.getByTestId("road-blocked-undo").click();
  await expect.poll(reports).toEqual([]);
});
