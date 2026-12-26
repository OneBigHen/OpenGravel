import type { Coordinate } from "@/domain/ride/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMemoryGeometryStore } from "@/application/geometry/memory-geometry-store";
import { markRoad } from "@/application/persistence/marked-road-repository";
import type { ProviderRouteRequest } from "@/application/planner/route-provider";
import { keptLoss } from "@/application/planner/keep-stretch";
import { createGuidedReroutePlanner, TURN_BACK_CHECK } from "@/application/ride-session/guided-reroute";
import { chainage, metersToPlannedLine, nearestAlong, pointAlong } from "@/application/ride-session/rejoin-splice";
import { nextStopAhead } from "@/application/ride-session/ride-stops";
import type { RouteInstruction } from "@/domain/route/types";
import { createRideDocument } from "@/domain/ride/create";
import { asGeometryRef, type PointId, type RoadSpanId } from "@/domain/ride/ids";
import type { SessionNavigationState } from "@/domain/ride-session/navigation";

import { createFakeConnectorProvider } from "../../ride-sim/fake-connector-provider";

const base = createRideDocument({ now: "2026-09-25T12:00:00.000Z" });
const document = {
  ...base,
  intent: {
    ...base.intent,
    shape: "destination" as const,
    start: { id: "pt_start" as PointId, kind: "start" as const, coordinate: { lon: -75.4, lat: 40.1 }, provenance: { type: "map" as const, selectedAt: "2026-09-25T12:00:00.000Z" } },
    finish: { id: "pt_finish" as PointId, kind: "finish" as const, coordinate: { lon: -75.7, lat: 40.9 }, provenance: { type: "map" as const, selectedAt: "2026-09-25T12:00:00.000Z" } },
  },
};

function navigation(overrides: Partial<SessionNavigationState> = {}): SessionNavigationState {
  return {
    sessionId: "sess_reroute" as SessionNavigationState["sessionId"], activity: "guided", resumeActivity: null,
    startedAt: "2026-09-25T12:00:00.000Z", endedAt: null, endReason: null,
    plan: { rideId: document.rideId, rideRevision: document.revision, route: { planningGeneration: 7, routeId: "route_old" as never } },
    recordingId: null, aheadGuidanceSuspended: false, instruction: null, offRouteState: "off-route",
    nextStopId: null, completedStopIds: [], remainingStopIds: [],
    position: { coordinate: { lon: -75.5, lat: 40.4 }, observedAt: "2026-09-25T12:30:00.000Z", ageMs: 0,
      accuracyMeters: 6, headingDegrees: 0, speedMps: 20, quality: "fresh-good" },
    ...overrides,
  };
}

function provider() {
  const requests: ProviderRouteRequest[] = [];
  return {
    requests,
    beginAttempt: vi.fn(),
    candidates: vi.fn(async (request: ProviderRouteRequest) => {
      requests.push(request);
      return { candidates: [
        { providerId: "api", profile: "motorcycle", geometry: [{ lon: -75.5, lat: 40.4 }, { lon: -75.7, lat: 40.9 }], distanceMeters: 60_000, durationSeconds: 3_600, providerMetadata: { candidateId: "route_new", bestRide: true } },
      ] };
    }),
  };
}

describe("createGuidedReroutePlanner", () => {
  it("plans from the rider's position to the finish and outranks the current binding", async () => {
    const geometry = createMemoryGeometryStore();
    const port = provider();
    const planner = createGuidedReroutePlanner({
      rides: { loadRide: vi.fn(async () => ({ ok: true as const, document })) } as never,
      geometry, provider: port,
    });
    const result = await planner.plan({ navigation: navigation(), signal: new AbortController().signal });

    expect(port.requests[0]).toMatchObject({ origin: { lon: -75.5, lat: 40.4 }, destination: { lon: -75.7, lat: 40.9 }, stops: [] });
    expect(result).toMatchObject({ status: "planned", route: { planningGeneration: 8, routeId: "route_new" }, distanceMeters: 60_000 });
    if (result.status === "planned") expect(await geometry.get(result.routeGeometryRef)).not.toBeNull();
  });

  it("routes through a chosen detour before the finish", async () => {
    const port = provider();
    const planner = createGuidedReroutePlanner({
      rides: { loadRide: vi.fn(async () => ({ ok: true as const, document })) } as never,
      geometry: createMemoryGeometryStore(), provider: port,
    });
    await planner.plan({
      navigation: navigation(),
      detour: { coordinate: { lon: -75.55, lat: 40.5 }, label: "Sunoco" },
      signal: new AbortController().signal,
    });
    expect(port.requests[0]?.stops).toEqual([{ lon: -75.55, lat: 40.5 }]);
  });

  it("leaves the way a moving rider is heading, and any way when they are stopped", async () => {
    const port = provider();
    const planner = createGuidedReroutePlanner({
      rides: { loadRide: vi.fn(async () => ({ ok: true as const, document })) } as never,
      geometry: createMemoryGeometryStore(), provider: port,
    });
    const moving = navigation({ position: { ...navigation().position, headingDegrees: -90, speedMps: 15 } });
    await planner.plan({ navigation: moving, signal: new AbortController().signal });
    expect(port.requests[0]?.originHeadingDegrees).toBe(270);
    const stopped = navigation({ position: { ...navigation().position, headingDegrees: 90, speedMps: 0.5 } });
    await planner.plan({ navigation: stopped, signal: new AbortController().signal });
    expect(port.requests[1]).not.toHaveProperty("originHeadingDegrees");
  });

  it("does not plan without a good fix or outside guidance", async () => {
    const port = provider();
    const planner = createGuidedReroutePlanner({
      rides: { loadRide: vi.fn(async () => ({ ok: true as const, document })) } as never,
      geometry: createMemoryGeometryStore(), provider: port,
    });
    const weak = navigation({ position: { ...navigation().position, quality: "fresh-poor" } });
    expect(await planner.plan({ navigation: weak, signal: new AbortController().signal })).toEqual({ status: "unavailable", reason: "gps" });
    expect(await planner.plan({ navigation: navigation({ activity: "free" }), signal: new AbortController().signal })).toEqual({ status: "unavailable", reason: "not-guided" });
    expect(port.candidates).not.toHaveBeenCalled();
  });
});

describe("createGuidedReroutePlanner: a road the rider never wants", () => {
  afterEach(() => window.localStorage.clear());
  const road: Coordinate[] = Array.from({ length: 41 }, (_, index) => ({ lon: -75.6, lat: 40.5 + index * 0.001 }));
  const plan = async (first: "answered" | "no route" | "an error") => {
    markRoad("never", "River Rd", road);
    const port = provider();
    const answer = port.candidates.getMockImplementation()!;
    port.candidates.mockImplementation(async (request) => {
      const result = await answer(request);
      if (port.requests.length > 1 || first === "answered") return result;
      if (first === "an error") throw new Error("No eligible route");
      return { candidates: [] };
    });
    const planner = createGuidedReroutePlanner({ rides: { loadRide: vi.fn(async () => ({ ok: true as const, document })) } as never, geometry: createMemoryGeometryStore(), provider: port });
    return { requests: port.requests, status: (await planner.plan({ navigation: navigation(), signal: new AbortController().signal })).status };
  };

  it("keeps the way back off it", async () => {
    const { requests, status } = await plan("answered");
    expect(status).toBe("planned");
    expect(requests).toHaveLength(1);
    expect(requests[0]!.avoidPolygons.length).toBeGreaterThan(5);
  });
  it.each(["no route", "an error"] as const)("never leaves the rider with no way back because of it, after %s", async (first) => {
    const { requests, status } = await plan(first);
    expect(status).toBe("planned");
    expect(requests).toHaveLength(2);
    expect(requests[1]!.avoidPolygons).toEqual([]);
  });
});

describe("createGuidedReroutePlanner: a road the rider keeps", () => {
  const line: Coordinate[] = Array.from({ length: 101 }, (_, index) => ({ lon: -75.5 - index * 0.002, lat: 40.4 + index * 0.005 }));
  const kept = { id: "span_kept" as RoadSpanId, mode: "must" as const, direction: "forward" as const, geometryRef: asGeometryRef("geo_kept"), anchorRefs: [line[40]!, line[50]!], label: "Hollow Rd" };
  const plan = async (first: "answered" | "no route" | "an error", aheadLine: readonly Coordinate[] | null = line) => {
    const port = provider();
    const answer = port.candidates.getMockImplementation()!;
    port.candidates.mockImplementation(async (request) => {
      const result = await answer(request);
      if (port.requests.length > 1 || first === "answered") return result;
      if (first === "an error") throw new Error("No eligible route");
      return { candidates: [] };
    });
    const planner = createGuidedReroutePlanner({
      rides: { loadRide: vi.fn(async () => ({ ok: true as const, document: { ...document, intent: { ...document.intent, roadSpans: [kept] } } })) } as never,
      geometry: createMemoryGeometryStore(), provider: port,
    });
    const result = await planner.plan({ navigation: navigation(), ...(aheadLine === null ? {} : { aheadLine }), signal: new AbortController().signal });
    return { requests: port.requests, status: result.status };
  };
  const goesThrough = (request: ProviderRouteRequest | undefined) => [...request!.stops, ...request!.shaping].some(({ lon, lat }) => lon === line[40]!.lon && lat === line[40]!.lat);

  it("asks once for the way back through it when that works", async () => {
    const { requests, status } = await plan("answered");
    expect(status).toBe("planned");
    expect(requests).toHaveLength(1);
    expect(goesThrough(requests[0])).toBe(true);
    expect(requests[0]!.roadSpans).toEqual([]);
  });

  it.each(["no route", "an error"] as const)("still finds a way back, without it, after %s", async (first) => {
    const { requests, status } = await plan(first);
    expect(status).toBe("planned");
    expect(requests).toHaveLength(2);
    expect(goesThrough(requests[1])).toBe(false);
  });

  it("still finds a way back when neither the line ahead nor the kept road's own line is on the phone", async () => {
    const { requests, status } = await plan("answered", null);
    expect(status).toBe("planned");
    expect(requests[0]!.roadSpans).toEqual([]);
  });
});

describe("createGuidedReroutePlanner: what the way back costs of a kept road", () => {
  const line: Coordinate[] = Array.from({ length: 101 }, (_, index) => ({ lon: -75.5, lat: 40.4 + index * 0.001 }));
  const around = (from: number, to: number): Coordinate[] => line.map((point, index) => (index > from && index < to ? { ...point, lon: point.lon + 0.03 } : point));
  const told = async (now: readonly Coordinate[], { ahead = line, stored = true }: { readonly ahead?: readonly Coordinate[]; readonly stored?: boolean } = {}) => {
    const geometry = createMemoryGeometryStore();
    const { geometryRef } = await geometry.put({ kind: "line", coordinates: line.slice(40, 61) }, { kind: "route", now: "2026-09-25T12:00:00.000Z" });
    const span = { id: "span_kept" as RoadSpanId, mode: "must" as const, direction: "forward" as const, geometryRef: stored ? geometryRef : asGeometryRef("geo_gone"), anchorRefs: [line[40]!, line[60]!], label: "Hollow Rd" };
    const planner = createGuidedReroutePlanner({
      rides: { loadRide: vi.fn(async () => ({ ok: true as const, document: { ...document, intent: { ...document.intent, roadSpans: [span] } } })) } as never, geometry,
      provider: { beginAttempt: vi.fn(), candidates: vi.fn(async () => ({ candidates: [{ providerId: "api", profile: "motorcycle", geometry: now, distanceMeters: 11_000, durationSeconds: 900 }] })) },
    });
    const result = await planner.plan({ navigation: navigation(), aheadLine: ahead, signal: new AbortController().signal });
    return result.status === "planned" ? result.keptRoad ?? null : result.status;
  };

  it("says when all of it is gone, or part of it, by its name", async () => {
    expect(await told(around(30, 70))).toEqual({ name: "Hollow Rd", loss: "all" });
    expect(await told(around(30, 52))).toEqual({ name: "Hollow Rd", loss: "part" });
  });

  it("says nothing when the new way still rides it", async () => {
    expect(await told(line)).toBeNull();
    expect(await told(around(5, 30))).toBeNull();
  });

  it("says nothing of a road already ridden, or one it cannot compare", async () => {
    expect(await told(around(30, 95), { ahead: line.slice(61) })).toBeNull();
    expect(await told(around(30, 70), { stored: false })).toBeNull();
  });
});

describe("keptLoss: held against what was left of the road, the way it is kept", () => {
  const span = { direction: "forward" as const };
  const north = (from: number, to: number, lon = -75.5): Coordinate[] => Array.from({ length: Math.abs(to - from) + 1 }, (_, index) => ({ lon, lat: 40.4 + (from + Math.sign(to - from) * index) * 0.001 }));

  it("says nothing when only the way back over a road already ridden changes", () => {
    expect(keptLoss(span, north(40, 60), north(80, 20), [...north(80, 70), ...north(70, 20, -75.45)])).toBeNull();
  });

  it("says when the last miles of a long road are dropped, few as they are next to all of it", () => {
    const long = north(0, 200);
    expect(keptLoss(span, long, north(177, 230), [...north(177, 178), ...north(178, 230, -75.45)])).toBe("all");
    expect(keptLoss(span, long, north(100, 230), [...north(100, 190), ...north(190, 230, -75.45)])).toBe("part");
  });

  it("does not take the road ridden backwards for the road kept", () => {
    expect(keptLoss(span, north(40, 60), north(20, 80), [...north(20, 80, -75.45), ...north(80, 30)])).toBe("all");
    // Kept either way round, it still is.
    expect(keptLoss({ direction: "either" }, north(40, 60), north(20, 80), [...north(20, 80, -75.45), ...north(80, 30)])).toBeNull();
  });
});

describe("metersToPlannedLine", () => {
  it("says how soon the rider is on their ride, not where the plans join", () => {
    const at = (east: number, north: number): Coordinate => ({ lon: -75 + east / 85_000, lat: 40 + north / 111_195 });
    const line = [at(0, 0), at(3_000, 0)];
    // Round a block for 300 m, then 2 km along the ride to the join point.
    const geometry = [at(400, 100), at(200, 100), at(200, 0), at(1_000, 0), at(2_200, 0), at(3_000, 0)];
    expect(metersToPlannedLine({ geometry, joinIndex: 4 }, line)).toBeCloseTo(300, -1);
  });
});

describe("createGuidedReroutePlanner: rejoin the planned line (RM-6)", () => {
  const LAT = 40.5;
  const lonPerMeter = 1 / (111_320 * Math.cos((LAT * Math.PI) / 180));
  const latPerMeter = 1 / 111_320;
  // 20 km east, a vertex every 250 m, one turn onto a second road at 5 km.
  const line = Array.from({ length: 81 }, (_, index) => ({ lon: -77 + index * 250 * lonPerMeter, lat: LAT }));
  const chain = chainage(line);
  const leg = (from: number, to: number) => ({ distanceMeters: chain[to]! - chain[from]!, durationSeconds: (chain[to]! - chain[from]!) / 15 });
  const instructions: RouteInstruction[] = [
    { text: "Head east on Ridge Road", type: "depart", roadName: "Ridge Road", geometryIndex: 0, ...leg(0, 20) },
    { text: "Continue onto Hollow Road", type: "turn", maneuver: "slight-left", roadName: "Hollow Road", geometryIndex: 20, ...leg(20, 80) },
    { text: "Arrive", type: "finish", geometryIndex: 80, distanceMeters: 0, durationSeconds: 0 },
  ];
  const ride = {
    ...document,
    intent: {
      ...document.intent,
      start: { ...document.intent.start!, coordinate: line[0]! },
      finish: { ...document.intent.finish!, coordinate: line[80]! },
    },
  };
  const rider = (along: number) => {
    const point = pointAlong(line, chain, along).coordinate;
    return navigation({ position: { ...navigation().position, coordinate: { lon: point.lon, lat: point.lat - 400 * latPerMeter }, headingDegrees: 90, speedMps: 15 } });
  };
  const plannerWith = (port: ReturnType<typeof createFakeConnectorProvider>, geometry = createMemoryGeometryStore()) =>
    createGuidedReroutePlanner({ rides: { loadRide: vi.fn(async () => ({ ok: true as const, document: ride })) } as never, geometry, provider: port });

  it("routes only the way back, in at most three calls on the ride's profile, and keeps the rest exactly", async () => {
    const port = createFakeConnectorProvider({ line, instructions });
    const geometry = createMemoryGeometryStore();
    const result = await plannerWith(port, geometry).plan({
      navigation: rider(9_000),
      route: { line, alongMeters: 8_800, instructions },
      signal: new AbortController().signal,
    });
    expect(port.requests.length).toBeLessThanOrEqual(3);
    expect(port.requests.every((request) => request.originHeadingDegrees === 90 && request.stops.length === 0)).toBe(true);
    expect(new Set(port.requests.map((request) => request.profile)).size).toBe(1);
    expect(result.status).toBe("planned");
    if (result.status !== "planned") return;
    expect(result.rejoin).toMatchObject({ routerCalls: port.requests.length, closureChecked: false });
    expect(result.rejoin!.backOnRideMeters).toBeGreaterThan(0);
    expect(result.rejoin!.backOnRideMeters).toBeLessThanOrEqual(result.rejoin!.connectorMeters);
    const stored = await geometry.get(result.routeGeometryRef);
    const spliced = stored?.payload.kind === "line" ? stored.payload.coordinates : [];
    // The earliest target, 0.8 km beyond the rider's nearest point (9 km): the tail is the planned line from there.
    const joinAt = spliced.length - 1 - (line.length - 40);
    expect(Math.round(nearestAlong(line, chain, spliced[joinAt]!))).toBe(9_800);
    expect(spliced.slice(joinAt + 1)).toEqual(line.slice(40));
    expect(result.instructions?.at(-1)).toMatchObject({ type: "finish", geometryIndex: spliced.length - 1 });
  });

  it("keeps the time the ride's page promised: a detour moves the arrival by the detour alone", async () => {
    const plan = (durationSeconds?: number) => plannerWith(createFakeConnectorProvider({ line, instructions })).plan({
      navigation: rider(9_000),
      route: { line, alongMeters: 8_800, instructions, ...(durationSeconds === undefined ? {} : { durationSeconds }) },
      signal: new AbortController().signal,
    });
    const [routers, promised] = [await plan(), await plan(1_000)];
    if (routers.status !== "planned" || promised.status !== "planned") throw new Error("no way back");
    const connector = routers.durationSeconds! - 10_200 / 15;
    // The turns add up to 20 km at 15 m/s, 1,333 s; the page said 1,000 s, and 10.2 of the 20 km are left at the join.
    expect(promised.durationSeconds! - connector).toBeCloseTo(510, -1);
    expect(promised.instructions!.reduce((sum, turn) => sum + turn.durationSeconds, 0)).toBeCloseTo(promised.durationSeconds!, 3);
  });

  it("falls back to one full replan when the way back costs more than a quarter of the time left", async () => {
    const port = createFakeConnectorProvider({ line, instructions, extraSeconds: 3_600 });
    const result = await plannerWith(port).plan({
      navigation: rider(9_000),
      route: { line, alongMeters: 8_800, instructions },
      signal: new AbortController().signal,
    });
    expect(result.status).toBe("planned");
    if (result.status !== "planned") return;
    expect(result.rejoin).toBeUndefined();
    expect(port.requests.at(-1)?.destination).toEqual(line[80]);
  });

  it("near the finish, a way back that only replaces planned riding still rejoins (the gate counts added time)", async () => {
    // 2 km left: the way back to 0.8 km ahead is ~40% of the time left, but adds almost none of it.
    const port = createFakeConnectorProvider({ line, instructions, speedMps: 15 });
    const result = await plannerWith(port).plan({
      navigation: rider(18_000),
      route: { line, alongMeters: 17_900, instructions },
      signal: new AbortController().signal,
    });
    expect(result.status).toBe("planned");
    if (result.status !== "planned") return;
    expect(result.rejoin).toBeDefined();
    expect(port.requests).toHaveLength(1);
  });

  it("starts the targets at 3 km after the rider rode away from two reroutes in a row", async () => {
    const port = createFakeConnectorProvider({ line, instructions });
    const planner = plannerWith(port);
    let generation = 7;
    const firstTargets: number[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const before = port.requests.length;
      const result = await planner.plan({
        navigation: { ...rider(9_000), plan: { ...rider(9_000).plan, route: { planningGeneration: generation, routeId: "route_x" as never } } },
        route: { line, alongMeters: 8_800, instructions },
        signal: new AbortController().signal,
      });
      if (result.status === "planned") generation = result.route.planningGeneration;
      firstTargets.push(Math.round(nearestAlong(line, chain, port.requests[before]!.destination)));
    }
    expect(firstTargets).toEqual([9_800, 9_800, 12_000]);
  });
});

describe("createGuidedReroutePlanner: add a stop and keep the ride", () => {
  const LAT = 40.5;
  const lonPerMeter = 1 / (111_320 * Math.cos((LAT * Math.PI) / 180));
  const latPerMeter = 1 / 111_320;
  // 40 km east, a vertex every 250 m, turns at 5 km and 30 km.
  const line = Array.from({ length: 161 }, (_, index) => ({ lon: -77 + index * 250 * lonPerMeter, lat: LAT }));
  const chain = chainage(line);
  const leg = (from: number, to: number) => ({ distanceMeters: chain[to]! - chain[from]!, durationSeconds: (chain[to]! - chain[from]!) / 15 });
  const instructions: RouteInstruction[] = [
    { text: "Head east on Ridge Road", type: "depart", roadName: "Ridge Road", geometryIndex: 0, ...leg(0, 20) },
    { text: "Bear left onto Hollow Road", type: "turn", maneuver: "slight-left", roadName: "Hollow Road", geometryIndex: 20, ...leg(20, 120) },
    { text: "Turn right onto Mill Road", type: "turn", maneuver: "right", roadName: "Mill Road", geometryIndex: 120, ...leg(120, 160) },
    { text: "Arrive", type: "finish", geometryIndex: 160, distanceMeters: 0, durationSeconds: 0 },
  ];
  const at = (along: number, northMeters = 0) => {
    const point = pointAlong(line, chain, along).coordinate;
    return { lon: point.lon, lat: point.lat + northMeters * latPerMeter };
  };
  // Checkpoints every 10 km, as a library ride has them.
  const stops = [10_000, 20_000, 32_000].map((along, index) => ({
    id: `stop_${index}` as never, kind: "stop" as const, coordinate: at(along), provenance: { type: "derived" as const, reason: "checkpoint" },
  }));
  const ride = {
    ...document,
    intent: {
      ...document.intent,
      start: { ...document.intent.start!, coordinate: line[0]! },
      finish: { ...document.intent.finish!, coordinate: line[160]! },
      stops,
    },
  };
  const rider = (along: number, northMeters = 0, overrides: Partial<SessionNavigationState> = {}) => navigation({
    remainingStopIds: stops.map((stop) => stop.id),
    position: { ...navigation().position, coordinate: at(along, northMeters), headingDegrees: 90, speedMps: 15 },
    ...overrides,
  });
  const setup = () => {
    const port = createFakeConnectorProvider({ line, instructions });
    const geometry = createMemoryGeometryStore();
    const planner = createGuidedReroutePlanner({ rides: { loadRide: vi.fn(async () => ({ ok: true as const, document: ride })) } as never, geometry, provider: port });
    return { port, geometry, planner };
  };
  const total = chain.at(-1)!;
  const signal = new AbortController().signal;

  it("keeps the ride to just before the stop and from just after it, so it only grows by the stop", async () => {
    const { port, geometry, planner } = setup();
    const result = await planner.plan({
      navigation: rider(1_000), detour: { coordinate: at(26_000, 300), label: "Wawa" },
      route: { line, alongMeters: 1_000, instructions, durationSeconds: total / 15 }, signal,
    });
    if (result.status !== "planned") throw new Error(result.reason);
    // 39 km were left: the stop 300 m off the road adds about 600 m, not the way there and back.
    expect(result.distanceMeters).toBeGreaterThan(total - 1_000);
    expect(result.distanceMeters).toBeLessThan(total);
    expect(result.stop).toMatchObject({ label: "Wawa", closureChecked: false });
    expect(result.stop!.addedSeconds).toBeLessThan(180);
    // Two short ways there, two back, none longer than a few miles.
    expect(port.requests).toHaveLength(4);
    expect(port.requests.every((request) => request.stops.length === 0)).toBe(true);
    // The line goes through the stop and keeps every planned vertex outside the short ways.
    const bound = await geometry.get(result.routeGeometryRef);
    const coordinates = (bound?.payload as unknown as { coordinates: { lon: number; lat: number }[] }).coordinates;
    const has = (point: { lon: number; lat: number }) => coordinates.some((entry) => entry.lon === point.lon && entry.lat === point.lat);
    expect(has(at(26_000, 300))).toBe(true);
    expect(line.slice(5, 98).every(has)).toBe(true);
    expect(line.slice(112).every(has)).toBe(true);
    // Every turn sits where it was, and the stop says its own name between them.
    const said = result.instructions!.map((instruction) => instruction.text);
    expect(said.indexOf("Bear left onto Hollow Road")).toBeLessThan(said.indexOf("Arrive at Wawa"));
    expect(said.indexOf("Arrive at Wawa")).toBeLessThan(said.indexOf("Turn right onto Mill Road"));
    const where = (text: string) => coordinates[result.instructions!.find((instruction) => instruction.text === text)!.geometryIndex!];
    expect(where("Bear left onto Hollow Road")).toEqual(line[20]);
    expect(where("Turn right onto Mill Road")).toEqual(line[120]);
    expect(where("Arrive at Wawa")).toEqual(at(26_000, 300));
    expect(result.instructions!.reduce((sum, instruction) => sum + instruction.distanceMeters, 0)).toBeCloseTo(result.distanceMeters, 3);
    const indexes = result.instructions!.map((instruction) => instruction.geometryIndex!);
    expect([...indexes].sort((a, b) => a - b)).toEqual(indexes);
  });

  it("a stop just ahead is ridden to from here, and the ride picks up right after it", async () => {
    const { planner } = setup();
    const result = await planner.plan({
      navigation: rider(12_000), detour: { coordinate: at(12_400, 100), label: "Sheetz" },
      route: { line, alongMeters: 12_000, instructions }, signal,
    });
    if (result.status !== "planned") throw new Error(result.reason);
    expect(result.stop).toBeDefined();
    expect(result.distanceMeters).toBeLessThan(total - 12_000 + 500);
  });

  it("a stop beside the finish rides on to the finish itself", async () => {
    const { planner } = setup();
    const result = await planner.plan({
      navigation: rider(33_000, 0, { remainingStopIds: [] }), detour: { coordinate: at(total - 200, 80), label: "Diner" },
      route: { line, alongMeters: 33_000, instructions }, signal,
    });
    if (result.status !== "planned") throw new Error(result.reason);
    expect(result.stop?.label).toBe("Diner");
    expect(result.instructions!.at(-1)?.type).toBe("finish");
    expect(result.distanceMeters).toBeLessThan(total - 33_000 + 500);
  });

  it("without a turn list, the place is asked for where the ride goes by it, not before every checkpoint", async () => {
    const { port, planner } = setup();
    await planner.plan({
      navigation: rider(1_000), detour: { coordinate: at(26_000, 300), label: "Wawa" }, aheadLine: line.slice(4), signal,
    });
    expect(port.requests[0]?.stops).toEqual([stops[0]!.coordinate, stops[1]!.coordinate, at(26_000, 300), stops[2]!.coordinate]);
  });

  it("a missed turn after a planned stop never sends the rider back to it", async () => {
    // Just past it, well past it, and past two: the way back is onto the ride ahead.
    for (const along of [10_300, 13_000, 25_000]) {
      const { port, planner } = setup();
      const result = await planner.plan({
        navigation: rider(along, -400), route: { line, alongMeters: along, instructions }, aheadLine: line.slice(Math.ceil(along / 250)), signal,
      });
      if (result.status !== "planned") throw new Error(result.reason);
      expect(result.rejoin, `at ${along}`).toBeDefined();
      expect(port.requests.flatMap((request) => [...request.stops, request.destination]).every((point) => nearestAlong(line, chain, point) >= along)).toBe(true);
    }
  });

  it("nor does a full replan, when the ride's own turn list is gone", async () => {
    const { port, planner } = setup();
    await planner.plan({ navigation: rider(13_000, -400), aheadLine: line.slice(52), signal });
    expect(port.requests[0]?.stops).toEqual([stops[1]!.coordinate, stops[2]!.coordinate]);
  });

  it("skips a stop added on the way: back to the ride's own road, saying what it saves", async () => {
    const { port, geometry, planner } = setup();
    const added = await planner.plan({
      navigation: rider(1_000), detour: { coordinate: at(26_000, 3_000), label: "Wawa" },
      route: { line, alongMeters: 1_000, instructions, durationSeconds: total / 15 }, signal,
    });
    if (added.status !== "planned") throw new Error(added.reason);
    const bound = ((await geometry.get(added.routeGeometryRef))?.payload as unknown as { coordinates: { lon: number; lat: number }[] }).coordinates;
    const skip = nextStopAhead({ line: bound, alongMeters: 2_000, pending: [], instructions: added.instructions });
    expect(skip).toMatchObject({ label: "Wawa" });
    port.requests.length = 0;
    const result = await planner.plan({
      navigation: rider(3_000), skip: skip!, route: { line: bound, alongMeters: 2_000, instructions: added.instructions!, durationSeconds: added.durationSeconds! }, signal,
    });
    if (result.status !== "planned") throw new Error(result.reason);
    expect(result.skipped).toMatchObject({ label: "Wawa" });
    expect(result.skipped!.savedSeconds).toBeGreaterThan(60);
    expect(result.distanceMeters).toBeLessThan(added.distanceMeters - 2_000 - 1_500);
    expect(result.instructions!.some((instruction) => instruction.text.includes("Wawa"))).toBe(false);
    expect(result.instructions!.at(-1)?.type).toBe("finish");
    // The ride's other stops are still ridden through.
    const kept = ((await geometry.get(result.routeGeometryRef))?.payload as unknown as { coordinates: { lon: number; lat: number }[] }).coordinates;
    for (const stop of stops) {
      const there = pointAlong(kept, chainage(kept), nearestAlong(kept, chainage(kept), stop.coordinate)).coordinate;
      expect(Math.hypot((there.lon - stop.coordinate.lon) / lonPerMeter, (there.lat - stop.coordinate.lat) / latPerMeter), stop.id).toBeLessThan(5);
    }
  });

  it("skips one of the ride's own stops, and keeps the road when that goes by it anyway", async () => {
    const { planner } = setup();
    const result = await planner.plan({
      navigation: rider(8_000), skip: { label: "Lunch", coordinate: stops[0]!.coordinate, stopId: stops[0]!.id, alongMeters: 10_000 },
      route: { line, alongMeters: 8_000, instructions, durationSeconds: total / 15 }, signal,
    });
    if (result.status !== "planned") throw new Error(result.reason);
    expect(result.skipped).toEqual({ label: "Lunch", savedSeconds: 0, closureChecked: true });
    expect(result.distanceMeters).toBeCloseTo(total - 8_000, -1);
    expect(result.instructions!.map((instruction) => instruction.text)).toContain("Turn right onto Mill Road");
  });

  it("skips a stop that is a trip to the side, and never trades the ride's own road for a faster one", async () => {
    // East 15 km, 3 km up a side road to lunch and back, then east again; or a bend of the same road that lunch is on.
    const ridden = async (north: number, eastAtLunch: number) => {
      const corners = [at(0), at(15_000), at(15_000 + eastAtLunch, north), at(15_000 + 2 * eastAtLunch), at(38_000)];
      const path = corners.slice(1).flatMap((to, index) => Array.from({ length: 40 }, (_, step) => {
        const from = corners[index]!, share = step / 40;
        return { lon: from.lon + (to.lon - from.lon) * share, lat: from.lat + (to.lat - from.lat) * share };
      })).concat(corners.at(-1)!);
      const along = chainage(path);
      const turns: RouteInstruction[] = [
        { text: "Head east", type: "depart", roadName: "Ridge Road", geometryIndex: 0, distanceMeters: along.at(-1)!, durationSeconds: along.at(-1)! / 15 },
        { text: "Arrive", type: "finish", geometryIndex: path.length - 1, distanceMeters: 0, durationSeconds: 0 },
      ];
      const lunch = { ...stops[0]!, coordinate: corners[2]!, label: "Lunch" };
      const own = { ...ride, intent: { ...ride.intent, stops: [lunch] } };
      const planner = createGuidedReroutePlanner({
        rides: { loadRide: vi.fn(async () => ({ ok: true as const, document: own })) } as never,
        geometry: createMemoryGeometryStore(), provider: createFakeConnectorProvider({ line: path, instructions: turns, speedMps: 17 }),
      });
      const skip = nextStopAhead({ line: path, alongMeters: 5_000, pending: [lunch] })!;
      const result = await planner.plan({ navigation: rider(5_000, 0, { remainingStopIds: [lunch.id] }), skip, route: { line: path, alongMeters: 5_000, instructions: turns, durationSeconds: along.at(-1)! / 15 }, signal });
      if (result.status !== "planned") throw new Error(result.reason);
      return { ...result, was: along.at(-1)! - 5_000 };
    };
    const side = await ridden(3_000, 0);
    expect(side.skipped!.savedSeconds).toBeGreaterThan(300);
    expect(side.distanceMeters).toBeLessThan(side.was - 5_000);
    const bend = await ridden(1_500, 4_000);
    expect(bend.skipped!.savedSeconds).toBe(0);
    expect(bend.distanceMeters).toBeCloseTo(bend.was, -2);
  });

  it("a stop beside the finish can be skipped, and the ride still ends where it ends", async () => {
    const { geometry, planner } = setup();
    const result = await planner.plan({
      navigation: rider(33_000, 0, { remainingStopIds: [] }), skip: { label: "Diner", coordinate: at(total - 200), alongMeters: total - 200 },
      route: { line, alongMeters: 33_000, instructions, durationSeconds: total / 15 }, signal,
    });
    if (result.status !== "planned") throw new Error(result.reason);
    expect(result.skipped?.label).toBe("Diner");
    const kept = ((await geometry.get(result.routeGeometryRef))?.payload as unknown as { coordinates: { lon: number; lat: number }[] }).coordinates;
    expect(kept.at(-1)).toEqual(line.at(-1));
  });

  it("a checkpoint just ahead is still ridden through, not skipped on the way to the stop", async () => {
    const { port, planner } = setup();
    await planner.plan({
      navigation: rider(9_900), detour: { coordinate: at(10_500, 100), label: "Sheetz" },
      route: { line, alongMeters: 9_900, instructions }, signal,
    });
    const there = port.requests.filter((request) => request.destination.lat !== LAT);
    expect(there.length).toBeGreaterThan(0);
    expect(there.every((request) => nearestAlong(line, chain, request.origin) >= 9_999)).toBe(true);
  });

  it("keeps avoided roads avoided on the way there and back, and says the new road's surface is unknown", async () => {
    const geometry = createMemoryGeometryStore();
    const span = [at(26_000, 50), at(26_000, 150)];
    const stored = await geometry.put({ kind: "line", coordinates: span }, { kind: "route", now: "2026-09-25T12:00:00.000Z" });
    const roadSpan = (mode: "avoid" | "prefer") => ({
      id: `span_${mode}`, mode, direction: "either", anchorRefs: span, geometryRef: stored.geometryRef,
    });
    const withSpans = { ...ride, intent: { ...ride.intent, roadSpans: [roadSpan("avoid"), roadSpan("prefer")] as never } };
    const port = createFakeConnectorProvider({ line, instructions });
    const planner = createGuidedReroutePlanner({ rides: { loadRide: vi.fn(async () => ({ ok: true as const, document: withSpans })) } as never, geometry, provider: port });
    const result = await planner.plan({
      navigation: rider(1_000), detour: { coordinate: at(26_000, 300), label: "Wawa" },
      route: { line, alongMeters: 1_000, instructions, surfaceRuns: [{ from: 0, to: total, kind: "paved" }] }, signal,
    });
    if (result.status !== "planned" || result.stop === undefined) throw new Error("no stop");
    expect(port.requests.every((request) => request.roadSpans?.length === 1 && request.roadSpans[0]?.mode === "avoid")).toBe(true);
    expect(result.surfaceRuns!.map((run) => run.kind)).toEqual(["paved", "unknown", "unknown", "paved"]);
    result.surfaceRuns!.slice(1).forEach((run, index) => expect(run.from).toBeCloseTo(result.surfaceRuns![index]!.to, 0));
  });

  it("never keeps a stretch through a spot to avoid", async () => {
    const { planner, port } = setup();
    const store = createMemoryGeometryStore();
    const ring = [at(15_000, -200), at(15_300, -200), at(15_300, 200), at(15_000, 200), at(15_000, -200)];
    const stored = await store.put({ kind: "polygon", rings: [ring] } as never, { kind: "route", now: "2026-09-25T12:00:00.000Z" });
    const avoiding = { ...ride, intent: { ...ride.intent, avoidAreas: [{ id: "avoid_1", enabled: true, geometryRef: stored.geometryRef, label: "Closed" }] as never } };
    const careful = createGuidedReroutePlanner({ rides: { loadRide: vi.fn(async () => ({ ok: true as const, document: avoiding })) } as never, geometry: store, provider: port });
    const input = {
      navigation: rider(1_000), detour: { coordinate: at(26_000, 300), label: "Wawa" },
      route: { line, alongMeters: 1_000, instructions }, aheadLine: line.slice(4), signal,
    };
    const result = await careful.plan(input);
    expect(result.status === "planned" && result.stop).toBeFalsy();
    expect(port.requests.at(-1)?.avoidPolygons).toHaveLength(1);
    expect((await planner.plan(input)).status === "planned").toBe(true);
  });

  it("turns back out of a closed spot only where the router allows riding that road back", async () => {
    const store = createMemoryGeometryStore();
    const ring = [at(14_800, -200), at(15_300, -200), at(15_300, 200), at(14_800, 200), at(14_800, -200)];
    const stored = await store.put({ kind: "polygon", rings: [ring] } as never, { kind: "route", now: "2026-09-25T12:00:00.000Z" });
    const avoiding = { ...ride, intent: { ...ride.intent, stops: [], avoidAreas: [{ id: "avoid_1", enabled: true, geometryRef: stored.geometryRef, label: "Closed" }] as never } };
    const from = async (oneWayExtraMeters: number) => {
      const port = createFakeConnectorProvider({ line, instructions, oneWayExtraMeters });
      const result = await createGuidedReroutePlanner({ rides: { loadRide: vi.fn(async () => ({ ok: true as const, document: avoiding })) } as never, geometry: store, provider: port }).plan({
        navigation: rider(15_000, 0, { remainingStopIds: [] }), route: { line, alongMeters: 15_000, instructions }, reason: "report", signal,
      });
      return { port, result };
    };
    const twoWay = await from(0);
    expect(twoWay.result).toMatchObject({ status: "planned", rejoin: expect.anything() });
    const check = twoWay.port.requests.find((request) => request.requestId.endsWith(TURN_BACK_CHECK))!;
    expect(check.origin).toEqual(at(15_000));
    expect(check.avoidPolygons).toEqual([]);
    // Round a block of 3 km to get back 200 m: the road may not be ridden backwards.
    const oneWay = await from(3_000);
    expect(oneWay.result.status === "planned" && oneWay.result.rejoin).toBeFalsy();
  });

  it("a full replan names the stop too, so the next missed turn still goes there", async () => {
    const wawa = at(26_000, 300);
    const answer = {
      providerId: "api", profile: "motorcycle", geometry: [at(1_000), wawa, line[160]!], distanceMeters: 40_000, durationSeconds: 3_000,
      instructions: [
        { text: "Head out", type: "depart", geometryIndex: 0, distanceMeters: 25_000, durationSeconds: 1_600 },
        { text: "Waypoint 3", type: "via", geometryIndex: 1, distanceMeters: 15_000, durationSeconds: 1_400 },
        { text: "Arrive", type: "finish", geometryIndex: 2, distanceMeters: 0, durationSeconds: 0 },
      ],
    };
    const planner = createGuidedReroutePlanner({
      rides: { loadRide: vi.fn(async () => ({ ok: true as const, document: ride })) } as never, geometry: createMemoryGeometryStore(),
      provider: { beginAttempt: vi.fn(), candidates: vi.fn(async () => ({ candidates: [answer] })) },
    });
    const result = await planner.plan({ navigation: rider(1_000), detour: { coordinate: wawa, label: "Wawa" }, aheadLine: line.slice(4), signal });
    expect(result.status === "planned" && result.instructions?.[1]).toMatchObject({ text: "Arrive at Wawa", type: "via", roadName: "Wawa", distanceMeters: 15_000 });
  });

  it("without a turn list a loop keeps its own road up to the stop, within the stops one request may carry", async () => {
    const port = createFakeConnectorProvider({ line, instructions });
    const loop = { ...ride, intent: { ...ride.intent, shape: "loop" as const, stops: [] } };
    const planner = createGuidedReroutePlanner({ rides: { loadRide: vi.fn(async () => ({ ok: true as const, document: loop })) } as never, geometry: createMemoryGeometryStore(), provider: port });
    await planner.plan({
      navigation: rider(1_000, 0, { remainingStopIds: [] }), detour: { coordinate: at(36_000, 300), label: "Wawa" }, aheadLine: line.slice(4), signal,
    });
    const asked = port.requests[0]!.stops;
    expect(asked.length).toBeGreaterThan(3);
    expect(asked.length).toBeLessThanOrEqual(8);
    expect(asked.at(-1)).toEqual(at(36_000, 300));
    const alongs = asked.map((point) => nearestAlong(line, chain, point));
    expect([...alongs].sort((a, b) => a - b)).toEqual(alongs);
  });

  it("a wrong turn on the way to the stop never rides past it, and one after it does not go back", async () => {
    const { geometry, planner } = setup();
    const added = await planner.plan({
      navigation: rider(1_000), detour: { coordinate: at(26_000, 300), label: "Wawa" },
      route: { line, alongMeters: 1_000, instructions }, signal,
    });
    if (added.status !== "planned") throw new Error(added.reason);
    const bound = (await geometry.get(added.routeGeometryRef))!.payload as unknown as { coordinates: { lon: number; lat: number }[] };
    const route = { line: bound.coordinates, instructions: added.instructions! };
    const boundChain = chainage(route.line);
    const stopAlong = boundChain[added.instructions!.find((instruction) => instruction.text === "Arrive at Wawa")!.geometryIndex!]!;
    const from = async (along: number, northMeters: number) => {
      const { port, planner: fresh } = setup();
      const position = pointAlong(route.line, boundChain, along).coordinate;
      await fresh.plan({
        navigation: rider(0, 0, { remainingStopIds: [], position: { ...navigation().position, coordinate: { lon: position.lon, lat: position.lat + northMeters * latPerMeter }, headingDegrees: 90, speedMps: 15 } }),
        route: { ...route, alongMeters: along }, aheadLine: route.line, signal,
      });
      return port.requests;
    };
    const before = await from(stopAlong - 4_000, -400);
    expect(before.every((request) => nearestAlong(route.line, boundChain, request.destination) <= stopAlong)).toBe(true);
    const close = await from(stopAlong - 700, -400);
    expect(close.at(-1)?.stops).toContainEqual(at(26_000, 300));
    const after = await from(stopAlong + 50, -100);
    expect(after.every((request) => request.stops.length === 0 && nearestAlong(route.line, boundChain, request.destination) > stopAlong)).toBe(true);
  });
});

describe("createGuidedReroutePlanner: Head to the start rides the planned line itself (QA-18)", () => {
  const LAT = 40.5;
  const lonPerMeter = 1 / (111_320 * Math.cos((LAT * Math.PI) / 180));
  const latPerMeter = 1 / 111_320;
  // A planned line 20 km east with a wiggle, vertex every 250 m.
  const line = Array.from({ length: 81 }, (_, index) => ({ lon: -77 + index * 250 * lonPerMeter, lat: LAT + Math.sin(index / 3) * 90 * latPerMeter }));
  const chain = chainage(line);
  const instructions: RouteInstruction[] = [
    { text: "Head east on Ridge Road", type: "depart", roadName: "Ridge Road", geometryIndex: 0, distanceMeters: chain[80]!, durationSeconds: chain[80]! / 15 },
    { text: "Arrive", type: "finish", geometryIndex: 80, distanceMeters: 0, durationSeconds: 0 },
  ];
  const ride = {
    ...document,
    intent: {
      ...document.intent,
      start: { ...document.intent.start!, coordinate: line[0]! },
      finish: { ...document.intent.finish!, coordinate: line[80]! },
    },
  };
  // A router that, like the real one, is free to pick other roads between
  // the shaping points it is given: every point it returns sits 120 m off.
  const requests: ProviderRouteRequest[] = [];
  const router = {
    beginAttempt: vi.fn(),
    candidates: vi.fn(async (request: ProviderRouteRequest) => {
      requests.push(request);
      const through = [request.origin, ...request.shaping, request.destination];
      const nudged = through.map((point, index) => (index === 0 || index === through.length - 1 ? point : { lon: point.lon, lat: point.lat + 120 * latPerMeter }));
      const geometry = through.length === 2 ? [request.origin, request.destination] : nudged;
      const meters = chainage(geometry).at(-1)!;
      return { candidates: [{
        providerId: "fake", profile: request.profile, geometry, distanceMeters: meters, durationSeconds: meters / 15,
        instructions: [
          { text: "Head out", type: "depart" as const, roadName: "Connector Road", geometryIndex: 0, distanceMeters: meters, durationSeconds: meters / 15 },
          { text: "Arrive", type: "finish" as const, geometryIndex: geometry.length - 1, distanceMeters: 0, durationSeconds: 0 },
        ],
        providerMetadata: { candidateId: "route_start", bestRide: true },
      }] };
    }),
  };

  it("goes to the start of the line, then follows the planned line exactly (not a fresh route that only passes near it)", async () => {
    const geometry = createMemoryGeometryStore();
    const planner = createGuidedReroutePlanner({ rides: { loadRide: vi.fn(async () => ({ ok: true as const, document: ride })) } as never, geometry, provider: router });
    const far = { lon: line[0]!.lon - 60_000 * lonPerMeter, lat: LAT };
    const result = await planner.plan({
      navigation: navigation({ position: { ...navigation().position, coordinate: far, headingDegrees: 90, speedMps: 15 } }),
      aheadLine: line,
      followLine: true,
      route: { line, alongMeters: 0, instructions },
      signal: new AbortController().signal,
    });
    expect(result.status).toBe("planned");
    if (result.status !== "planned") return;
    const stored = await geometry.get(result.routeGeometryRef);
    const route = stored?.payload.kind === "line" ? stored.payload.coordinates : [];
    expect(route[0]).toEqual(far);
    // Every planned vertex is on the route as planned, so a rider on the planned line is on the route.
    expect(route.slice(route.length - line.length)).toEqual(line);
    // How far the start is, apart from the ride itself.
    expect(result.approachMeters).toBeCloseTo(result.distanceMeters - chain.at(-1)!, 0);
    // The router only had to find the way to the start.
    expect(requests.at(-1)?.destination).toEqual(line[0]);
    expect(requests.at(-1)?.shaping).toEqual([]);
    expect(result.instructions?.at(-1)).toMatchObject({ type: "finish", geometryIndex: route.length - 1 });
  });

  it("asks the router for the way to the start the rider picked on the ride's page (#532)", async () => {
    const geometry = createMemoryGeometryStore();
    const planner = createGuidedReroutePlanner({ rides: { loadRide: vi.fn(async () => ({ ok: true as const, document: ride })) } as never, geometry, provider: router });
    const far = { lon: line[0]!.lon - 60_000 * lonPerMeter, lat: LAT };
    const result = await planner.plan({
      navigation: navigation({ position: { ...navigation().position, coordinate: far, headingDegrees: 90, speedMps: 15 } }),
      aheadLine: line,
      followLine: true,
      day: { there: "twisty" },
      route: { line, alongMeters: 0, instructions },
      signal: new AbortController().signal,
    });
    expect(result.status).toBe("planned");
    expect(requests.at(-1)?.destination).toEqual(line[0]);
    expect(requests.at(-1)?.profile).toBe("motorcycle_twisty");
    expect(requests.at(-1)?.options.roadCharacter).toBe("curvy");
  });

  it.each([[true], [false]])("rides back to where the rider set out from when they asked for it, and still starts without it (answered: %s) (#533)", async (answered) => {
    const geometry = createMemoryGeometryStore();
    const planner = createGuidedReroutePlanner({ rides: { loadRide: vi.fn(async () => ({ ok: true as const, document: ride })) } as never, geometry, provider: {
      ...router, candidates: vi.fn(async (request: ProviderRouteRequest) => {
        if (!answered && request.requestId.endsWith("-back")) throw new Error("no way");
        return router.candidates(request);
      }),
    } });
    const far = { lon: line[0]!.lon - 60_000 * lonPerMeter, lat: LAT };
    const result = await planner.plan({
      navigation: navigation({ position: { ...navigation().position, coordinate: far, headingDegrees: 90, speedMps: 0 } }),
      aheadLine: line, followLine: true, day: { there: "twisty", back: "fastest" }, route: { line, alongMeters: 0, instructions }, signal: new AbortController().signal,
    });
    if (result.status !== "planned") throw new Error(result.reason);
    const route = ((await geometry.get(result.routeGeometryRef))!.payload as unknown as { coordinates: typeof line }).coordinates;
    expect(result.wayBack).toBe(answered ? "added" : "missing");
    expect(route.slice(1, 1 + line.length)).toEqual(line);
    expect(route.at(-1)).toEqual(answered ? far : line.at(-1));
    expect(result.instructions!.filter((instruction) => instruction.type === "finish")).toEqual([expect.objectContaining({ geometryIndex: route.length - 1 })]);
    expect(result.distanceMeters).toBeCloseTo(chainage(route).at(-1)!, -1);
    expect(result.instructions!.some((instruction) => instruction.text.includes("way back"))).toBe(answered);
    if (answered) expect(requests.find((request) => request.requestId.endsWith("-back"))?.profile).toBe("motorcycle_fastest");
  });

  it("a ride from Explore with no turn list of its own still goes to the start, then follows its line exactly", async () => {
    // Explore and imported rides hand the planner their line with no turn list.
    // "Ride to the start" used to throw such a line away and re-plan the whole
    // ride through points on it, so the rider got a different, often failing, ride.
    const geometry = createMemoryGeometryStore();
    const planner = createGuidedReroutePlanner({ rides: { loadRide: vi.fn(async () => ({ ok: true as const, document: ride })) } as never, geometry, provider: router });
    const far = { lon: line[0]!.lon - 16_000 * lonPerMeter, lat: LAT };
    requests.length = 0;
    const result = await planner.plan({
      navigation: navigation({ position: { ...navigation().position, coordinate: far, headingDegrees: 90, speedMps: 0 } }),
      aheadLine: line,
      followLine: true,
      route: { line, alongMeters: 0 },
      signal: new AbortController().signal,
    });
    expect(result.status).toBe("planned");
    if (result.status !== "planned") return;
    const stored = await geometry.get(result.routeGeometryRef);
    const route = stored?.payload.kind === "line" ? stored.payload.coordinates : [];
    expect(route[0]).toEqual(far);
    expect(route.slice(route.length - line.length)).toEqual(line);
    // One router call: the way to the start, with no shaping through the line.
    expect(requests).toHaveLength(1);
    expect(requests[0]?.destination).toEqual(line[0]);
    expect(requests[0]?.shaping).toEqual([]);
    const offset = route.length - line.length;
    expect(result.instructions?.find((instruction) => instruction.text === "Start of the ride")).toMatchObject({ type: "continue", geometryIndex: offset });
    expect(result.instructions?.at(-1)).toMatchObject({ type: "finish", geometryIndex: route.length - 1 });
    expect(result.instructions?.filter((instruction) => instruction.type === "finish")).toHaveLength(1);
    // The ride's own miles count toward the total, not just the way there.
    expect(result.distanceMeters).toBeGreaterThan(chain[80]! + 15_000);
    expect(result.durationSeconds).toBeGreaterThan(0);
  });
});
