import { expect, test } from "@playwright/test";

import { rideMapReady, startRide } from "./ride-focus-helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
test.describe.configure({ timeout: 120_000 });

/**
 * Asking the ride out loud (#534). The phone's own recogniser is a plugin of the
 * iPhone app, so a stand-in "hears" the sentences here: this proves what the
 * ride does with the words, not that an iPhone hears them over the wind.
 */
test("a rider asks for gas out loud, says yes, and the ride goes by it", async ({ page, browserName }, testInfo) => {
  await page.addInitScript(() => {
    const heard = ["how far", "find gas", "yes"];
    const said: string[] = [];
    Object.assign(window, { rideSaid: said, Capacitor: { isNativePlatform: () => true, Plugins: {
      OpenGravelListen: {
        isAvailable: async () => ({ available: true }),
        listen: async () => { await new Promise((resolve) => setTimeout(resolve, 700)); return { text: heard.shift() ?? "" }; },
        stop: async () => undefined,
      },
      TextToSpeech: { speak: async ({ text }: { text: string }) => { said.push(text); await new Promise((resolve) => setTimeout(resolve, 700)); }, stop: async () => undefined },
    } } });
  });
  // Playwright's Safari refuses location for good, so the ride gets a phone's own answers there.
  if (browserName === "webkit") await page.addInitScript(() => {
    const fix = (ok: PositionCallback) => window.setInterval(() => {
      if (location.pathname !== "/ride") return;
      ok({ timestamp: Date.now(), coords: { latitude: 40.1385, longitude: -75.4385, accuracy: 5, altitude: null, altitudeAccuracy: null, heading: null, speed: 0 } } as GeolocationPosition);
    }, 500);
    Object.defineProperty(Navigator.prototype, "geolocation", { configurable: true, get: () => ({
      watchPosition: fix, clearWatch: (id: number) => window.clearInterval(id), getCurrentPosition: (ok: PositionCallback) => { fix(ok); },
    }) });
  });
  await page.route("**/api/geocode?*", (route) => route.fulfill({ json: { status: "ok", places: [
    { id: "fixture:gas", label: "Ridge Road Gas, PA", name: "Ridge Road Gas", context: "PA", coordinate: { lon: -75.4345, lat: 40.1335 }, provider: "fixture" },
  ] } }));
  await startRide(page);
  await rideMapReady(page);

  // Still exactly three buttons for a thumb: the whole route, ask, mute.
  const button = page.getByTestId("ride-voice");
  await expect(button).toBeVisible();
  await expect(page.getByTestId("ride-search-along")).toHaveCount(0);

  await button.click();
  await expect(page.getByTestId("ride-voice-title")).toHaveText("Listening…");
  await page.screenshot({ path: testInfo.outputPath("voice-listening.png") });
  await expect(page.getByTestId("ride-voice-title")).toHaveText(/ left$/);
  await page.getByTestId("ride-voice-close").click();
  await expect(page.getByTestId("ride-voice-card")).toHaveCount(0);

  const asked = page.waitForRequest((request) => request.url().includes("/api/route-plan") && (request.postData() ?? "").includes("40.1335"));
  await button.click();
  await expect(page.getByTestId("ride-voice-title")).toHaveText("Ridge Road Gas");
  await expect(page.getByTestId("ride-voice-yes")).toHaveText("Add stop");
  await page.screenshot({ path: testInfo.outputPath("voice-question.png") });
  await asked;
  await expect(page.getByTestId("ride-voice-card")).toHaveCount(0);
  await expect(page.getByTestId("ride-focus")).toHaveAttribute("data-status", "ready");
  const said = await page.evaluate(() => (window as unknown as { rideSaid: string[] }).rideSaid);
  expect(said.some((line) => /^Ridge Road Gas\. .*Add stop\?$/.test(line))).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("voice-after.png") });
});
