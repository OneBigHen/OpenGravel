import { describe, expect, it } from "vitest";

import type { ProviderRouteRequest } from "@/application/planner/route-provider";
import { haversine } from "@/domain/geometry/analysis";
import { loopThroughStops } from "@/infrastructure/routing/graphhopper/loop-through-stops";
import { createGraphHopperRequest, LOOP_START_AREA_ID } from "@/infrastructure/routing/graphhopper/request-builder";

const home = { lat: 40.1743, lon: -75.1068 };
const cafe = { lat: 40.2243, lon: -75.0768 };
const farm = { lat: 40.2743, lon: -75.1568 };
const length = (line: readonly { lat: number; lon: number }[]): number => line.slice(1).reduce((sum, at, index) => sum + haversine(line[index]!, at), 0);

describe("a timed loop through the rider's stops", () => {
  it("visits every stop in order, starts and ends at home, and is as long as asked", () => {
    for (let seed = 0; seed < 12; seed += 1) {
      const line = loopThroughStops({ origin: home, stops: [cafe, farm] }, { meters: 60_000, seed });
      expect(line[0]).toEqual(home);
      expect(line.at(-1)).toEqual(home);
      expect(line.filter((at) => [cafe, farm].some((stop) => stop.lat === at.lat && stop.lon === at.lon))).toEqual([cafe, farm]);
      expect(line).toHaveLength(6);
      expect(length(line)).toBeGreaterThan(54_000);
      expect(length(line)).toBeLessThan(72_000);
    }
  });

  it("gives neighbouring seeds different ways round", () => {
    const ways = [0, 1, 2, 3].map((seed) => JSON.stringify(loopThroughStops({ origin: home, stops: [cafe] }, { meters: 60_000, seed })));
    expect(new Set(ways).size).toBe(4);
  });

  it("adds nothing when the stops already fill the time", () => {
    expect(loopThroughStops({ origin: home, stops: [farm] }, { meters: 10_000, seed: 0 })).toEqual([home, farm, home]);
  });

  it("still makes a loop when the stop is right where the ride starts", () => {
    const line = loopThroughStops({ origin: home, stops: [home] }, { meters: 60_000, seed: 0 });
    expect(line.every((at) => Number.isFinite(at.lat) && Number.isFinite(at.lon))).toBe(true);
    expect(Math.abs(length(line) - 60_000)).toBeLessThan(2_000);
  });

  it("sets off the way the rider asked", () => {
    for (const [heading, east] of [[90, 1], [270, -1]] as const) {
      const line = loopThroughStops({ origin: home, stops: [farm] }, { meters: 90_000, seed: 3, heading });
      expect(Math.sign(line[1]!.lon + line[2]!.lon - 2 * home.lon)).toBe(east);
    }
  });

  it("is asked of the engine as a ride past those points, on connected roads except around home and the stop", () => {
    const request = {
      requestId: "r", origin: home, destination: home, stops: [cafe], shaping: [], avoidPolygons: [], profile: "motorcycle_twisty",
      discovery: { targetMinutes: 120, toleranceMinutes: 18 }, options: { includeAlternatives: true },
    } as unknown as ProviderRouteRequest;
    const body = createGraphHopperRequest(request, { details: [], roundTrip: { targetMinutes: 120, seed: 1, kmPerMinute: 0.5 }, encodedValues: new Set(["og_through"]) });
    expect(body.points).toHaveLength(5);
    expect(body.points).toContainEqual([cafe.lon, cafe.lat]);
    expect(body.pass_through).toBe(true);
    expect(body).not.toHaveProperty("algorithm");
    expect(body).not.toHaveProperty("headings");
    expect(body.custom_model?.priority?.some((rule) => rule.if === `!og_through && !in_${LOOP_START_AREA_ID} && !in_${LOOP_START_AREA_ID}_1`)).toBe(true);
  });
});
