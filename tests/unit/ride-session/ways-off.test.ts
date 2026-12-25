import { describe, expect, it, vi } from "vitest";

import { createMemoryGeometryStore } from "@/application/geometry/memory-geometry-store";
import type { ProviderCandidate, ProviderRouteRequest } from "@/application/planner/route-provider";
import type { RerouteBoundRoute } from "@/application/ride-session/guided-reroute";
import { chainage, pointAlong } from "@/application/ride-session/rejoin-splice";
import { createWaysOff, homeAsks, spotsAlong, stillAhead, unpavedAhead, type WayOffAsk } from "@/application/ride-session/ways-off";
import { haversine } from "@/domain/geometry/analysis";
import type { SessionNavigationState } from "@/domain/ride-session/navigation";
import { createRideDocument } from "@/domain/ride/create";
import type { PointId } from "@/domain/ride/ids";
import type { Coordinate } from "@/domain/ride/types";
import type { RouteInstruction } from "@/domain/route/types";

/** A square loop on a grid of roads, 20 km a side, a point every 250 m: north, east, south, and west home. */
const KM_LAT = 1 / 111.195;
const KM_LON = KM_LAT / Math.cos((40.5 * Math.PI) / 180);
const at = (east: number, north: number): Coordinate => ({ lon: -77 + east * KM_LON, lat: 40.4 + north * KM_LAT });
const road = (from: readonly [number, number], to: readonly [number, number]): readonly Coordinate[] => {
  const steps = Math.max(1, Math.round((Math.abs(to[0] - from[0]) + Math.abs(to[1] - from[1])) * 4));
  return Array.from({ length: steps }, (_, index) => at(from[0] + ((to[0] - from[0]) * index) / steps, from[1] + ((to[1] - from[1]) * index) / steps));
};
const LINE: readonly Coordinate[] = [...road([0, 0], [0, 20]), ...road([0, 20], [20, 20]), ...road([20, 20], [20, 0]), ...road([20, 0], [0, 0]), at(0, 0)];
const NAMES = ["North Road", "Ridge Road", "South Road", "Home Road"];
const turnsAt = (geometryIndex: number, roadName: string, meters: number, first = false): RouteInstruction =>
  ({ text: first ? `Head out on ${roadName}` : `Turn onto ${roadName}`, type: first ? "depart" : "turn", ...(first ? {} : { maneuver: "right" as const }), roadName, geometryIndex, distanceMeters: meters, durationSeconds: meters / 15 });
const INSTRUCTIONS: readonly RouteInstruction[] = [
  ...NAMES.map((name, side) => turnsAt(side * 80, name, 20_000, side === 0)),
  { text: "Arrive", type: "finish", geometryIndex: LINE.length - 1, distanceMeters: 0, durationSeconds: 0 },
];
const ROUTE: RerouteBoundRoute = { line: LINE, alongMeters: 5_000, instructions: INSTRUCTIONS };

const base = createRideDocument({ now: "2026-12-24T12:00:00.000Z" });
const start = { id: "pt_start" as PointId, kind: "start" as const, coordinate: at(0, 0), provenance: { type: "map" as const, selectedAt: "2026-12-24T12:00:00.000Z" } };
const document = { ...base, intent: { ...base.intent, shape: "loop" as const, start, finish: null } };

function navigation(position: Coordinate, speedMps = 20): SessionNavigationState {
  return {
    sessionId: "sess" as SessionNavigationState["sessionId"], activity: "guided", resumeActivity: null, startedAt: "2026-12-24T12:00:00.000Z", endedAt: null, endReason: null,
    plan: { rideId: document.rideId, rideRevision: document.revision, route: { planningGeneration: 7, routeId: "route_old" as never } },
    recordingId: null, aheadGuidanceSuspended: false, instruction: null, offRouteState: "on-route", nextStopId: null, completedStopIds: [], remainingStopIds: [],
    position: { coordinate: position, observedAt: "2026-12-24T12:30:00.000Z", ageMs: 0, accuracyMeters: 6, headingDegrees: 0, speedMps, quality: "fresh-good" },
  };
}

/** What the router answers: a path of named roads, each from one corner to the next. */
function answer(corners: readonly (readonly [number, number])[], names: readonly string[]): ProviderCandidate {
  const geometry: Coordinate[] = [];
  const instructions: RouteInstruction[] = [];
  corners.slice(0, -1).forEach((from, index) => {
    const to = corners[index + 1]!;
    const meters = (Math.abs(to[0] - from[0]) + Math.abs(to[1] - from[1])) * 1_000;
    instructions.push(turnsAt(geometry.length, names[index]!, meters, index === 0));
    geometry.push(...road(from, to));
  });
  geometry.push(at(...corners.at(-1)!));
  instructions.push({ text: "Arrive", type: "finish", geometryIndex: geometry.length - 1, distanceMeters: 0, durationSeconds: 0 });
  const distanceMeters = chainage(geometry).at(-1)!;
  return { providerId: "api", profile: "motorcycle", geometry, distanceMeters, durationSeconds: distanceMeters / 15, instructions } as ProviderCandidate;
}

function setUp(answers: (request: ProviderRouteRequest) => readonly ProviderCandidate[]) {
  const requests: ProviderRouteRequest[] = [];
  const geometry = createMemoryGeometryStore();
  const ways = createWaysOff({
    rides: { loadRide: vi.fn(async () => ({ ok: true as const, document })) } as never, geometry,
    provider: { beginAttempt: vi.fn(), candidates: async (request) => { requests.push(request); return { candidates: answers(request) }; } },
    now: () => "2026-12-24T12:30:00.000Z",
  });
  const find = (ask: WayOffAsk, route = ROUTE) => ways.find({ navigation: navigation(at(0, 5)), route, ask, signal: new AbortController().signal });
  return { ways, geometry, requests, find };
}

/** Home from the ridge: on along it to Cut Road, down that, and along Home Road. */
const HOME_AT = 25_000;
const homeFrom = ({ origin }: ProviderRouteRequest) => [answer([[(origin.lon + 77) / KM_LON, 20], [8, 20], [8, 0], [0, 0]], ["Ridge Road", "Cut Road", "Home Road"])];

describe("an early way home", () => {
  it("leaves at a named junction still ahead, and says what it saves", async () => {
    const { find, requests } = setUp(homeFrom);
    const way = (await find({ kind: "home", atMeters: HOME_AT }))!;
    expect(way).toMatchObject({ kind: "home", road: "Cut Road", meetMeters: null, closureChecked: false });
    // Cut Road is 28 km into the ride; the way starts just before it, so the turn is announced.
    expect(way.leaveMeters).toBeGreaterThan(27_800);
    expect(way.leaveMeters).toBeLessThan(28_000);
    // 28 km are left instead of 52.
    expect(way.addedSeconds).toBeCloseTo(-24_000 / 15, -1);
    expect(haversine(requests[0]!.destination, at(0, 0))).toBeLessThan(1);
    expect(requests[0]!.stops).toEqual([]);
  });

  it("is looked for along a whole ride before it is ridden, past a place nobody answers for", async () => {
    let asked = 0;
    const { ways, requests } = setUp(({ origin }) => {
      asked += 1;
      if (asked === 1) throw new Error("unreachable");
      return [answer([[0, (origin.lat - 40.4) / KM_LAT], [0, 20], [8, 20], [8, 0], [0, 0]], ["North Road", "Ridge Road", "Cut Road", "Home Road"])];
    });
    const found: string[] = [];
    // A recording has a line and no start of its own.
    const recorded = { ...document, intent: { ...document.intent, start: null } };
    await ways.homes({ document: recorded, route: { line: LINE, instructions: INSTRUCTIONS }, found: (way) => found.push(`${way.road} ${Math.round(way.leaveMeters / 1_000)}`), signal: new AbortController().signal });
    expect(requests.length).toBeGreaterThan(3);
    // Asked for from the ride's second place, on North Road; from the two after Cut Road this road is behind.
    expect(found).toEqual(["Cut Road 28"]);
  });

  it("is ridden without asking anybody: the ride as planned to the junction, then home", async () => {
    const { find, ways, geometry, requests } = setUp(homeFrom);
    const way = (await find({ kind: "home", atMeters: HOME_AT }))!;
    const asked = requests.length;
    const plan = await ways.take({ navigation: navigation(at(0, 6)), route: { ...ROUTE, alongMeters: 6_000 }, way });
    expect(plan.status).toBe("planned");
    if (plan.status !== "planned") return;
    expect(requests).toHaveLength(asked);
    expect(plan.route.planningGeneration).toBeGreaterThan(7);
    expect(plan.distanceMeters / 1_000).toBeCloseTo(14 + 8 + 20 + 8, 0);
    expect(plan.instructions!.map(({ roadName }) => roadName)).toEqual(["North Road", "Ridge Road", "Cut Road", "Home Road", undefined]);
    const stored = (await geometry.get(plan.routeGeometryRef))!.payload;
    const line = stored.kind === "line" ? stored.coordinates : [];
    expect(haversine(line[0]!, at(0, 6))).toBeLessThan(5);
    for (const turn of plan.instructions!.slice(1, 4)) {
      const corner = { "Ridge Road": at(0, 20), "Cut Road": at(8, 20), "Home Road": at(8, 0) }[turn.roadName!]!;
      expect(haversine(line[turn.geometryIndex!]!, corner)).toBeLessThan(5);
    }
    expect(plan.instructions!.at(-1)!.geometryIndex).toBe(line.length - 1);
  });

  it("is gone once its junction is too close to act on, and for a rider who left the ride", async () => {
    const { find, ways } = setUp(homeFrom);
    const way = (await find({ kind: "home", atMeters: HOME_AT }))!;
    const near = way.leaveMeters - 150;
    expect(stillAhead(way, near, 30)).toBe(false);
    expect(stillAhead(way, near, 5)).toBe(true);
    const here = pointAlong(LINE, chainage(LINE), near).coordinate;
    expect(await ways.take({ navigation: navigation(here, 30), route: { ...ROUTE, alongMeters: near }, way })).toMatchObject({ status: "unavailable" });
    expect(await ways.take({ navigation: navigation(at(3, 6)), route: { ...ROUTE, alongMeters: 6_000 }, way })).toMatchObject({ status: "unavailable" });
  });

  it("is not taken from an old or poor fix, and says that is why", async () => {
    const { find, ways } = setUp(homeFrom);
    const way = (await find({ kind: "home", atMeters: HOME_AT }))!;
    const now = navigation(at(0, 6));
    for (const quality of ["fresh-poor", "stale"] as const) {
      expect(await ways.take({ navigation: { ...now, position: { ...now.position, quality } }, route: { ...ROUTE, alongMeters: 6_000 }, way })).toEqual({ status: "unavailable", reason: "gps" });
    }
  });

  it("is never a turn round on the spot: with the road behind shut off, the next junction ahead is found", async () => {
    const { find, requests } = setUp((request) => (request.avoidPolygons.length === 0
      ? [answer([[5, 20], [0, 20], [0, 0]], ["Ridge Road", "North Road"])]
      : homeFrom(request)));
    const way = (await find({ kind: "home", atMeters: HOME_AT }))!;
    expect(way).toMatchObject({ road: "Cut Road" });
    expect(requests).toHaveLength(2);
    // The spot kept clear is on the ride, behind where the way was asked from.
    expect(haversine(requests[1]!.avoidPolygons[0]![0]!, at(4.75, 20))).toBeLessThan(60);
    const only = setUp(() => [answer([[5, 20], [0, 20], [0, 0]], ["Ridge Road", "North Road"])]);
    expect(await only.find({ kind: "home", atMeters: HOME_AT })).toBeNull();
    expect(only.requests).toHaveLength(3);
  });

  it("is not offered when it saves little, or when it is the ride itself", async () => {
    // The ride's own way home, and one that leaves it on the last side.
    expect(await setUp(() => [answer([[20, 5], [20, 0], [0, 0]], ["South Road", "Home Road"])]).find({ kind: "home", atMeters: 55_000 })).toBeNull();
    expect(await setUp(() => [answer([[20, 5], [20, 3], [0, 3], [0, 0]], ["South Road", "Cut Road", "North Road"])]).find({ kind: "home", atMeters: 55_000 })).toBeNull();
    expect(await setUp(() => []).find({ kind: "home", atMeters: HOME_AT })).toBeNull();
  });

  it("is asked about at a few places on the rest of the ride, not near its end, and never on a ride to somewhere else", async () => {
    expect(homeAsks(ROUTE, 5_000).map((ask) => ask.kind === "home" && Math.round(ask.atMeters / 1_000))).toEqual([13, 24, 39, 54]);
    expect(homeAsks(ROUTE, 60_000)).toEqual([]);
    const { find, requests } = setUp(homeFrom);
    const instructions = [...INSTRUCTIONS.slice(0, 2), { ...INSTRUCTIONS.at(-1)!, geometryIndex: 159 }];
    expect(await find({ kind: "home", atMeters: HOME_AT }, { ...ROUTE, line: LINE.slice(0, 160), instructions })).toBeNull();
    expect(requests).toHaveLength(0);
  });
});

describe("a way around a stretch ahead", () => {
  const SHUT: WayOffAsk = { kind: "around", fromMeters: 30_000, toMeters: 31_000, avoid: [[at(10.4, 19.9), at(10.6, 19.9), at(10.6, 20.1), at(10.4, 20.1), at(10.4, 19.9)]] };
  const aroundIt = ({ origin, destination }: ProviderRouteRequest) => {
    const [from, to] = [(origin.lon + 77) / KM_LON, (destination.lon + 77) / KM_LON];
    return [answer([[from, 20], [9.5, 20], [9.5, 18], [11.5, 18], [11.5, 20], [to, 20]], ["Ridge Road", "Down Lane", "Low Road", "Up Lane", "Ridge Road"])];
  };

  it("leaves before it, comes back after it and keeps the rest of the ride", async () => {
    const { find, ways, requests } = setUp(aroundIt);
    const way = (await find(SHUT))!;
    expect(requests[0]!.avoidPolygons).toHaveLength(1);
    expect(way).toMatchObject({ kind: "around", road: "Down Lane" });
    expect(way.leaveMeters).toBeLessThan(30_000);
    expect(way.meetMeters!).toBeGreaterThan(31_000);
    expect(way.addedMeters / 1_000).toBeCloseTo(4, 0);
    const plan = await ways.take({ navigation: navigation(at(0, 6)), route: { ...ROUTE, alongMeters: 6_000 }, way });
    if (plan.status !== "planned") throw new Error("not planned");
    expect(plan.distanceMeters / 1_000).toBeCloseTo(74 + 4, 0);
    expect(plan.instructions!.map(({ roadName }) => roadName)).toEqual(["North Road", "Ridge Road", "Down Lane", "Low Road", "Up Lane", "Ridge Road", "South Road", "Home Road", undefined]);
  });

  it("tries from further out when the first answer turns back on itself, then says there is none", async () => {
    const turningBack = () => [answer([[8.8, 20], [9.5, 20], [8.8, 20]], ["Ridge Road", "Ridge Road"])];
    const { find, requests } = setUp(turningBack);
    expect(await find(SHUT)).toBeNull();
    expect(requests).toHaveLength(2);
  });

  it("is not looked for once the rider is at it", async () => {
    const { find, requests } = setUp(aroundIt);
    expect(await find(SHUT, { ...ROUTE, alongMeters: 29_950 })).toBeNull();
    expect(requests).toHaveLength(0);
  });

  it("says which of the rider's stops and kept roads it leaves out, and only those still to come", async () => {
    const stop = (id: string, label: string, coordinate: Coordinate) => ({ id: id as never, kind: "stop" as const, label, coordinate, provenance: start.provenance });
    const intent = { ...document.intent, stops: [stop("s1", "Wawa", at(10.8, 20)), stop("s2", "Diner", at(20, 10)), stop("s3", "Coffee", at(10.2, 20))],
      roadSpans: [{ id: "span" as never, mode: "must" as const, direction: "forward" as const, label: "Ridge Rd", geometryRef: "g" as never, anchorRefs: [at(9.8, 20), at(14, 20)] }] };
    const ways = createWaysOff({ rides: { loadRide: vi.fn(async () => ({ ok: true as const, document: { ...document, intent } })) } as never, geometry: createMemoryGeometryStore(),
      provider: { beginAttempt: vi.fn(), candidates: async (request) => ({ candidates: aroundIt(request) }) } });
    const way = await ways.find({ navigation: { ...navigation(at(0, 5)), remainingStopIds: ["s1", "s2"] as never }, route: ROUTE, ask: SHUT, signal: new AbortController().signal });
    expect(way!.skips).toEqual(["Wawa", "Ridge Rd"]);
  });

  it("is not joined to a road beside the ride's own", async () => {
    // Fifteen metres off all the way: a frontage road, with no way onto it.
    const beside = (request: ProviderRouteRequest) => aroundIt(request).map((found) => ({ ...found, geometry: found.geometry.map(({ lon, lat }) => ({ lon, lat: lat + 0.015 * KM_LAT })) }));
    expect(await setUp(beside).find(SHUT)).toBeNull();
  });

  it("keeps the gravel it was measured to have, on a ride nobody measured", async () => {
    const { find, ways } = setUp(aroundIt);
    const way = (await find(SHUT))!;
    const plan = await ways.take({ navigation: navigation(at(0, 6)), route: { ...ROUTE, alongMeters: 6_000 }, way: { ...way, leg: { ...way.leg, surfaceRuns: [{ from: 0, to: 3_000, kind: "gravel" }] } } });
    if (plan.status !== "planned") throw new Error("not planned");
    expect(plan.surfaceRuns!.filter(({ kind }) => kind === "gravel").reduce((sum, { from, to }) => sum + to - from, 0)).toBeCloseTo(3_000, -2);
    expect(plan.surfaceRuns!.some(({ kind }) => kind === "paved")).toBe(false);
  });

  it("tells no such road from nobody answering", async () => {
    const failing = (code: string) => setUp(() => { throw Object.assign(new Error(code), { code }); }).find(SHUT);
    expect(await failing("no-route")).toBeNull();
    expect(await failing("constraint-conflict")).toBeNull();
    await expect(failing("provider-unavailable")).rejects.toThrow("provider-unavailable");
  });
});

describe("the next stretch off pavement", () => {
  const run = (from: number, to: number, kind: "paved" | "gravel" | "dirt" | "unknown") => ({ from, to, kind });

  it("is one stretch over a short piece of pavement, and never made of roads nobody measured", () => {
    const runs = [run(0, 3_000, "paved"), run(3_000, 5_000, "gravel"), run(5_000, 5_300, "paved"), run(5_300, 6_000, "dirt"), run(6_000, 30_000, "unknown"), run(30_000, 32_000, "gravel")];
    expect(unpavedAhead(runs, 0)).toEqual({ fromMeters: 3_000, toMeters: 6_000 });
    // On it there is nothing left to go around; past it the next one is still too far to be news.
    expect(unpavedAhead(runs, 4_000)).toBeNull();
    expect(unpavedAhead(runs, 7_000)).toBeNull();
    expect(unpavedAhead(runs, 20_000)).toEqual({ fromMeters: 30_000, toMeters: 32_000 });
    expect(unpavedAhead([run(0, 9_000, "unknown")], 0)).toBeNull();
    expect(unpavedAhead([run(2_000, 2_200, "gravel"), run(8_000, 9_000, "gravel")], 0)).toEqual({ fromMeters: 8_000, toMeters: 9_000 });
  });

  it("is stayed off all along it, with few enough spots for the router", () => {
    const spots = spotsAlong(LINE, { fromMeters: 2_000, toMeters: 18_000 });
    expect(spots).toHaveLength(12);
    for (const spot of spots) expect(spot[0]!.lon).toBeLessThan(-77);
    expect(spotsAlong(LINE, { fromMeters: 2_000, toMeters: 2_450 })).toHaveLength(2);
  });
});
