import { directionsTo } from "./search-helpers";
import { expect, test, type Page } from "@playwright/test";
import { placeEndpoint, plannerMap, pressPlan, settledExtent } from "./map-helpers";

/** Layout evidence uses the labeled geocoder/router fixtures. It does not
 * establish real-road quality or physical-phone acceptance. */
async function chooseEndpoints(page: Page) { await directionsTo(page); }

async function doubleTextSize(page: Page) {
  // Snapshot sizes before changing them so nested text is doubled only once.
  await page.evaluate(() => {
    const elements = Array.from(document.querySelectorAll<HTMLElement>(
      "p, span, button, a, label, legend, h1, h2, h3, input, select, summary, .og-planner__nav-shell",
    )).filter((element) => !element.closest("svg") && element.textContent?.trim());
    const sizes = elements.map((element) => ({ element, size: parseFloat(getComputedStyle(element).fontSize) }));
    for (const { element, size } of sizes) element.style.fontSize = `${size * 2}px`;
  });
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(plannerMap(page)).toBeVisible();
  await settledExtent(page);
});

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
  test(`top search and categories stay reachable at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.getByTestId("top-place-search").fill("Jim Thorpe");
    await expect(page.getByTestId("top-place-search-results").getByTestId("place-option")).toBeVisible();
    await expect(page.getByTestId("search-chip-gas")).toBeHidden();
    await expect(page.getByTestId("top-place-search")).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("finish-search")).toHaveCount(0);
    await page.getByTestId("top-place-search").press("Tab");
    await page.getByTestId("nearby-places-toggle").click();
    await expect(page.getByTestId("search-chip-gas")).toBeInViewport({ ratio: 1 });
  });

  test(`endpoint controls have separate targets at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await chooseEndpoints(page);
    // Edit the ride once it is found: an answer that lands mid-edit swaps the
    // sheet back to the route options.
    await expect(page.getByTestId("start-ride")).toBeVisible();
    await page.getByTestId("trip-edit").click();
    const controls = await page.locator(".og-composer").evaluate((composer) => {
      const ids = ["start-chip", "finish-chip", "start-change", "finish-change", "swap-endpoints"];
      return ids.map((id) => {
        const control = composer.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        if (control === null) throw new Error(`${id} must be measurable`);
        const { left, right, top, bottom, width, height } = control.getBoundingClientRect();
        return { id, left, right, top, bottom, width, height };
      });
    });
    for (const control of controls) {
      expect(control.width, `${control.id} width`).toBeGreaterThanOrEqual(44);
      expect(control.height, `${control.id} height`).toBeGreaterThanOrEqual(44);
    }
    for (const [index, first] of controls.entries()) {
      for (const second of controls.slice(index + 1)) {
        const intersects = first.left < second.right && second.left < first.right
          && first.top < second.bottom && second.top < first.bottom;
        expect(intersects, `${first.id} overlaps ${second.id}`).toBe(false);
      }
    }
  });
}

test("small-phone ride style has a named entry and the plan stays visible while editing", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await chooseEndpoints(page);
  // Options waits in the full sheet (at half it would be cut by the edge).
  await page.getByTestId("sheet-handle").press("ArrowUp");
  await page.getByTestId("route-options-settings").click();
  await expect(page.getByTestId("planner-sheet")).toHaveAttribute("data-detent", "full");
  await page.getByRole("button", { name: /Ride style and lenses/ }).click();
  const replan = page.waitForRequest((request) => request.url().includes("/api/route-plan") && request.method() === "POST"
    && request.postDataJSON().request.options.roadCharacter === "curvy");
  await page.getByTestId("road-character-curvy").check();
  await replan;
  const sheetBody = page.getByTestId("sheet-scroll");
  await sheetBody.evaluate((element) => { element.scrollTop = 0; });
  // The style change plans by itself once the rider stops changing it (04 §21), so
  // what has to stay visible in the edited sheet is the plan itself — its status
  // line and the ride it produces — rather than a commitment button the pick
  // already pressed.
  await page.getByTestId("back-to-options").click();
  await page.getByTestId("back-to-options").click();
  await page.getByTestId("start-ride").scrollIntoViewIfNeeded();
  await expect(page.getByTestId("status-line")).toHaveText("Ride ready.");
  await expect(page.getByTestId("start-ride")).toBeInViewport({ ratio: 1 });
});

test("320px result fits its sheet and keeps the header controls on one row", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  await expect(plannerMap(page)).toBeVisible();
  await settledExtent(page);
  await placeEndpoint(page, "start", { lat: 40.1385, lon: -75.4385 });
  await placeEndpoint(page, "finish", { lat: 40.1325, lon: -75.4335 });
  await pressPlan(page);
  await expect(page.getByTestId("status-line")).toHaveText("Ride ready.");
  await page.getByTestId("sheet-handle").click();
  const head = page.getByTestId("planner-sheet");
  // Measure together: separate protocol calls can sample different frames
  // while the expanding sheet's max-height transition moves the whole head.
  const boxes = await head.evaluate((element) => {
    const box = (id: string) => {
      const control = element.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      if (control === null) throw new Error(`${id} must be measurable`);
      const { y, width, height } = control.getBoundingClientRect();
      return { id, y, width, height };
    };
    return ["undo", "redo", "clear-ride", "sheet-handle"].map(box);
  });
  const handle = boxes.find((box) => box.id === "sheet-handle")!;
  const clear = boxes.find((box) => box.id === "clear-ride")!;
  expect(clear.height).toBeGreaterThanOrEqual(48);
  // Google's slim grab bar: 24px drawn, plus a 12px lip over the sheet's edge.
  expect(handle.height).toBeGreaterThanOrEqual(24);
  for (const { id, ...box } of boxes.filter((box) => box.id !== "sheet-handle")) {
    expect.soft(box.height, `${id} touch height`).toBeGreaterThanOrEqual(44);
    expect.soft(box.width, `${id} touch width`).toBeGreaterThanOrEqual(44);
  }
  const sizes = await page.getByTestId("sheet-scroll").evaluate((element) => ({
    viewport: element.clientWidth, content: element.scrollWidth,
  }));
  expect(sizes.content).toBeLessThanOrEqual(sizes.viewport + 1);
});

test("200 percent text keeps the map actions and the ride pages reachable", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(page.getByTestId("primary-nav")).toBeHidden();
  await doubleTextSize(page);
  const open = page.getByTestId("ride-options-trigger");
  await expect(open).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("loop-near-me")).toBeHidden();
  await open.click();
  await expect(page.getByTestId("loop-near-me")).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("just-ride")).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("record-a-ride")).toBeInViewport({ ratio: 1 });
  for (const id of ["surprise-me", "open-manual-planner"]) {
    const action = page.getByTestId(id);
    await action.evaluate((element) => element.scrollIntoView({ block: "center" }));
    // The scrollport rounds to device pixels; require an effectively whole
    // target and prove its actual hit area without starting a ride.
    await expect(action).toBeInViewport({ ratio: 0.99 });
    await action.click({ trial: true });
  }
  const close = page.getByRole("dialog", { name: "Ride options" }).getByRole("button", { name: "Close", exact: true });
  await expect(close).toBeInViewport({ ratio: 1 });
  await close.click();
  await page.getByTestId("app-menu").click();
  await expect(page.getByRole("link", { name: "Explore rides" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("link", { name: "My rides", exact: true })).toBeInViewport({ ratio: 1 });
  const size = await page.evaluate(() => ({ width: innerWidth, content: document.documentElement.scrollWidth }));
  expect(size.content).toBeLessThanOrEqual(size.width + 1);
});

test("320px library segments remain usable with 200 percent text", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/rides");
  await expect(page.getByRole("heading", { name: "No saved rides yet" })).toBeVisible();
  // An empty library has nothing to segment, so the switch waits for a ride.
  await expect(page.getByRole("button", { name: "Saved" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Ridden" })).toHaveCount(0);
  await page.getByLabel("Import GPX, KML, or KMZ").setInputFiles({ name: "short.gpx", mimeType: "application/gpx+xml", buffer: Buffer.from('<gpx version="1.0"><name>Short ride</name><rte><rtept lon="-75" lat="40"/><rtept lon="-74.9" lat="40.1"/></rte></gpx>') });
  // One line in the file: it is saved and opened on the map in one tap.
  await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
  await page.goto("/rides");
  await expect(page.getByRole("button", { name: "Open Short ride" })).toBeVisible();
  await doubleTextSize(page);
  const planned = page.getByRole("button", { name: "Saved" });
  await planned.scrollIntoViewIfNeeded();
  const width = await page.evaluate(() => ({ viewport: innerWidth, page: document.documentElement.scrollWidth }));
  expect(width.page).toBeLessThanOrEqual(width.viewport + 1);
  await expect(planned).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Ridden" }).click();
  await expect(page.getByRole("button", { name: "Ridden" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("No ridden rides yet.")).toBeVisible();
  await planned.click();
  await expect(page.getByRole("button", { name: "Open Short ride" })).toBeVisible();
});
