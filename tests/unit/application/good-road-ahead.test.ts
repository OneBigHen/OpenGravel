import { describe, expect, it } from "vitest";

import { goodRoadsAhead, shareRidden } from "@/application/free-ride/good-road-ahead";
import type { InfoFeature, LngLat } from "@/application/map-layers";

const HERE = { lon: -75, lat: 40 };
const NORTH = 0;

function road(name: string, coordinates: readonly LngLat[], weight = 1_000, layerId: "great-roads" | "gravel" = "great-roads"): InfoFeature {
  return { id: name, layerId, name, detail: "Twisty · 9 mi", weight, geometry: { type: "LineString", coordinates } };
}
/** A road running north from `south` for about `miles`. */
const north = (lon: number, south: number, miles: number): readonly LngLat[] =>
  Array.from({ length: 11 }, (_, i) => [lon, south + (miles / 69) * (i / 10)] as const);

const names = (features: readonly InfoFeature[], passed: readonly string[] = []) =>
  goodRoadsAhead(features, HERE, NORTH, new Set(passed)).map((found) => found.name);

describe("goodRoadsAhead", () => {
  it("takes the near, bendy, long ones ahead first", () => {
    expect(names([
      road("Far", north(-75, 40.05, 3)),
      road("Near", north(-75.01, 40.02, 3)),
      road("Short", north(-75, 40.02, 0.8)),
      road("Behind", north(-75, 39.9, 3)),
    ])).toEqual(["Near", "Far"]);
  });

  it("does not send anyone five miles for a mile of bends", () => {
    expect(names([road("One mile, five away", north(-75, 40.072, 1.4)), road("Four miles, four away", north(-75, 40.058, 4))])).toEqual(["Four miles, four away"]);
  });

  it("keeps a road the list has no name for, and leaves out ones the rider was already shown", () => {
    expect(names([road("Dirt road", north(-75, 40.012, 0.9), 0.4, "gravel"), road("Seen", north(-75, 40.02, 3))], ["Seen"])).toEqual([null]);
  });

  it("takes shorter dirt than bends", () => {
    expect(names([road("Dirt", north(-75, 40.012, 0.9), 0.4, "gravel"), road("Bends", north(-75, 40.012, 0.9))])).toEqual(["Dirt"]);
  });

  it("joins a road it meets in the middle, and rides the longer way out", () => {
    const [found] = goodRoadsAhead([road("Across", Array.from({ length: 21 }, (_, i) => [-75.03 + i * 0.01, 40.02] as const))], HERE, NORTH, new Set());
    expect(found?.line[0]).toEqual({ lon: -75, lat: 40.02 });
    expect(found?.line.at(-1)?.lon).toBeCloseTo(-74.83, 5);
  });

  it("weighs gravel and bends on their own scales", () => {
    expect(names([road("Dirt", north(-75, 40.02, 3), 1, "gravel"), road("Bends", north(-75, 40.05, 3), 900)])).toEqual(["Dirt", "Bends"]);
  });
});

describe("shareRidden", () => {
  const line = [{ lon: -75, lat: 40 }, { lon: -75, lat: 40.02 }, { lon: -75, lat: 40.04 }];
  it("counts the road only when it is ridden, the right way", () => {
    expect(shareRidden(line, line)).toBe(1);
    expect(shareRidden([...line].reverse(), line)).toBeLessThan(0.3);
    expect(shareRidden([{ lon: -75.1, lat: 40 }, { lon: -75.1, lat: 40.04 }], line)).toBe(0);
  });
});
