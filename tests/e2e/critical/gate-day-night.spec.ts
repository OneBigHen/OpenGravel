import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import { asPlaceId, type NearbyPlace, type PlacesResult } from "@/application/places/types";

import { fractionOf, placeEndpoint, plannerMap, settledExtent, type Coordinate } from "./map-helpers";
import { contrast, faintText, pinAppearance, sharedLinePoint } from "./rider-gate-helpers";

/**
 * GATE-DAY-NIGHT (#325; behind QA-05).
 *
 * Day and Night are both readable. For each look, on a planned ride with the Layers panel open:
 *  - every piece of chrome text that sits on a solid background clears 4.5:1;
 *  - the route line, sampled from the pixels the rider actually sees, clears 3:1 against the map around it.
 *
 *  - nearby event labels and the location dot remain readable when events are on.
 */
test.describe.configure({ timeout: 120_000 });

const START: Coordinate = { lon: -75.44, lat: 40.14 };
const FINISH: Coordinate = { lon: -75.4328, lat: 40.131 };

/** The pixel colours of the map element, as seen by the rider. */
async function lineVersusMap(page: Page, point: Coordinate): Promise<{ line: number[]; ground: number[]; ratio: number }> {
  const map = plannerMap(page);
  const box = await map.boundingBox();
  if (box === null) throw new Error("no map box");
  const at = fractionOf(await settledExtent(page), point);
  const png = (await map.screenshot()).toString("base64");
  return map.evaluate(
    async (_el, input) => {
      const image = new Image();
      image.src = `data:image/png;base64,${input.png}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const scale = image.width / input.width;
      const pixel = (x: number, y: number): number[] => [...context.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data.slice(0, 3)];
      // Ground: the most common colour on a sparse grid of the whole map.
      const counts = new Map<string, number>();
      for (let y = 4; y < input.height; y += 14) for (let x = 4; x < input.width; x += 14) {
        const key = pixel(x, y).join(",");
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const ground = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0].split(",").map(Number);
      const lum = (c: number[]): number => {
        const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const ratio = (a: number[], b: number[]): number => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
      // Line: the pixel within a few px of the route point that differs most from the ground.
      let line = ground;
      let best = 0;
      const cx = input.x;
      const cy = input.y;
      for (let dy = -7; dy <= 7; dy += 1) for (let dx = -7; dx <= 7; dx += 1) {
        const c = pixel(cx + dx, cy + dy);
        const r = ratio(c, ground);
        if (r > best) { best = r; line = c; }
      }
      return { line, ground, ratio: best };
    },
    { png, width: box.width, height: box.height, x: at.x * box.width, y: at.y * box.height },
  );
}

test("the readability probe itself: it flags faint text and passes clear text", async ({ page }) => {
  await page.goto("/settings");
  await page.evaluate(() => {
    const box = document.createElement("div");
    box.id = "probe";
    box.style.cssText = "position:fixed;left:8px;top:120px;background:#ffffff;z-index:99999";
    box.innerHTML = '<p style="color:#b9b9b9;margin:0">faint words on white</p><p style="color:#111111;margin:0">clear words on white</p>';
    document.body.append(box);
  });
  const flagged = await faintText(page, 4.5, "#probe");
  expect(flagged).toHaveLength(1);
  expect(flagged[0]).toContain("faint words");
});

for (const look of ["day", "night"] as const) {
  test(`${look}: chrome text is readable and the route line stands out from the map`, async ({ page }) => {
    await pinAppearance(page, look);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?edit");
    await expect(page.locator("html")).toHaveAttribute("data-theme", look);
    await expect(plannerMap(page)).toBeVisible();
    await settledExtent(page);
    await placeEndpoint(page, "start", START);
    await placeEndpoint(page, "finish", FINISH);
    await expect(page.getByTestId("status-line")).toHaveText("Ride ready.", { timeout: 60_000 });
    await page.waitForTimeout(1_500);

    // The route line against the map, as pixels.
    const shot = await lineVersusMap(page, sharedLinePoint());
    expect(shot.ratio, `${look}: route line ${shot.line} on ground ${shot.ground}`).toBeGreaterThanOrEqual(3);
    expect(contrast(shot.line, shot.ground)).toBeGreaterThanOrEqual(3);

    // Text on the planner chrome.
    expect(await faintText(page), `${look}: faint text on the plan`).toEqual([]);

    // And with the Layers panel open.
    await page.getByTestId("map-layers-toggle").click();
    await expect(page.getByRole("region", { name: "Map layers" })).toBeVisible();
    await page.waitForTimeout(500);
    expect(await faintText(page), `${look}: faint text in Layers`).toEqual([]);
  });

  test(`${look}: Explore text is readable`, async ({ page }) => {
    await pinAppearance(page, look);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/explore");
    await expect(page.locator("html")).toHaveAttribute("data-theme", look);
    await expect(page.getByRole("list", { name: "Explore routes" })).toBeVisible();
    await page.waitForTimeout(800);
    expect(await faintText(page), `${look}: faint text in Explore`).toEqual([]);
  });
}

const RIDER = { lon: -75.44, lat: 40.14 };
const NEARBY_EVENT = { lon: -75.43, lat: 40.133 };

function eventPlace(id: string, name: string, coordinate: Coordinate): NearbyPlace {
  return {
    id: asPlaceId(id), name, coordinate, kind: "event", status: "later",
    category: "Event", label: "7 PM", city: "", address: "", specials: [], schedule: null,
    rating: null, popular: false, dogFriendly: null, patio: null,
    url: "https://example.test/event", mapsUrl: null, offRouteMiles: null, routeMile: null,
  };
}

async function decodeMap(png: Buffer) {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return {
    pixel: (at: { x: number; y: number }, dx: number, dy: number) => {
      const index = ((Math.round(at.y * info.height) + dy) * info.width + Math.round(at.x * info.width) + dx) * 3;
      return Array.from(data.subarray(index, index + 3));
    },
  };
}

/** The interior excludes the pill outline, which can have high contrast even with missing text. */
function pillPixels(
  before: Awaited<ReturnType<typeof decodeMap>>,
  after: Awaited<ReturnType<typeof decodeMap>>,
  at: { x: number; y: number },
  offsetY = 0,
  halfWidth = 35,
): number {
  const colors = new Map<string, { color: number[]; count: number }>();
  for (let y = -5; y <= 5; y++) {
    for (let x = -halfWidth; x <= halfWidth; x++) {
      const color = after.pixel(at, x, y + offsetY);
      if (color.join() === before.pixel(at, x, y + offsetY).join()) continue;
      const sample = colors.get(color.join()) ?? { color, count: 0 };
      sample.count++;
      colors.set(color.join(), sample);
    }
  }
  const fill = [...colors.values()].sort((a, b) => b.count - a.count)[0];
  return fill === undefined ? 0 : [...colors.values()]
    .filter(({ color }) => contrast(color, fill.color) > 3)
    .reduce((sum, sample) => sum + sample.count, 0);
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  for (const look of ["day", "night"] as const) {
    test(`${look} ${viewport.width}: event text stands out and no event pin covers the rider dot`, async ({ page }, testInfo) => {
      await pinAppearance(page, look);
      await page.setViewportSize(viewport);
      await page.context().grantPermissions(["geolocation"]);
      await page.context().setGeolocation({ latitude: RIDER.lat, longitude: RIDER.lon, accuracy: 5 });
      const placesResult: PlacesResult = {
        availability: "available",
        fetchedAt: "2026-06-15T18:00:00.000Z",
        attribution: "Event-label fixture",
        places: [
          eventPlace("ev:nearby", "Ridge Festival", NEARBY_EVENT),
          eventPlace("ev:rider", "Meetup", RIDER),
        ],
      };
      await page.route("**/api/places?*", (route) => route.fulfill({ json: placesResult }));
      await page.goto("/?edit");
      await expect(page.locator("html")).toHaveAttribute("data-theme", look);
      const map = plannerMap(page);
      await expect(map).toHaveAttribute("data-map-load", "ready");
      await page.getByTestId("map-locate-me").click();
      await expect(map).toHaveAttribute("data-map-scene", /position:good/);
      await expect(map).toHaveAttribute("data-map-painted", "true");
      let extent = await settledExtent(page, 6);
      let before = await decodeMap(await map.screenshot({ scale: "css" }));
      await expect.poll(async () => {
        extent = await settledExtent(page);
        before = await decodeMap(await map.screenshot({ scale: "css" }));
        const [red = 0, , blue = 0] = before.pixel(fractionOf(extent, RIDER), 0, 0);
        return blue - red;
      }, { message: "the baseline must show the rider dot at the settled location" }).toBeGreaterThan(35);
      const rider = fractionOf(extent, RIDER);
      const event = fractionOf(extent, NEARBY_EVENT);
      expect(event.x).toBeGreaterThan(0.15);
      expect(event.x).toBeLessThan(0.85);
      await page.screenshot({ path: testInfo.outputPath(`places-off-${look}-${viewport.width}.png`) });

      await page.getByTestId("map-layers-toggle").click();
      const places = page.getByTestId("places-sheet-toggle");
      // Off until the rider asks: the map opens on roads, not on events.
      await expect(places).toHaveAttribute("aria-checked", "false");
      const glyphResponses: number[] = [];
      page.on("response", (response) => {
        if (response.url().includes("/basemap-assets/fonts/") && response.url().endsWith("/0-255.pbf")) {
          glyphResponses.push(response.status());
        }
      });
      await places.click();
      await expect(places).toContainText("2 in view");
      await page.getByRole("button", { name: "Close map layers" }).click();
      await expect.poll(async () => pillPixels(before, await decodeMap(await map.screenshot({ scale: "css" })), event),
        { message: "the nearby event must contain multiple rendered glyph pixels over 3:1" }).toBeGreaterThan(12);
      expect(glyphResponses).toContain(200);

      const after = await decodeMap(await map.screenshot({ scale: "css" }));
      // The Layers sheet moves the map aside and back, to within a fraction of a
      // pixel: blended rims come back a few shades off. A pin or a letter over
      // the dot is another colour altogether (65 shades and more).
      const shadesOff = (a: readonly number[], b: readonly number[]): number => Math.max(...a.map((value, i) => Math.abs(value - b[i]!)));
      for (let y = -4; y <= 4; y++) {
        for (let x = -4; x <= 4; x++) {
          if (x * x + y * y <= 16) {
            expect(shadesOff(after.pixel(rider, x, y), before.pixel(rider, x, y)), "the blue location dot stays above the overlapping event").toBeLessThan(16);
          }
        }
      }
      for (const x of [-17, 17]) {
        expect(shadesOff(after.pixel(rider, x, 0), before.pixel(rider, x, 0)), "an event label must stay clear of the location halo").toBeLessThan(16);
      }
      const offsetInk = Math.max(...[-55, -50, -45, -40, 40, 45, 50, 55].map((offset) => pillPixels(before, after, rider, offset, 22)));
      expect(offsetInk, "the event at the rider's location must still have readable text beside the dot").toBeGreaterThan(12);
      const path = testInfo.outputPath(`event-labels-${look}-${viewport.width}.png`);
      await page.screenshot({ path });
      await testInfo.attach("Rendered event labels", { path, contentType: "image/png" });
    });
  }
}
