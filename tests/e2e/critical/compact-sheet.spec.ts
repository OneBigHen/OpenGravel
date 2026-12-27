import { openMapSearch } from "./search-helpers";
import { expect, test } from "@playwright/test";

import {
  clickMapAtCoordinate,
  placeEndpoint,
  expectDrawnScene,
  expectHealthyMap,
  plannerMap,
  settledExtent,
  pressPlan,
} from "./map-helpers";

/**
 * The compact composition (04-PLANNER-AND-WORKSPACE-UX §2, 12 §4/§10/§13;
 * owner review 2026-09-17).
 *
 * The first preview was reviewed on a phone, so the compact tier needs evidence
 * that is not a screenshot somebody has to squint at: the map covers the viewport,
 * the composer is a real bottom sheet with **two visible heights** (peek, and
 * expanded with the ride choices scrolling inside it), the status line lives
 * *inside* that sheet rather than floating over the map, every control keeps a
 * 44px hit area, and the two typefaces actually arrive in the browser rather than
 * being requested in a stylesheet nobody loads.
 *
 * It runs in the same fixture mode and against the same production build as
 * `first-route.spec.ts` (see `playwright.config.ts`) and in the deterministic
 * empty basemap, so it never depends on a tile server.
 */

/** 12 §12's phone tier: 390×844 (the target the owner reviewed on). */
const PHONE = { width: 390, height: 844 };

/**
 * The fixture's own area (see `first-route.spec.ts`), which is where this spec
 * places its ride: a fixture answer does not follow the rider's points, so taps
 * inside the canned geometry are what make the committed route the thing the
 * camera frames — and the route list the thing the sheet reveals.
 */
const START_COORDINATE = { lon: -75.4385, lat: 40.1385 };
const DESTINATION_COORDINATE = { lon: -75.4335, lat: 40.1325 };

test.use({ viewport: PHONE });

test.beforeEach(async ({ page }) => {
  await page.goto("/?edit");
  await expect(plannerMap(page)).toBeVisible();
  await settledExtent(page);
});

test("the map fills the viewport and the composer is a bottom sheet", async ({
  page,
}) => {
  const mapBox = await page.getByTestId("map-host").boundingBox();
  expect(mapBox).not.toBeNull();
  if (mapBox === null) throw new Error("the map host has no measured box");
  expect(mapBox.width).toBeGreaterThanOrEqual(PHONE.width - 1);
  expect(mapBox.height).toBeGreaterThanOrEqual(PHONE.height - 1);

  const dock = page.getByTestId("planner-dock");
  const sheet = page.getByTestId("planner-sheet");
  expect(await dock.evaluate((element) => getComputedStyle(element).position)).toBe(
    "fixed",
  );

  await expect(sheet).toBeHidden();
  await expect(page.getByTestId("primary-nav")).toBeHidden();
  await expect(page.getByTestId("top-place-search")).toBeInViewport();
  // The determinism claim of the compact gate: no tiles are requested.
  await expect(plannerMap(page)).toHaveAttribute("data-basemap", "empty");
});

test("the shared sheet has peek, half and full detents", async ({ page }) => {
  const sheet = page.getByTestId("planner-sheet"), handle = page.getByTestId("sheet-handle");
  await expect(sheet).toHaveAttribute("data-detent", "peek");
  await expect(page.getByTestId("loop-near-me")).toBeHidden();
  await expect(handle).toBeHidden();
  await placeEndpoint(page, "start", START_COORDINATE);
  await placeEndpoint(page, "finish", DESTINATION_COORDINATE);
  await pressPlan(page);
  await expectDrawnScene(page, { routes: "2" });
  await expect(page.getByTestId("start-ride")).toBeVisible();
  await expect(sheet).toHaveAttribute("data-detent", "half");
  expect((await sheet.boundingBox())!.y).toBeGreaterThanOrEqual(PHONE.height * .5);
  await handle.press("ArrowUp");
  await expect(sheet).toHaveAttribute("data-detent", "full");
  await expect(page.getByTestId("top-search")).toBeHidden();
  const full = await sheet.boundingBox();
  expect(full!.height).toBeGreaterThan(PHONE.height * .5);
  await handle.press("ArrowDown");
  await expect(sheet).toHaveAttribute("data-detent", "half");
  // With a ride open the top is the From / To card, not the search (Google's directions view).
  await expect(page.getByTestId("trip-card")).toBeVisible();
  await handle.press("ArrowDown");
  await expect(sheet).toHaveAttribute("data-detent", "peek");
  await expect(handle).toHaveAttribute("aria-expanded", "false");
  await expectDrawnScene(page, { routes: "2" });
  await expectHealthyMap(page);
});

for (const size of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 440, height: 956 }]) {
  test(`PF-2: peek is a real peek and half never slices a row at ${size.width}x${size.height}`, async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "touches are injected over CDP");
    await page.setViewportSize(size);
    const sheet = page.getByTestId("planner-sheet"), handle = page.getByTestId("sheet-handle");
    await placeEndpoint(page, "start", START_COORDINATE);
    await placeEndpoint(page, "finish", DESTINATION_COORDINATE);
    await pressPlan(page);
    await expectDrawnScene(page, { routes: "2" });
    await expect(page.getByTestId("start-ride")).toBeVisible();
    await expect(sheet).toHaveAttribute("data-detent", "half");
    const half = (await sheet.boundingBox())!;
    if (size.width >= 390) expect(half.y).toBeGreaterThanOrEqual(size.height * 0.58);
    const startHalf = (await page.getByTestId("start-ride").boundingBox())!;
    expect(startHalf.y + startHalf.height).toBeLessThanOrEqual(half.y + half.height + 1);
    // No visible leaf in the body is cut by the sheet's bottom edge.
    const sliced = await sheet.evaluate((root) => {
      const edge = root.getBoundingClientRect().bottom;
      return [...root.querySelectorAll(".og-sheet__body *")].filter((e) => {
        const b = e.getBoundingClientRect();
        return e.children.length === 0 && (e.textContent ?? "").trim() !== "" && b.height > 0 && b.top < edge - 1 && b.bottom > edge + 1;
      }).map((e) => (e.textContent ?? "").trim().slice(0, 30));
    });
    expect(sliced).toEqual([]);

    await handle.press("ArrowDown");
    await expect(sheet).toHaveAttribute("data-detent", "peek");
    await page.waitForTimeout(400);
    const peek = (await sheet.boundingBox())!;
    expect(peek.height).toBeLessThanOrEqual(96 + 8 + 34);
    expect(peek.height).toBeLessThan(half.height);
    const start = (await page.getByTestId("start-ride").boundingBox())!;
    expect(start.height).toBeGreaterThanOrEqual(48);
    expect(start.y).toBeGreaterThanOrEqual(peek.y);
    expect(start.y + start.height).toBeLessThanOrEqual(peek.y + peek.height + 1);
    // An iPhone's home bar takes 34px of the sheet: Start stays whole above it.
    await page.evaluate(() => document.documentElement.style.setProperty("--og-safe-bottom", "34px"));
    await page.waitForTimeout(400);
    const lifted = (await page.getByTestId("start-ride").boundingBox())!, room = (await page.getByTestId("sheet-scroll").boundingBox())!;
    expect(lifted.y + lifted.height).toBeLessThanOrEqual(room.y + room.height + 1);
    expect(lifted.y + lifted.height).toBeLessThanOrEqual(size.height - 34);
    await page.evaluate(() => document.documentElement.style.removeProperty("--og-safe-bottom"));

    await handle.press("ArrowUp");
    await expect(sheet).toHaveAttribute("data-detent", "half");
    await page.waitForTimeout(400);
    // PF-2: dragging the map at half hands it back (the sheet drops to peek).
    const map = (await plannerMap(page).boundingBox())!;
    const x = map.x + map.width / 2, y = map.y + map.height * 0.3;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 80, y, { steps: 8 });
    await page.mouse.up();
    await expect(sheet).toHaveAttribute("data-detent", "peek", { timeout: 2000 });

    // A swipe up works wherever it starts, on the Start row too; a pull from the top brings the sheet back down.
    const cdp = await page.context().newCDPSession(page);
    const swipe = async (fx: number, from: number, to: number): Promise<void> => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: fx, y: from }] });
      for (let i = 1; i <= 10; i += 1) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: fx, y: from + ((to - from) * i) / 10 }] });
        await page.waitForTimeout(16);
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForTimeout(400);
    };
    await handle.press("ArrowUp");
    await page.waitForTimeout(400);
    const go = (await page.getByTestId("start-ride").boundingBox())!;
    await swipe(go.x + go.width / 2, go.y + go.height / 2, go.y - 130);
    await expect(sheet).toHaveAttribute("data-detent", "full");
    const body = (await page.getByTestId("sheet-scroll").boundingBox())!;
    await swipe(body.x + 40, body.y + 30, body.y + 150);
    await expect(sheet).toHaveAttribute("data-detent", "half");
  });
}

test("safe-area, control sizes and typefaces are the intended ones", async ({
  page,
}) => {
  // The sheet pads itself with the device's safe-area inset, and `viewportFit:
  // cover` is what makes that inset non-zero on a notched phone (12 §12). The
  // declaration is asserted in the served stylesheet because the inset itself is
  // 0 in a headless browser.
  // Every served stylesheet, not the first: the font faces ship as their own
  // sheet and the build decides the order.
  const stylesheetHrefs = await page.evaluate(() =>
    Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map(
      (link) => (link as HTMLLinkElement).href,
    ),
  );
  expect(stylesheetHrefs.length).toBeGreaterThan(0);
  for (const href of stylesheetHrefs) expect(href).toContain("/_next/");
  const css = (
    await Promise.all(stylesheetHrefs.map(async (href) => (await page.request.get(href)).text()))
  ).join("\n");
  // Minified by the production build, so the rule is asserted without the space
  // the stylesheet source has.
  // tokens.css derives the safe-area token from `env(safe-area-inset-bottom)`;
  // the docked tab bar pads itself by it (Google Maps layout, 2026-10-27).
  expect(css).toContain("--og-safe-bottom:env(safe-area-inset-bottom,0px)");
  // Less the 14px its own labels already clear above the home indicator (QA 2026-12-16).
  expect(css).toMatch(/max\(6px, ?calc\(var\(--og-safe-bottom\) - 14px\)\)/);

  await expect(page.getByTestId("sheet-handle")).toBeHidden();
  await openMapSearch(page);
  for (const testId of ["nearby-places-toggle", "loop-near-me", "just-ride"]) {
    const box = await page.getByTestId(testId).boundingBox();
    expect(box?.height, `${testId} height`).toBeGreaterThanOrEqual(44);
  }

  // 12 §4 (revised in VISUAL-OVERHAUL.md): Outfit for headings, Plus Jakarta Sans for body — and both are self-hosted by
  // `next/font`, so the family names resolve to real faces.
  const headingFamily = await page
    .getByRole("heading", { name: "OpenGravel", includeHidden: true })
    .evaluate((element) => getComputedStyle(element).fontFamily);
  expect(headingFamily).toMatch(/Outfit/i);
  const bodyFamily = await page.evaluate(
    () => getComputedStyle(document.body).fontFamily,
  );
  expect(bodyFamily).toMatch(/Plus Jakarta Sans/i);
});

test("a dropped pin is named, and its coordinate is rendered in full", async ({ page }) => {
  // Owner review 2026-09-17: the destination cell read `40.0717, -…`. Owner
  // review 2026-09-21: it read the raw coordinate as the place value. So the cell
  // now shows the name ("Dropped pin") over the coordinate, the coordinate is
  // never clipped, and nothing invents a place name for a pin the rider dropped.
  await placeEndpoint(page, "start", START_COORDINATE);
  await expect(page.getByTestId("start-value")).not.toHaveText("No start yet");
  await placeEndpoint(page, "finish", DESTINATION_COORDINATE);
  await expect(page.getByTestId("finish-value")).not.toHaveText("No destination yet");

  for (const testId of ["start-value", "finish-value"]) {
    await expect(page.getByTestId(testId)).toContainText("Dropped pin");
  }

  for (const testId of ["start-coordinate", "finish-coordinate"]) {
    const value = page.getByTestId(testId);
    const measured = await value.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        text: element.textContent ?? "",
        overflow: style.overflow,
        ellipsis: style.textOverflow,
        nowrap: style.whiteSpace,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
      };
    });

    // The whole coordinate is in the DOM and on screen: `lat, lon` at four
    // decimals, with the space the wrap can break at.
    expect(measured.text).toMatch(/^-?\d+\.\d{4}, -?\d+\.\d{4}$/);
    expect(measured.text).toContain(", ");
    expect(measured.ellipsis).not.toBe("ellipsis");
    expect(measured.nowrap).not.toBe("nowrap");
    // Nothing is hidden horizontally: the cell can wrap, so it never overflows.
    expect(measured.scrollWidth).toBeLessThanOrEqual(measured.clientWidth + 1);
  }
});

test("the armed-placement instruction is a note, never a control", async ({
  page,
}) => {
  // One instruction at a time (OGV-D-214): the blocked state shows the composer
  // reason only.
  await expect(page.getByTestId("plan-disabled-reason")).toHaveText(
    "Search for a start, or press and hold the map.",
  );
  await expect(page.getByTestId("map-hint")).toHaveCount(0);

  // A plain tap on the empty map authors nothing (maps-for-riders §1): riders
  // pan and pinch with gloves on, and a stray touch used to route them.
  await clickMapAtCoordinate(page, START_COORDINATE);
  await clickMapAtCoordinate(page, DESTINATION_COORDINATE);
  await expect(page.getByTestId("start-value")).toHaveText("No start yet");
  await expect(page.getByTestId("map-point-menu")).toHaveCount(0);

  // Press and hold is the map's way in: the point menu sets each endpoint.
  await placeEndpoint(page, "start", START_COORDINATE);
  await expect(page.getByTestId("start-value")).not.toHaveText("No start yet");
  await expect(page.getByTestId("plan-disabled-reason")).toHaveText(
    "Search for a destination, or press and hold the map.",
  );
  await expect(page.getByTestId("map-hint")).toHaveCount(0);
  await placeEndpoint(page, "finish", DESTINATION_COORDINATE);
  await expect(page.getByTestId("finish-value")).not.toHaveText("No destination yet");
  await expect(page.getByTestId("plan-disabled-reason")).toHaveCount(0);

  // Nothing blocks planning now, so the armed tool is what the map states.
  // The ride is on its way, so its form is behind the From / To card.
  await page.getByTestId("trip-edit").click();
  await page.getByTestId("start-chip").click();
  const hint = page.getByTestId("map-hint");
  await expect(hint).toHaveText("Tap the map to move your start.");
  await expect(hint).toHaveAttribute("role", "note");
  expect(await hint.evaluate((element) => element.tagName)).not.toBe("BUTTON");
  // An instruction takes no pointer events, so a tap that lands on it still
  // places the point the rider aimed at.
  expect(
    await hint.evaluate((element) => getComputedStyle(element).pointerEvents),
  ).toBe("none");
});

/** A one-finger vertical drag on an element, as the browser reports a touch. */
async function touchDrag(page: import("@playwright/test").Page, testId: string, dy: number): Promise<void> {
  await page.getByTestId(testId).evaluate((el, delta) => {
    const box = el.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + Math.min(box.height / 2, 12);
    const fire = (type: string, clientY: number): void => {
      el.dispatchEvent(
        new PointerEvent(type, { bubbles: true, pointerType: "touch", pointerId: 7, clientX: x, clientY }),
      );
    };
    fire("pointerdown", y);
    fire("pointerup", y + delta);
  }, dy);
}

test("swiping the shared handle visits all three detents", async ({ page }) => {
  const sheet = page.getByTestId("planner-sheet");
  await placeEndpoint(page, "start", START_COORDINATE);
  await placeEndpoint(page, "finish", DESTINATION_COORDINATE);
  await expect(sheet).toBeVisible();
  await page.getByTestId("sheet-handle").press("ArrowDown");
  await expect(sheet).toHaveAttribute("data-detent", "peek");
  await touchDrag(page, "sheet-handle", -80);
  await expect(sheet).toHaveAttribute("data-detent", "half");
  await touchDrag(page, "sheet-handle", -80);
  await expect(sheet).toHaveAttribute("data-detent", "full");
  await touchDrag(page, "sheet-handle", 80);
  await expect(sheet).toHaveAttribute("data-detent", "half");
  await touchDrag(page, "sheet-handle", 80);
  await expect(sheet).toHaveAttribute("data-detent", "peek");
  await touchDrag(page, "sheet-handle", 80);
  await expect(sheet).toHaveAttribute("data-detent", "peek");
});

/** Alpha of a computed colour: `rgb(…)` is opaque, `rgba(…)`/`color(… / a)` carry it last. */
