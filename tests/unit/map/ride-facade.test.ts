import { describe, expect, it } from "vitest";

import { facadeOf, frontOf, insideOf, seedOf, wallsOf } from "@/infrastructure/map/maplibre/ride-facade";
import type { Standing } from "@/infrastructure/map/maplibre/ride-roofs-layer";
import { writeWalls } from "@/infrastructure/map/maplibre/ride-walls-layer";
import { tileSpot } from "@/infrastructure/map/maplibre/ride-trees";
import { planOf, type Spot } from "@/infrastructure/map/maplibre/roof-shape";

/** Metres east and south: ten wide along the road to its south, twenty deep. */
const box: readonly Spot[] = [[-5, -10], [5, -10], [5, 10], [-5, 10]];
const south = 10;

describe("walls beside a ride", () => {
  it("goes round an outline once and faces out, whichever way it was drawn", () => {
    for (const ring of [box, [...box].reverse()]) {
      const walls = wallsOf(ring);
      expect(walls.map(({ long }) => long).sort((a, b) => a - b)).toEqual([10, 10, 20, 20]);
      for (const { from, to, long } of walls) {
        const [out, middle] = [[(from[1] - to[1]) / long, (to[0] - from[0]) / long], [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]];
        expect(out[0]! * middle[0]! + out[1]! * middle[1]!).toBeGreaterThan(0);
      }
    }
  });

  it("makes one wall of a straight side the map drew in bits, and none of a line", () => {
    expect(wallsOf([[-5, -10], [0, -10.02], [5, -10], [5, 10], [5, 10.01], [-5, 10]])).toHaveLength(4);
    expect(wallsOf([[0, 0], [5, 0]])).toEqual([]);
  });

  it("gives a home windows, a shed and a hall none, an office bands, and every building the same walls each time", () => {
    const plan = planOf(box)!;
    expect(facadeOf("house", plan, 5.6, true, [0.4, 0.4, 0.4], 7)).toMatchObject({ mode: 1, floors: 2 });
    expect(facadeOf("garage", plan, 3, false, [0.4, 0.4, 0.4], 7).mode).toBe(0);
    expect(facadeOf("building", { area: 4_000 }, 5, false, [0.4, 0.4, 0.4], 7).mode).toBe(0);
    expect(facadeOf("office", { area: 900 }, 14, false, [0.4, 0.4, 0.4], 7)).toMatchObject({ mode: 3, floors: 4 });
    expect(facadeOf("house", plan, 5, true, [0.4, 0.4, 0.4], 7)).toEqual(facadeOf("house", plan, 5, true, [0.4, 0.4, 0.4], 7));
    const seeds = Array.from({ length: 400 }, (_, id) => seedOf(id));
    expect(seeds.every((seed) => seed >= 0 && seed < 1)).toBe(true);
    expect(seeds.filter((seed) => seed < 0.5).length).toBeGreaterThan(150);
    expect(seeds.filter((seed) => seed < 0.5).length).toBeLessThan(250);
  });

  it("puts a shop window in the wall on the road, and in none when no road is near", () => {
    const walls = wallsOf(box);
    const road: readonly Spot[] = [[-80, south + 8], [80, south + 8]];
    const front = walls[frontOf(walls, road)!]!;
    expect([front.from[1], front.to[1]]).toEqual([south, south]);
    expect(frontOf(walls, [[-80, 300], [80, 300]])).toBeNull();
    expect(insideOf(box, 0, 0)).toBe(true);
    expect(insideOf(box, 9, 0)).toBe(false);
  });

  it("writes each wall near the rider, the shop front only where a shop is inside", () => {
    const at = { lon: -75.1, lat: 40.17 };
    const house = { ...at, id: 7, type: "commercial_block", ring: box, plan: planOf(box)!, roofs: [], walls: 6, colour: [0.5, 0.5, 0.5] as const };
    const spot = tileSpot(at);
    const from = { x: Math.floor(spot.x), y: Math.floor(spot.y) };
    const road = [{ lon: -75.101, lat: 40.16984 }, { lon: -75.099, lat: 40.16984 }];
    const modes = (shops: readonly typeof at[], standing: Standing, most = 10): readonly number[] => {
      const data = new Float32Array(14 * most);
      const count = writeWalls(data, [standing], { shops, road }, spot, from);
      return Array.from({ length: count }, (_, nth) => data[nth * 14 + 12]!);
    };
    expect(modes([at], { house, ground: 90 }).filter((mode) => mode === 2)).toHaveLength(1);
    expect(modes([{ lon: -75.102, lat: 40.17 }], { house, ground: 90 })).not.toContain(2);
    expect(modes([], { house, ground: null })).toEqual([]);
    expect(modes([], { house, ground: 90 }, 3)).toHaveLength(3);
    expect(modes([], { house: { ...house, lon: -75.2 }, ground: 90 })).toEqual([]);
  });
});
