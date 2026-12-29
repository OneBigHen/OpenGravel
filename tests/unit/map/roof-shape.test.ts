import { describe, expect, it } from "vitest";

import { writeRoof, type House } from "@/infrastructure/map/maplibre/ride-roofs-layer";
import { createRideRoofs, houseOf, standsUp, type RoofMap } from "@/infrastructure/map/maplibre/ride-roofs";
import { writeShadows } from "@/infrastructure/map/maplibre/ride-shadows-layer";
import { groundAt } from "@/infrastructure/map/maplibre/ride-ground";
import { planOf, roofCorners, roofsOf, type Spot } from "@/infrastructure/map/maplibre/roof-shape";
import { tileSpot } from "@/infrastructure/map/maplibre/ride-trees";

const turned = (ring: readonly Spot[], angle: number): readonly Spot[] => ring.map(([x, y]) => [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)]);
const box = (wide: number, deep: number): readonly Spot[] => [[-wide / 2, -deep / 2], [wide / 2, -deep / 2], [wide / 2, deep / 2], [-wide / 2, deep / 2]];

const roofs = (ring: readonly Spot[]) => roofsOf(planOf(ring)!);
const roofShape = (ring: readonly Spot[]) => roofs(ring)[0] ?? null;

describe("a pitched roof", () => {
  it("runs its ridge along the long way, however the house is turned", () => {
    for (const angle of [0, 0.4, 1.2, 2.5]) {
      const { ridge: [a, b], rise } = roofShape(turned(box(14, 8), angle))!;
      expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(14.7, 1);
      expect(Math.abs(Math.sin(Math.atan2(b[1] - a[1], b[0] - a[0]) - angle))).toBeLessThan(0.01);
      expect(rise).toBeCloseTo(2.2, 1);
    }
  });

  it("leaves sheds and halls flat", () => {
    expect(roofs(box(4, 4))).toEqual([]);
    expect(roofs(box(40, 30))).toEqual([]);
  });

  it("gives a wing its own roof, run in under the main ridge, and never roofs the yard between", () => {
    for (const angle of [0, 0.7]) {
      const [main, wing, ...more] = roofs(turned([[0, 0], [18, 0], [18, 9], [7, 9], [7, 16], [0, 16]], angle));
      expect(more).toEqual([]);
      expect(wing!.rise).toBeLessThan(main!.rise);
      const back = (roof: typeof main): readonly Spot[] => turned(roof!.eaves, -angle);
      expect(Math.max(...back(wing).map(([x]) => x))).toBeLessThan(7.5);
      expect(Math.min(...back(wing).map(([, y]) => y))).toBeCloseTo(4.15, 1);
      expect(Math.max(...back(main).map(([, y]) => y))).toBeLessThan(9.5);
    }
  });

  it("does not run a wing's roof out over the yard past the end of the house", () => {
    const [, wing] = roofs([[0, 0], [18, 0], [18, 9], [23, 9], [23, 15], [15, 15], [15, 9], [0, 9]]);
    expect(Math.min(...wing!.eaves.map(([, y]) => y))).toBeGreaterThan(8.4);
  });

  it("faces every slope up and every gable out", () => {
    const corners = roofCorners(roofShape(box(14, 8))!);
    expect(corners).toHaveLength(18);
    for (const [, , , , , up] of corners) expect(up!).toBeGreaterThanOrEqual(-0.001);
    const gables = corners.filter(([, , , , , up]) => Math.abs(up!) < 0.01);
    expect(gables).toHaveLength(6);
    for (const [x, , , nx] of gables) expect(x! * nx!).toBeGreaterThan(0);
  });

  it("goes on a house and not on a shop", () => {
    const middle = { lon: -75.1, lat: 40.17 };
    const east = 111_320 * Math.cos((middle.lat * Math.PI) / 180);
    const ring = [...box(14, 8), box(14, 8)[0]!].map(([x, y]) => [middle.lon + x / east, middle.lat - y / 111_320]);
    const building = (properties: Record<string, unknown>) => ({ geometry: { type: "Polygon", coordinates: [ring] }, properties });
    const house = houseOf(building({ height: 5 }), middle, [0.5, 0.4, 0.3])!;
    // The map's height is the ridge's.
    expect(house.walls).toBeCloseTo(2.8, 1);
    expect(houseOf(building({ height: 11 }), middle, [0, 0, 0])!.walls).toBe(6);
    expect(houseOf(building({ height: 5, type: "retail" }), middle, [0, 0, 0])).toMatchObject({ roofs: [], walls: 5 });
    // A house as tall as a tower is a mistake; a tower is not.
    expect(houseOf(building({ height: 30 }), middle, [0, 0, 0])!.walls).toBeLessThan(13);
    expect(houseOf(building({ height: 30, type: "water_tower" }), middle, [0, 0, 0])!.walls).toBe(30);
    for (const hidden of [{ underground: "true" }, { extrude: "false" }, { hide_3d: true }]) {
      expect(standsUp(hidden)).toBe(false);
      expect(houseOf(building({ height: 5, ...hidden }), middle, [0, 0, 0])).toBeNull();
    }
    const data = new Float32Array(18 * 11);
    const spot = tileSpot(middle);
    writeRoof(data, 0, house, house.roofs[0]!, 90, { x: Math.floor(spot.x), y: Math.floor(spot.y) });
    expect(data[2]).toBe(90);
    expect(data[3]).toBeCloseTo(2.8, 1);
    expect(Math.abs(data[0]! - (spot.x % 1))).toBeLessThan(0.03);
    expect([data[8], data[9]].map((value) => value!.toFixed(1))).toEqual(["0.5", "0.4"]);
  });
});

describe("what stands beside a ride", () => {
  const middle = { lon: -75.1, lat: 40.17 };
  const ringAt = (lon: number) => box(14, 8).concat([box(14, 8)[0]!]).map(([x, y]) => [lon + x / 85_000, middle.lat - y / 111_320]);

  it("puts a house up again on the way back, and roofs none the map cut in two", () => {
    const shelf = new Map<string | number, House>();
    let centre = { lng: middle.lon, lat: middle.lat };
    const half = ringAt(middle.lon + 0.001).map(([lon, lat]) => [Math.min(lon!, middle.lon + 0.001), lat]);
    const map: RoofMap = {
      getCenter: () => centre,
      querySourceFeatures: () => [
        { id: 1, geometry: { type: "Polygon", coordinates: [ringAt(middle.lon)] } },
        { id: 2, geometry: { type: "Polygon", coordinates: [ringAt(middle.lon + 0.001)] } },
        { id: 2, geometry: { type: "Polygon", coordinates: [half] } },
      ],
      setFeatureState: () => undefined,
    };
    const roofer = createRideRoofs();
    const colours = { colourAt: () => [120, 110, 100] as const, photos: () => 1 };
    const paint = (now: number) => roofer.paint(map, "composite", colours, now, { has: (id) => shelf.has(id), add: (id, house) => { shelf.set(id, house); }, remove: (id) => { shelf.delete(id); } });
    // What the map cut in two stands in its pieces, flat-topped.
    const standing = () => [...shelf].map(([id, house]) => [String(id).split("/")[0], house.roofs.length > 0]);
    const once = [["1", true], ["2", false], ["2", false]];
    paint(0);
    expect(standing()).toEqual(once);
    shelf.clear();
    centre = { lng: middle.lon + 0.03, lat: middle.lat };
    paint(5_000);
    expect(shelf.size).toBe(0);
    centre = { lng: middle.lon, lat: middle.lat };
    paint(10_000);
    expect(standing()).toEqual(once);
  });

  it("takes a roof down again when the other half of the building comes in", () => {
    const shelf = new Map<string | number, House>();
    const told: unknown[] = [];
    let pieces = [middle.lon];
    const map: RoofMap = {
      getCenter: () => ({ lng: middle.lon, lat: middle.lat }),
      querySourceFeatures: () => pieces.map((lon) => ({ id: 5, geometry: { type: "Polygon", coordinates: [ringAt(lon)] } })),
      setFeatureState: (_target, state) => { told.push(state["walls"]); },
    };
    let photos = 1;
    const colours = { colourAt: () => [120, 110, 100] as const, photos: () => photos };
    const roofer = createRideRoofs();
    const paint = (now: number) => roofer.paint(map, "composite", colours, now, { has: (id) => shelf.has(id), add: (id, house) => { shelf.set(id, house); }, remove: (id) => { shelf.delete(id); } });
    paint(0);
    expect([...shelf.values()].map((house) => house.roofs.length > 0)).toEqual([true]);
    pieces = [middle.lon, middle.lon + 14 / 85_000];
    photos = 2;
    paint(5_000);
    expect([...shelf.values()].map((house) => house.roofs.length)).toEqual([0, 0]);
    expect(told.at(-1)).toBeNull();
  });

  it("does not take a height that is still loading for the sea", () => {
    const map = (height: number, loaded: boolean) => ({ queryTerrainElevation: () => height, getTerrain: () => ({ source: "dem" }), isSourceLoaded: () => loaded });
    expect([groundAt(map(0, false), 0, 0), groundAt(map(0, true), 0, 0), groundAt(map(12, false), 0, 0), groundAt({}, 0, 0)]).toEqual([null, 0, 12, null]);
  });

  it("lays each shadow away from the sun, and none far off", () => {
    const spot = tileSpot(middle);
    const from = { x: Math.floor(spot.x), y: Math.floor(spot.y) };
    const tree = (x: number) => ({ x, y: spot.y % 1, height: 15, radius: 4, point: 0, turn: 0, tint: [1, 1, 1] as const });
    const trees = { version: () => 1, leanAt: () => [0, 0] as const, eachTree: (visit: (tile: typeof from, one: ReturnType<typeof tree>, ground: number, lean: readonly [number, number]) => void) => { visit(from, tree(spot.x % 1), 80, [0, 0]); visit({ x: from.x + 3, y: from.y }, tree(0), 80, [0, 0]); } };
    const data = new Float32Array(110);
    expect(writeShadows(data, trees, [], spot, from, [0.6, 0, 0.8])).toBe(1);
    expect(data[0]!).toBeLessThan(spot.x % 1);
    expect(data[2]).toBe(80);
  });
});
