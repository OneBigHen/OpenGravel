import { describe, expect, it, vi } from "vitest";

import { fetchRoadUnder, MAX_ROAD_UNDER_POINTS, sameRoad } from "@/application/planner/road-under";
import type { Coordinate } from "@/domain/ride/types";

const METER = 1 / 111_195;
const at = (east: number, north: number): Coordinate => ({ lon: -75.74 + (east * METER) / Math.cos((40.75 * Math.PI) / 180), lat: 40.75 + north * METER });
/** Up a mountain in switchbacks 200 m wide. */
const ROAD = Array.from({ length: 301 }, (_, index) => at(100 * Math.sin(index / 12), index * 8));
/** As a phone recorded it: a fix now and then, a few metres off, every bend cut. */
const RIDDEN = ROAD.filter((_, index) => index % 10 === 0).map(({ lon, lat }, index) => ({ lon: lon + 8 * METER * Math.sin(index), lat: lat + 6 * METER * Math.cos(index) }));
const shifted = (east: number): Coordinate[] => ROAD.map(({ lon, lat }) => ({ lon: lon + east * METER, lat }));
const answering = (road: readonly Coordinate[] | undefined, status = 200) => vi.fn<typeof fetch>(async () => Response.json({ instructions: null, evidence: null, ...(road === undefined ? {} : { road: road.map(({ lon, lat }) => [lon, lat]) }) }, { status }));

describe("the road under a ridden line", () => {
  it("is the router's line where the two are plainly the same road", async () => {
    const got = await fetchRoadUnder(RIDDEN, answering(ROAD));
    expect(got).toHaveLength(ROAD.length);
    expect(got![0]!.lat).toBeCloseTo(ROAD[0]!.lat, 9);
  });

  it("is never the next road over, a shortcut, a detour or the way back", () => {
    expect(sameRoad(RIDDEN, ROAD)).toBe(true);
    for (const east of [400, 60, 45]) expect(sameRoad(RIDDEN, shifted(east))).toBe(false);
    expect(sameRoad(RIDDEN, [ROAD[0]!, ROAD.at(-1)!])).toBe(false);
    expect(sameRoad(RIDDEN, [...ROAD.slice(0, 150), at(900, 1200), ...ROAD.slice(150)])).toBe(false);
    expect(sameRoad(RIDDEN, [...ROAD].reverse())).toBe(false);
    expect(sameRoad(RIDDEN, ROAD.slice(0, 200))).toBe(false);
  });

  it("is nobody's guess when the router has no answer, or there is no signal", async () => {
    expect(await fetchRoadUnder(RIDDEN, answering(undefined))).toBeNull();
    expect(await fetchRoadUnder(RIDDEN, answering(ROAD, 503))).toBeNull();
    expect(await fetchRoadUnder(RIDDEN, vi.fn<typeof fetch>(async () => { throw new TypeError("offline"); }))).toBeNull();
  });

  it("is not asked for a whole ride", async () => {
    const fetcher = answering(ROAD);
    expect(await fetchRoadUnder(Array.from({ length: MAX_ROAD_UNDER_POINTS + 1 }, (_, index) => at(0, index * 10)), fetcher)).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
