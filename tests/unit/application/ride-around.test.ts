import { describe, expect, it, vi } from "vitest";

import { findWayAround, type WayAroundDependencies } from "@/application/planner/ride-around";
import { createExploreDerivative, parseCatalogEntry } from "@/application/explore/catalog";
import type { LineBlock, LineCheck } from "@/application/route-intelligence/line-check";
import type { ProviderCandidate, ProviderRouteRequest } from "@/application/planner/route-provider";
import { chainage } from "@/application/ride-session/rejoin-splice";
import type { Coordinate } from "@/domain/ride/types";

/** A straight ride east, 200 points about 85 m apart. */
const LINE: readonly Coordinate[] = Array.from({ length: 200 }, (_, index) => ({ lon: -75.7 + index * 0.001, lat: 40.1 }));
const chain = chainage(LINE);
const at = (index: number): Coordinate => LINE[index]!;
const box = [{ lon: -75.6001, lat: 40.0999 }, { lon: -75.5999, lat: 40.0999 }, { lon: -75.5999, lat: 40.1001 }, { lon: -75.6001, lat: 40.1001 }];
const block = (index: number): LineBlock => ({ fromMeters: chain[index]! - 30, toMeters: chain[index]! + 30, avoid: [box] });
const intent = createExploreDerivative(parseCatalogEntry({
  id: "r", source: "catalog", name: "Ride", region: "", summary: "", distanceKm: 17, bounds: { west: -75.7, south: 40.1, east: -75.5, north: 40.1 }, provenance: "test", geometry: LINE,
})!).intent;
const CLEAR = { closures: {}, access: {}, notices: [] } as unknown as LineCheck;

/** Along the ride to `leave`, a half mile south, and back up at `meet`. */
const south = (leave: number, meet: number, from: number, to: number): readonly Coordinate[] => [
  ...LINE.slice(Math.min(from, leave), leave + 1), { lon: at(leave).lon, lat: 40.09 }, { lon: at(meet).lon, lat: 40.09 },
  ...(meet <= to ? LINE.slice(meet, to + 1) : LINE.slice(to, meet + 1).reverse()),
];

function deps(road: (request: ProviderRouteRequest) => readonly Coordinate[] | null, check: LineCheck | null = CLEAR) {
  const candidates = vi.fn(async (request: ProviderRouteRequest) => {
    const geometry = road(request);
    if (geometry === null) throw new Error("no route");
    const distanceMeters = chainage(geometry).at(-1)!;
    return { candidates: [{ geometry, distanceMeters, durationSeconds: distanceMeters / 15 } as unknown as ProviderCandidate] };
  });
  return { provider: { beginAttempt: vi.fn(), candidates }, check: vi.fn(async () => check) } satisfies WayAroundDependencies;
}
const find = (blocks: readonly LineBlock[], dependencies: WayAroundDependencies) =>
  findWayAround({ line: LINE, blocks, intent, signal: new AbortController().signal }, dependencies);
const nearest = (point: Coordinate): number => Math.round((point.lon + 75.7) / 0.001);

describe("a way around the shut part of a ready-made ride", () => {
  it("leaves at the last junction before it and keeps the rest of the ride exactly", async () => {
    const dependencies = deps(({ origin, destination }) => south(95, 105, nearest(origin), nearest(destination)));
    const around = await find([block(100)], dependencies);
    expect(around).not.toBeNull();
    expect(around!.line.slice(0, 95)).toEqual(LINE.slice(0, 95));
    expect(around!.line.slice(-90)).toEqual(LINE.slice(-90));
    expect(around!.line).not.toContainEqual(at(100));
    // Two half-mile legs more; the road along the ride is not counted as new.
    expect(around!.addedMeters).toBeGreaterThan(2_000);
    expect(around!.addedMeters).toBeLessThan(2_500);
    const request = dependencies.provider.candidates.mock.calls[0]![0];
    expect(request.avoidPolygons).toContainEqual(box);
    expect(request.originHeadingDegrees).toBeCloseTo(90, 0);
    expect(dependencies.check).toHaveBeenCalledWith(around!.line);
  });

  it("meets the ride at the junction when the router's road doubles back to the point it was given", async () => {
    // The only way across comes up at point 130, past the point asked for.
    const around = await find([block(100)], deps(({ origin, destination }) => south(95, 130, nearest(origin), nearest(destination))));
    expect(around).not.toBeNull();
    const lons = around!.line.map(({ lon }) => lon);
    expect(lons).toEqual([...lons].sort((left, right) => left - right));
  });

  it("offers nothing when the whole new line is not clear, nobody could check it, or there is no road", async () => {
    const road = ({ origin, destination }: ProviderRouteRequest) => south(95, 105, nearest(origin), nearest(destination));
    expect(await find([block(100)], deps(road, { ...CLEAR, notices: [{ code: "road-closed", message: "x" }] }))).toBeNull();
    expect(await find([block(100)], deps(road, null))).toBeNull();
    expect(await find([block(100)], deps(() => null))).toBeNull();
  });

  it("does not try a ride shut from the start or shut all over", async () => {
    const dependencies = deps(() => null);
    expect(await find([{ fromMeters: 0, toMeters: 100, avoid: [box] }], dependencies)).toBeNull();
    expect(await find([20, 50, 80, 110, 140].map(block), dependencies)).toBeNull();
    expect(dependencies.provider.candidates).not.toHaveBeenCalled();
  });
});
