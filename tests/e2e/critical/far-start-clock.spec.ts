import { expect, test } from "@playwright/test";

test.use({
  viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce",
  // About 65 miles north of where the sample ride starts.
  permissions: ["geolocation"], geolocation: { latitude: 40.68, longitude: -105.015 },
});

for (const ui of ["classic", "next"] as const) {
  test(`a ride that starts far away promises no time back (${ui})`, async ({ page }) => {
    // QA 2026-12-22: a ride 70 mi off said "Back 9:46 PM", as if the rider were already there.
    await page.goto(`/explore/sample-ridge-loop?ui=${ui}`);
    if (ui === "classic") {
      await expect(page.getByTestId("ride-to-start")).toContainText(/\d+ mi/, { timeout: 30_000 });
      await page.getByTestId("ride-this").click();
      const summary = page.getByTestId("route-summary");
      await expect(summary).toContainText(/\d+ mi to the start/, { timeout: 30_000 });
      await expect(summary).not.toContainText(/Back \d|Arrive \d/);
      await expect(page.getByTestId("ride-daylight")).toContainText(/mi to the start first/);
      await expect(summary).not.toContainText(/Good to go now|Starts in the dark|(before|after) sunset/);
    } else {
      await expect(page.getByTestId("ride-page")).toContainText(/\d+ mi away\. Start guides you there first/, { timeout: 30_000 });
      await expect(page.getByTestId("ride-page")).not.toContainText(/after sunset/);
    }
  });
}
