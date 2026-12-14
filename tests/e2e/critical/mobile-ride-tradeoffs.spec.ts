import { expect, test } from "@playwright/test";

import type { RoutePlanSuccessBody } from "../../../src/application/planner/ports/route-plan-contract";
import { directionsTo } from "./search-helpers";

test.use({ viewport: { width: 320, height: 700 }, hasTouch: true, reducedMotion: "reduce" });

test("a narrow phone can distinguish the extra road miles worth a detour", async ({ page }, info) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => localStorage.setItem("og-appearance", "night"));
  // Add known, completely classified road evidence to the canned plan. This
  // checks the real UI decision, not the accuracy of any live road data.
  await page.route("**/api/route-plan", async (route) => {
    const response = await route.fetch();
    const body = await response.json() as RoutePlanSuccessBody;
    const candidates = body.bundle?.candidates;
    if (!response.ok() || !candidates?.length) return route.fulfill({ response });
    const quickest = Math.min(...candidates.map((candidate) => candidate.durationSeconds));
    const updated = candidates.map((candidate) => {
      const total = candidate.distanceMeters;
      const gravel = candidate.durationSeconds === quickest ? 0 : Math.min(805, total);
      const evidence = { status: "known" as const, confidence: 1, coverage: 1, provenance: [{ id: "test-road-survey", label: "Canned road survey", category: "survey" as const }] };
      return {
        ...candidate,
        evidence: {
          ...candidate.evidence,
          curvature: { ...evidence, value: { curvyMeters: gravel > 0 ? 966 : 0 } },
          surfaceMix: {
            ...evidence,
            value: {
              surface: "paved", pavedMeters: total - gravel, inferredPavedMeters: 0,
              gravelMeters: gravel, dirtMeters: 0, unknownMeters: 0, unit: 1,
              unpavedShare: gravel / total,
            },
          },
        },
      };
    });
    await route.fulfill({ response, json: { ...body, bundle: { ...body.bundle, candidates: updated } } });
  });

  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night");
  await directionsTo(page);
  const compare = page.getByTestId("route-summary").getByTestId("compare-rides");
  await compare.click();
  const options = page.getByTestId("phone-alternatives");
  const detour = options.getByRole("button").filter({ hasText: "0.5 mi more unpaved" });
  await expect(detour).toContainText("0.6 mi more curves");
  // The fixture reads 3 min and 4 min; a second rounding must not say +2.
  await expect(detour.locator(".og-phone-choice__delta")).toContainText("+1 min");
  await expect(options.getByText("Time baseline", { exact: true })).toBeVisible();
  await detour.click();
  await expect(detour).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("ride-comparison-selected")).toContainText("Selected:");
  await expect(compare).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("route-summary").getByRole("button", { name: "Full map" })).toBeInViewport({ ratio: 1 });
  const sizes = await detour.evaluate((button) => ({
    target: button.getBoundingClientRect().height, view: button.clientWidth, content: button.scrollWidth,
  }));
  expect(sizes.target).toBeGreaterThanOrEqual(56);
  expect(sizes.content).toBeLessThanOrEqual(sizes.view + 1);
  await info.attach("tradeoffs at 320px, night", { body: await page.screenshot(), contentType: "image/png" });
});
