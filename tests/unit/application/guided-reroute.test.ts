import { describe, expect, it, vi } from "vitest";

import { createMemoryGeometryStore } from "@/application/geometry/memory-geometry-store";
import type { ProviderRouteRequest } from "@/application/planner/route-provider";
import { createGuidedReroutePlanner } from "@/application/ride-session/guided-reroute";
import { chainage, nearestAlong, pointAlong } from "@/application/ride-session/rejoin-splice";
import type { RouteInstruction } from "@/domain/route/types";
import { createRideDocument } from "@/domain/ride/create";
import type { PointId } from "@/domain/ride/ids";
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
