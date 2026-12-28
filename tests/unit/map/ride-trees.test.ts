import { describe, expect, it } from "vitest";

import { TREE_ZOOM, canopyOf, metersPerTile, plantTile, tileSpot, type Canopy } from "@/infrastructure/map/maplibre/ride-trees";
import { crownShape, heightAt, tileMatrix, treeLook } from "@/infrastructure/map/maplibre/ride-trees-layer";
import { quietOnRide, standingAnchor } from "@/infrastructure/map/maplibre/ride-scenery";

const SIZE = 256;
/** A photo painted one colour, with a dot-by-dot roughness. */
function photo(colour: (x: number, y: number) => readonly [number, number, number], rough: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y += 1) for (let x = 0; x < SIZE; x += 1) {
    const [r, g, b] = colour(x, y);
    const off = (x + y) % 2 === 0 ? rough : -rough;
    rgba.set([r + off, g + off, b + off, 255], (y * SIZE + x) * 4);
  }
  return rgba;
}
const share = ({ tree }: Canopy): number => tree.reduce((sum, cell) => sum + cell, 0) / tree.length;
const WOOD: readonly [number, number, number] = [55, 78, 45];
const tile = { x: 18_511, y: 25_100 };

describe("trees read from the aerial photo", () => {
  it("finds a wood, and none on grass, asphalt or water", () => {
    expect(share(canopyOf(photo(() => WOOD, 12), SIZE))).toBe(1);
    expect(share(canopyOf(photo(() => [110, 150, 80], 2), SIZE))).toBe(0);
    expect(share(canopyOf(photo(() => [90, 90, 92], 12), SIZE))).toBe(0);
    expect(share(canopyOf(photo(() => [40, 50, 66], 12), SIZE))).toBe(0);
  });

  it("stops at the edge of the wood", () => {
    const half = canopyOf(photo((x) => (x < SIZE / 2 ? WOOD : [110, 150, 80]), 12), SIZE);
    const trees = plantTile(tile, half, []);
    expect(trees.length).toBeGreaterThan(1000);
    expect(Math.max(...trees.map(({ x }) => x))).toBeLessThan(0.52);
  });

  it("leaves the road being ridden clear, and plants the same trees every time", () => {
    const wood = canopyOf(photo(() => WOOD, 12), SIZE);
    const scale = 2 ** TREE_ZOOM;
    const at = (x: number, y: number) => ({ lon: ((tile.x + x) / scale) * 360 - 180, lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * (tile.y + y)) / scale))) * 180) / Math.PI });
    const trees = plantTile(tile, wood, [[at(-0.2, 0.5), at(1.2, 0.5)]]);
    const nearest = Math.min(...trees.map(({ y, radius }) => Math.abs(y - 0.5) * metersPerTile(tile) - radius));
    expect(nearest).toBeGreaterThanOrEqual(8.9);
    expect(plantTile(tile, wood, [[at(-0.2, 0.5), at(1.2, 0.5)]])).toEqual(trees);
    expect(plantTile(tile, wood, []).length).toBeGreaterThan(trees.length);
    const back = tileSpot(at(0.25, 0.75));
    expect([back.x - tile.x, back.y - tile.y].map((value) => value.toFixed(3))).toEqual(["0.250", "0.750"]);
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
  it("stands buildings and trees over every road and under the first name", () => {
    expect(standingAnchor(layers)).toBe("road-label");
    expect(standingAnchor([])).toBeUndefined();
  });
});
