import { describe, expect, it } from "vitest";

import { middleOf, createRideRoofs } from "@/infrastructure/map/maplibre/ride-roofs";
import { TREE_ZOOM, clearOfRoad, colourOf, metersPerTile, readTrees, roofOf, tileSpot, tintOf, type Photo } from "@/infrastructure/map/maplibre/ride-trees";
import { BARE_WINTER_INK, crownShape, eyeOf, heightAt, tileMatrix, treeLook } from "@/infrastructure/map/maplibre/ride-trees-layer";
import { groundInOneRun, quietOnRide, standingAnchor } from "@/infrastructure/map/maplibre/ride-scenery";

const tile = { x: 18_511, y: 25_100 };
const scale = 2 ** TREE_ZOOM;
const at = (x: number, y: number) => ({ lon: ((tile.x + x) / scale) * 360 - 180, lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * (tile.y + y)) / scale))) * 180) / Math.PI });
const photo = (colour: readonly [number, number, number]): Photo => ({ size: 4, rgba: Uint8ClampedArray.from({ length: 64 }, (_, nth) => (nth % 4 === 3 ? 255 : colour[nth % 4]!)) });
/** What the server sends: across, down, height and radius. */
function sent(trees: readonly (readonly [number, number, number, number])[]): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(trees.length * 6));
  trees.forEach(([x, y, height, radius], nth) => { view.setUint16(nth * 6, x * 65_536, true); view.setUint16(nth * 6 + 2, y * 65_536, true); view.setUint8(nth * 6 + 4, height * 5); view.setUint8(nth * 6 + 5, radius * 20); });
  return view.buffer;
}

it("finds the eye from the picture's matrix", () => {
  // An eye at (3, -2, 5) looking down the third axis.
  const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, -3, 2, -7, -5];
  expect(eyeOf(matrix).map((part) => Math.round(part * 1e6) / 1e6)).toEqual([3, -2, 5]);
});

describe("trees measured from above", () => {
  it("stand where they were measured, as tall and as wide", () => {
    const [oak, spruce] = readTrees(sent([[0.25, 0.75, 14, 5], [0.5, 0.5, 20, 3]]), null);
    expect([oak!.x.toFixed(3), oak!.y.toFixed(3), oak!.height, oak!.radius, oak!.point]).toEqual(["0.250", "0.750", 14, 5, 0]);
    expect(spruce!.point).toBe(1);
    expect(oak!.tint).toEqual([1, 1, 1]);
  });

  it("leaves the road being ridden clear, whatever the map says", () => {
    const trees = readTrees(sent([[0.5, 0.5, 10, 4], [0.5, 0.505, 10, 4], [0.5, 0.6, 10, 4]]), null);
    expect(clearOfRoad(tile, trees, [[at(-0.2, 0.5), at(1.2, 0.5)]]).map(({ y }) => y.toFixed(1))).toEqual(["0.6"]);
    expect(clearOfRoad(tile, trees, [])).toHaveLength(3);
    const back = tileSpot(at(0.25, 0.75));
    expect([back.x - tile.x, back.y - tile.y].map((value) => value.toFixed(3))).toEqual(["0.250", "0.750"]);
    expect(metersPerTile(tile)).toBeGreaterThan(400);
  });

  it("keeps a purple maple purple and a shaded oak green", () => {
    const [maple, oak] = [tintOf([95, 60, 62]), tintOf([45, 47, 44])];
    expect(maple[0]).toBeGreaterThan(maple[1] * 1.3);
    expect(Math.abs(oak[0] - oak[1])).toBeLessThan(0.15);
    // Brown winter ground is red over green as well, and is no maple.
    const brown = tintOf([120, 100, 82]);
    expect(brown[0]).toBeLessThanOrEqual(1.15 * 1.12);
    expect(brown[0] / brown[1]).toBeLessThan(1.2);
  });
});

describe("roofs in their own colour", () => {
  const house = { id: 7, geometry: { type: "Polygon", coordinates: [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]] } };
  it("tells a building its colour once, and leaves one without a photo plain", () => {
    const told: unknown[] = [];
    const map = { getCenter: () => ({ lng: 1, lat: 1 }), querySourceFeatures: () => [house, { ...house, id: 8, geometry: { type: "Point" } }], setFeatureState: (...state: unknown[]) => { told.push(state); } };
    let photos = 0;
    const colours = { colourAt: () => (photos === 0 ? null : colourOf(photo([150, 80, 70]), 0.5, 0.5, 1)), photos: () => photos };
    const roofs = createRideRoofs();
    roofs.paint(map, "composite", colours, 0);
    expect(told).toHaveLength(0);
    photos = 1;
    roofs.paint(map, "composite", colours, 100);
    expect(told).toHaveLength(0);
    roofs.paint(map, "composite", colours, 5_000);
    photos = 2;
    roofs.paint(map, "composite", colours, 10_000);
    expect(told).toHaveLength(1);
    expect(middleOf(house.geometry)).toEqual({ lon: 1, lat: 1 });
  });

  it("never makes a roof green because a tree hangs over it", () => {
    const [red, green, blue] = roofOf([70, 110, 60]);
    expect(green).toBeLessThanOrEqual(Math.max(red, blue) + 0.02);
    expect(roofOf([240, 240, 240])[0]).toBeGreaterThan(roofOf([60, 60, 60])[0]);
  });
});

describe("how the trees are drawn", () => {
  it("closes every crown with corners that exist", () => {
    const { spots, corners } = crownShape(5, [[1, 0.2], [0.8, 0.7]]);
    expect(corners.length / 3).toBe(15);
    expect(Math.max(...corners)).toBe(spots.length / 3 - 1);
  });

  it("stands a tree on the ground between the heights that were read", () => {
    const slope = Float32Array.from({ length: 625 }, (_, at) => at % 25);
    expect(heightAt(slope, 0, 0)).toBe(0);
    expect(heightAt(slope, 0.5, 0.3)).toBeCloseTo(12, 3);
    expect(heightAt(slope, 1, 1)).toBeCloseTo(24, 2);
  });

  it("puts a tile's corner where the map puts it", () => {
    const main = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const matrix = tileMatrix(main, tile);
    expect(matrix[12]).toBeCloseTo(tile.x / 2 ** TREE_ZOOM, 6);
    expect(matrix[13]).toBeCloseTo(tile.y / 2 ** TREE_ZOOM, 6);
  });

  it("never turns a bare winter wood purple, at any hour of daylight", () => {
    for (const tone of ["day", "golden", "dusk", "unknown"] as const) {
      for (const wet of [false, true]) {
        const look = treeLook("map", tone, wet, 180, 1, 1);
        for (const ink of [look.lit, look.shade]) {
          const [red, green, blue] = ink.map((part, at) => part * BARE_WINTER_INK[at]!);
          // Purple is red and blue both standing over green.
          expect(red! > green! * 1.05 && blue! > green! * 1.05, `${tone} ${wet ? "wet" : "dry"}`).toBe(false);
        }
      }
    }
  });

  it("is duller in the rain by day, and at night the same either way", () => {
    expect(treeLook("map", "day", true, 180).lit).not.toEqual(treeLook("map", "day", false, 180).lit);
    expect(treeLook("night", "night", true, null)).toEqual(treeLook("night", "night", false, null));
  });
});

describe("the ground kept in one piece", () => {
  const layers = [
    { id: "road-primary", type: "line" }, { id: "road-oneway-arrow-blue", type: "symbol" }, { id: "turning-feature", type: "circle" },
    { id: "bridge-primary", type: "line" }, { id: "admin", type: "line" }, { id: "road-label", type: "symbol" }, { id: "ogv-route", type: "line" },
  ];
  it("puts the small marks away only where hills stand up, and never a road's name", () => {
    expect(quietOnRide(layers, true)).toEqual(["contour-label", "road-oneway-arrow-blue", "turning-feature"]);
    expect(quietOnRide(layers, false)).toEqual(["contour-label"]);
  });
  it("lays every flat layer over the hills in one run under the names, and knows the way back", () => {
    const of = (list: readonly string[]) => list.map((id) => ({ id, type: id.startsWith("name") ? "symbol" : id === "trees" ? "custom" : "line" }));
    const before = ["land", "trees", "name-shield", "route", "name-road", "slope", "name-pin", "turn"];
    const run = groundInOneRun(of(before), "trees")!;
    const order = [...before];
    const move = (id: string, under: string | undefined) => { order.splice(order.indexOf(id), 1); order.splice(under === undefined ? order.length : order.indexOf(under), 0, id); };
    for (const { id } of run.moves) move(id, run.under);
    expect(order).toEqual(["land", "trees", "name-shield", "route", "slope", "turn", "name-road", "name-pin"]);
    expect(groundInOneRun(of(order), "trees")).toBeNull();
    for (const { id, before: back } of [...run.moves].reverse()) move(id, back);
    expect(order).toEqual(before);
    expect(groundInOneRun(of(before), "none")).toBeNull();
  });

  it("stands buildings and trees over every road and under the first name", () => {
    expect(standingAnchor(layers)).toBe("road-label");
    expect(standingAnchor([])).toBeUndefined();
  });
});
