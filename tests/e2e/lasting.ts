import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test as base } from "@playwright/test";

export { expect, type BrowserContext, type Page } from "@playwright/test";

/**
 * For the specs that keep a map or a ride on the device. Playwright's own page is
 * a private window, and Safari's private windows have no file storage at all, so
 * there every download fails before the test begins. On Safari's engine these run
 * in an ordinary window with a folder of its own, as on a rider's phone.
 */
export const test = base.extend({
  context: async ({ context, playwright, browserName, contextOptions, baseURL, viewport, hasTouch, permissions, geolocation, storageState, serviceWorkers }, provide) => {
    if (browserName !== "webkit") {
      await provide(context);
      return;
    }
    const folder = mkdtempSync(join(tmpdir(), "og-lasting-"));
    const lasting = await playwright.webkit.launchPersistentContext(folder, {
      ...contextOptions, baseURL, viewport, hasTouch, permissions, geolocation, serviceWorkers,
    });
    // An ordinary window cannot be opened with storage already in it.
    const seeds = typeof storageState === "object" ? storageState.origins.flatMap((origin) => origin.localStorage) : [];
    await lasting.addInitScript((items) => {
      if (localStorage.getItem("og-e2e-seeded") !== null) return;
      localStorage.setItem("og-e2e-seeded", "1");
      for (const { name, value } of items) localStorage.setItem(name, value);
    }, seeds);
    await provide(lasting);
    await lasting.close();
    await rm(folder, { recursive: true, force: true });
  },
  // A tab of its own: closing the last one of an ordinary window takes the window with it.
  page: async ({ context }, provide) => { await provide(await context.newPage()); },
});
