import { describe, expect, it, vi } from "vitest";
import { followRideRequest, rideWithStops } from "@/application/planner/keep-ride";
import type { ProviderRouteRequest } from "@/application/planner/route-provider";
import { haversine } from "@/domain/geometry/analysis";
import { countDeadEndSpurs } from "@/domain/geometry/dead-end-spurs";
import type { Coordinate } from "@/domain/ride/types";
import { rideWithoutDeadEnds } from "@/domain/sketch/follow-line";

const start = { lat: 40, lon: -75 };
/** About 11 km north, 8.5 km east, and back round to the start. */
const corners: readonly Coordinate[] = [start, { lat: 40.1, lon: -75 }, { lat: 40.1, lon: -74.9 }, { lat: 40, lon: -74.9 }, start];
const line = corners.slice(1).flatMap((to, at) => Array.from({ length: 50 }, (_, step) => {
  const from = corners[at]!;
  return { lat: from.lat + (to.lat - from.lat) * (step / 50), lon: from.lon + (to.lon - from.lon) * (step / 50) };
})).concat(start);
const straight = async (from: Coordinate, stop: Coordinate, to: Coordinate): Promise<readonly Coordinate[]> => [from, stop, to];
const request: ProviderRouteRequest = {
  requestId: "keep", origin: start, destination: start, stops: [], shaping: [], avoidPolygons: [], profile: "motorcycle_twisty",
  discovery: { targetMinutes: 60, toleranceMinutes: 10 }, keepLine: line,
  options: { vehicle: "motorcycle", includeAlternatives: true, avoidHighways: false, tollPolicy: "avoid", traffic: "protect-ride", surfacePreference: "mixed", roadCharacter: "balanced" },
};

describe("keep the ride a stop is added to", () => {
  it("leaves the line alone for a stop on it, without asking the router", async () => {
    const way = vi.fn(straight);
    const ride = await rideWithStops(line, [{ lat: 40.05, lon: -75 }], way);
    expect(way).not.toHaveBeenCalled();
    expect(ride?.stopsAlong[0]).toBeCloseTo(haversine(start, { lat: 40.05, lon: -75 }), -1);
    for (const corner of corners) expect(ride?.line.some((point) => haversine(point, corner) < 1)).toBe(true);
  });

  it("leaves the line shortly before a stop beside it and comes back shortly after", async () => {
    const stop = { lat: 40.05, lon: -75.01 };
    const way = vi.fn(straight);
    const ride = await rideWithStops(line, [stop], way);
    const [from, , to] = way.mock.calls[0]!;
    expect(haversine(from, stop)).toBeLessThan(2_000);
    expect(haversine(to, stop)).toBeLessThan(2_000);
    expect(from.lat).toBeLessThan(to.lat);
    expect(ride?.line).toContainEqual(stop);
    for (const corner of corners) expect(ride?.line.some((point) => haversine(point, corner) < 1)).toBe(true);
  });

  it("lets go of a ride whose stop is somewhere else, or has no way to it", async () => {
    expect(await rideWithStops(line, [{ lat: 40.05, lon: -75.2 }], straight)).toBeNull();
    expect(await rideWithStops(line, [{ lat: 40.05, lon: -75.01 }], async () => null)).toBeNull();
    expect(await rideWithStops(line, [{ lat: 40.05, lon: -75.01 }], async (from, stop, to) => [from, stop, { lat: 40.5, lon: -75 }, to])).toBeNull();
  });

  it("follows the ride with every stop in its place and nothing left to look for", async () => {
    const stops = [{ lat: 40.05, lon: -75 }, { lat: 40.05, lon: -74.9 }];
    const ride = (await rideWithStops(line, stops, straight))!;
    const follow = followRideRequest({ ...request, stops }, ride);
    expect(follow.discovery).toBeUndefined();
    expect(follow.keepLine).toBeUndefined();
    expect(follow.options.includeAlternatives).toBe(false);
    const { anchors, stopsAfter } = follow.sketch!;
    expect(anchors[0]).toEqual(start);
    const [first, second] = stopsAfter!;
    expect(first).toBeGreaterThan(0);
    expect(anchors.slice(1, first).every((point) => point.lon === -75 && point.lat < 40.05)).toBe(true);
    expect(anchors[second!]!.lat).toBeLessThan(40.05);
    expect(anchors.every((point) => stops.every((stop) => haversine(point, stop) > 190))).toBe(true);
  });
});

describe("a loop without its dead ends", () => {
  const metres = (east: number, north: number): Coordinate => ({ lat: 40 + north / 111_195, lon: -75 + east / (111_195 * Math.cos((40 * Math.PI) / 180)) });
  const reach = (ride: readonly Coordinate[]): number => Math.min(...ride.map((point) => point.lon));
  const home = [metres(0, 5000), metres(5000, 5000), metres(5000, 0), metres(200, 0)];

  it("has nothing to cut from a clean ride", () => {
    expect(rideWithoutDeadEnds(line)).toBeNull();
    expect(rideWithoutDeadEnds([])).toBeNull();
  });

  it("cuts every stub at its junction and keeps the rest", () => {
    const ride = rideWithoutDeadEnds([metres(0, 0), metres(0, 2000), metres(-700, 2000), metres(0, 2000), metres(0, 4000), metres(-500, 4000), metres(0, 4000), ...home]);
    expect(ride).not.toBeNull();
    expect(countDeadEndSpurs(ride!)).toBe(0);
    expect(reach(ride!)).toBeGreaterThan(metres(-40, 0).lon);
    for (const corner of [metres(0, 0), ...home]) expect(ride!.some((point) => haversine(point, corner) < 1)).toBe(true);
  });

  it("cuts the road a forked dead end branched from too", () => {
    // Up a 600 m side road that forks at its end, down both prongs, and back out.
    const ride = rideWithoutDeadEnds([metres(0, 0), metres(0, 2000), metres(-600, 2000), metres(-600, 2500), metres(-600, 2000), metres(-600, 1500), metres(-600, 2000), metres(0, 2000), ...home]);
    expect(ride).not.toBeNull();
    expect(countDeadEndSpurs(ride!)).toBe(0);
    expect(reach(ride!)).toBeGreaterThan(metres(-40, 0).lon);
  });
});
