import { describe, expect, it } from "vitest";

import type { ProviderRoadSpan, ProviderRouteRequest } from "@/application/planner/route-provider";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import { rideWithoutStubs } from "@/domain/sketch/follow-line";
import { createGraphHopperProvider } from "@/infrastructure/routing/graphhopper/provider";
import { parseGraphHopperPath, type GraphHopperPath } from "@/infrastructure/routing/graphhopper/response-parser";
import { drawnInEnds, roundTheBlockFits, turnBackSpots } from "@/infrastructure/routing/graphhopper/turn-backs";

const at = (east: number, north = 0): Coordinate => ({
  lon: -77 + east / (111_195 * Math.cos((40 * Math.PI) / 180)),
  lat: 40 + north / 111_195,
});
const wire = (points: readonly Coordinate[]): [number, number][] => points.map(({ lon, lat }) => [lon, lat]);

/** A path over `points` that turns round at each index in `uTurns`. */
function path(points: readonly Coordinate[], uTurns: readonly number[], minutes = 10, sign = -8): GraphHopperPath {
  return {
    distance: 5_000,
    time: minutes * 60_000,
    points: { coordinates: wire(points) },
    instructions: [
      { sign: 0, text: "Continue onto Main Street", street_name: "Main Street", distance: 400, time: 1, interval: [0, 1] },
      ...uTurns.map((index) => ({ sign, text: "Make a U-turn onto Duke Street", street_name: "Duke Street", distance: 90, time: 1, interval: [index, index + 1] as const })),
      { sign: 4, text: "Arrive at destination", distance: 0, time: 0, interval: [points.length - 1, points.length - 1] },
    ],
  };
}

const START = at(0);
const END = at(4_000);
const DUKE = [START, at(1_000), at(1_000, -60), at(1_000), at(2_000), END];
const NEXT_GATE = [START, at(1_000), at(1_000, -200), at(1_000), at(2_000), END];
const BLOCK = [START, at(900), at(900, 300), at(2_000, 300), at(2_000), END];

describe("a U-turn in the road", () => {
  const request: ProviderRouteRequest = {
    requestId: "r", planningGeneration: 1, origin: START, destination: END, stops: [], shaping: [], avoidPolygons: [],
    profile: "motorcycle_twisty", options: { includeAlternatives: false },
  } as unknown as ProviderRouteRequest;
  const plan = async (answers: readonly GraphHopperPath[], asked: ProviderRouteRequest = request) => {
    const bodies: string[] = [];
    const fetcher = (async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(String(init?.body));
      const answer = answers[Math.min(bodies.length, answers.length) - 1]!;
      return new Response(JSON.stringify({ paths: [answer], info: { version: "11.0" } }), { status: 200 });
    }) as typeof fetch;
    const set = await createGraphHopperProvider({ baseUrl: "http://router.test", fetcher }).candidates(asked, new AbortController().signal);
    return { line: set.candidates[0]!.geometry, bodies };
  };

  it("is ridden round when there is a block to go round", async () => {
    const { line, bodies } = await plan([path(DUKE, [2]), path(BLOCK, [], 12)]);
    expect(line).toHaveLength(BLOCK.length);
    expect(line[2]!.lat).toBeCloseTo(at(900, 300).lat, 6);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).not.toContain("opengravel_avoid_0");
    expect(bodies[1]).toContain("opengravel_avoid_0");
  });

  it("is not just moved to the next gate along, whichever way the engine numbers it", async () => {
    const { line, bodies } = await plan([path(DUKE, [2], 10, -98), path(NEXT_GATE, [2], 10, 8), path(BLOCK, [], 12)]);
    expect(line[2]!.lat).toBeCloseTo(at(900, 300).lat, 6);
    expect(bodies[2]).toContain("opengravel_avoid_1");
  });

  it("stays when the way round costs more than it is worth, or there is none", async () => {
    expect((await plan([path(DUKE, [2]), path(BLOCK, [], 14)])).line[2]!.lat).toBeCloseTo(at(1_000, -60).lat, 6);
    const stuck = await plan([path(DUKE, [2])]);
    expect(stuck.line[2]!.lat).toBeCloseTo(at(1_000, -60).lat, 6);
    expect(stuck.bodies.length).toBeLessThanOrEqual(4);
  });

  it("is left alone on a loop of the wrong length, which is passed over anyway", async () => {
    const loop = (targetMinutes: number): ProviderRouteRequest => ({
      ...request, destination: START, discovery: { targetMinutes, toleranceMinutes: 2 },
    }) as unknown as ProviderRouteRequest;
    const closings = async (targetMinutes: number): Promise<number> =>
      (await plan([path([...DUKE, START], [2])], loop(targetMinutes))).bodies.filter((body) => body.includes("opengravel_avoid_")).length;
    expect(await closings(10)).toBeGreaterThan(0);
    expect(await closings(60)).toBe(0);
  });

  it("costs nothing on a ride without one, and leaves a line laid on the roads alone", async () => {
    expect((await plan([path(BLOCK, [])])).bodies).toHaveLength(1);
    expect((await plan([path(DUKE, [2])], { ...request, tracesLine: true })).bodies).toHaveLength(1);
  });

  it("at a stop is how one leaves it", () => {
    expect(turnBackSpots(path(DUKE, [2]), START, [at(1_000, -70), END])).toEqual([]);
    expect(turnBackSpots(path(DUKE, [2]), START, [END])).toHaveLength(1);
  });

  it("keeps a real turn once the rider has set off", () => {
    const parsed = parseGraphHopperPath({ ...path([START, at(24), at(-500)], []), instructions: [
      { sign: 0, text: "Continue", distance: 24, time: 1, interval: [0, 1] },
      { sign: -8, text: "Make a U-turn", distance: 524, time: 1, interval: [1, 2] },
    ] }, { providerId: "graphhopper", profile: "motorcycle_twisty", index: 0, engineVersion: "11.0" });
    expect(parsed.instructions?.[1]?.maneuver).toBe("uturn");
  });

  it("before setting off only says which way to head", () => {
    const line = [START, at(2), at(-500)];
    const parsed = parseGraphHopperPath({ ...path(line, []), instructions: [
      { sign: 0, text: "Continue onto Main Street", distance: 2, time: 1, interval: [0, 1] },
      { sign: -8, text: "Make a U-turn onto Main Street", street_name: "Main Street", distance: 502, time: 1, interval: [1, 2] },
      { sign: 4, text: "Arrive at destination", distance: 0, time: 0, interval: [2, 2] },
    ] }, { providerId: "graphhopper", profile: "motorcycle_twisty", index: 0, engineVersion: "11.0" });
    expect(parsed.instructions?.[1]).toMatchObject({ text: "Continue onto Main Street", type: "continue", maneuver: "straight" });
    const first = parseGraphHopperPath({ ...path(line, []), instructions: [
      { sign: -98, text: "Make a U-turn onto Main Street", street_name: "Main Street", distance: 502, time: 1, interval: [0, 1] },
      { sign: 4, text: "Arrive at destination", distance: 0, time: 0, interval: [2, 2] },
    ] }, { providerId: "graphhopper", profile: "motorcycle_twisty", index: 0, engineVersion: "11.0" });
    expect(first.instructions?.[0]).toMatchObject({ text: "Continue onto Main Street", type: "continue" });
  });

  it("keeps a timed loop to its time", () => {
    const twoHours = { targetMinutes: 120, toleranceMinutes: 18 };
    const minutes = (value: number): number => value * 60_000;
    expect(roundTheBlockFits(minutes(120), minutes(137), twoHours)).toBe(true);
    expect(roundTheBlockFits(minutes(120), minutes(150), twoHours)).toBe(false);
    // Already short of its time: a few minutes shorter is no worse than a U-turn.
    expect(roundTheBlockFits(minutes(100), minutes(98), twoHours)).toBe(true);
    expect(roundTheBlockFits(undefined, minutes(98), twoHours)).toBe(false);
  });
});

describe("a road pinned past the corner the ride needs", () => {
  // Along a gravel road, 280 m past the crossroads to its pinned end, back, and off north.
  const ridden = [at(0), at(1_500), at(1_780), at(1_500), at(1_500, 2_000)];
  const gravel: ProviderRoadSpan = {
    id: "atlas:1", mode: "must", direction: "forward", anchors: [at(300), at(1_780)], corridor: [at(300), at(1_780)], looseEnds: true,
  };

  it("has its end drawn in to the corner", () => {
    const [span] = drawnInEnds([gravel], ridden)!;
    expect(haversine(span!.anchors.at(-1)!, at(1_485))).toBeLessThan(20);
    expect(span!.anchors[0]).toEqual(at(300));
  });

  it("stays where the rider pinned it, or where most of the road would be lost", () => {
    const theirs: ProviderRoadSpan = { id: "mine", mode: "must", direction: "forward", anchors: gravel.anchors, corridor: gravel.anchors };
    expect(drawnInEnds([theirs], ridden)).toBeNull();
    expect(drawnInEnds([{ ...gravel, corridor: [at(1_300), at(1_780)], anchors: [at(1_300), at(1_780)] }], ridden)).toBeNull();
  });

  it("is cut off a loop's line at that corner only", () => {
    const cut = rideWithoutStubs(ridden, [at(1_780)])!;
    expect(cut.some((point) => haversine(point, at(1_780)) < 200)).toBe(false);
    expect(haversine(cut.at(-1)!, at(1_500, 2_000))).toBeLessThan(1);
    expect(rideWithoutStubs(ridden, [at(0, 900)])).toBeNull();
  });
});
