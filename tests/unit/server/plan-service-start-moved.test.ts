import { describe, expect, it } from "vitest";

import { openStartTargets } from "@/application/planner/final-approach";
import type { ProviderCandidate, ProviderRouteRequest, RouteCandidateProvider } from "@/application/planner/route-provider";
import { createRoadAuthorityCoordinator } from "@/application/route-intelligence/coordinator";
import type { RoadAuthoritySource } from "@/application/route-intelligence/road-authority-source";
import type { RoadAuthorityRecord } from "@/application/route-intelligence/types";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import { planRide } from "@/server/planning/plan-service";

/** Metres north and east of the rider, who stands on a lane that runs north. */
const at = (north: number, east = 0): Coordinate => ({ lon: -75 + east / 85_180, lat: 40 + north / 111_195 });
const LANE_END = 350;
const lane = (from = -50, to = LANE_END): RoadAuthorityRecord => ({
  sourceId: "feed", sourceRecordId: `${from}`, kind: "motor-vehicle-designation", roadName: null, description: "Restricted access",
  validFrom: null, validUntil: null, geometry: { type: "line", coordinates: [at(from), at(to)] },
  motorcycleAccess: { status: "closed", seasons: null },
});
function authority(records: readonly RoadAuthorityRecord[]) {
  const source: RoadAuthoritySource = {
    info: { id: "feed", label: "Test feed", authority: "authoritative-operational", family: "road-authority", facet: "access", coverage: [{ west: -76, east: -74, south: 39, north: 42 }], precedence: 1 },
    budget: { maxRemoteCallsPerPlan: 1, maxRecords: 10, timeoutMs: 100, concurrency: 1, cacheTtlMs: 100, serveStaleMs: 100, retry: "none", cancellable: false },
    probe: () => ({ available: true, reason: null }),
    snapshot: async () => ({ status: "fresh", fetchedAt: "2026-10-23T12:00:00Z", reason: null, records: [...records], covered: [] }),
  };
  return createRoadAuthorityCoordinator({ sources: [source] });
}
/** A box of roads whose only way in from the rider is the lane. */
const loopFrom = (start: Coordinate): readonly Coordinate[] =>
  [start, at(LANE_END), at(LANE_END, 12_000), at(12_000, 12_000), at(12_000), at(LANE_END), start];
const loop: ProviderRouteRequest = {
  requestId: "test", origin: at(0), destination: at(0), stops: [], shaping: [], profile: "motorcycle_fastest", avoidPolygons: [],
  discovery: { targetMinutes: 60, toleranceMinutes: 20 },
  options: { includeAlternatives: false, vehicle: "motorcycle", avoidHighways: false, tollPolicy: "avoid" },
};
const identity = { rideId: "ride_test", rideRevision: 1, planningGeneration: 1 };
function router(geometry: (request: ProviderRouteRequest) => readonly Coordinate[]) {
  const requests: ProviderRouteRequest[] = [];
  const provider: RouteCandidateProvider = {
    id: "router", capabilities: () => ({ profiles: ["motorcycle_fastest"], supportsAlternatives: false, supportsAvoidPolygons: true }),
    candidates: async (request) => {
      requests.push(request);
      const candidate: ProviderCandidate = { providerId: "router", profile: "motorcycle_fastest", geometry: geometry(request), distanceMeters: 48_000, durationSeconds: 3_600 };
      return { candidates: [candidate] };
    },
  };
  return { provider, requests };
}
const openLoop = (start: Coordinate): readonly Coordinate[] =>
  [start, at(LANE_END + 40, 12_000), at(12_000, 12_000), at(12_000), start];
const byStart = (request: ProviderRouteRequest) => request.origin.lat === at(0).lat ? loopFrom(at(0)) : openLoop(request.origin);

describe("a start on a road closed to motorcycles", () => {
  it("plans the loop from where the lane meets an open road, and says so", async () => {
    const { provider } = router(byStart);
    const result = await planRide({ identity, request: loop }, { env: {}, provider, roadAuthority: authority([lane()]) });
    if (!result.ok) throw new Error(result.error.message);
    const route = result.bundle.candidates[0]!;
    // Off the lane: past its end, and not hundreds of metres past.
    const past = haversine(at(LANE_END), route.geometry[0]!);
    expect(past).toBeGreaterThan(20);
    expect(past).toBeLessThan(300);
    expect(route.warnings).toContainEqual(expect.objectContaining({
      code: "start-moved", message: "Starts 0.2 mi away. The road at your start isn't open to motorcycles.",
    }));
  });

  it("does not move a start for a road that is blocked further along", async () => {
    const { provider, requests } = router(() => loopFrom(at(0)));
    const blocked = { ...lane(), geometry: { type: "line" as const, coordinates: [at(LANE_END, 4_000), at(LANE_END, 6_000)] } };
    const result = await planRide({ identity, request: loop }, { env: {}, provider, roadAuthority: authority([blocked]) });
    expect(result).toMatchObject({ ok: false, error: { code: "no-route", details: { roadBlocked: true } } });
    expect(requests.every((request) => request.origin.lat === at(0).lat)).toBe(true);
  });

  it("keeps the honest refusal, and stops, when every loop is blocked from there too", async () => {
    const { provider, requests } = router(() => loopFrom(at(0)));
    const result = await planRide({ identity, request: loop }, { env: {}, provider, roadAuthority: authority([lane()]) });
    expect(result).toMatchObject({ ok: false, error: { code: "no-route" } });
    expect(new Set(requests.map((request) => request.origin.lat)).size).toBeLessThanOrEqual(3);
  });

  it("gives up on a closed road that goes on for miles", () => {
    const verdict = { failures: [{ code: "access-prohibited" as const, message: "closed" }], blockedRoads: [{ code: "access-prohibited" as const, geometry: { type: "line" as const, coordinates: [at(0), at(9_000)] } }] };
    expect(openStartTargets([at(0), at(10_000)], verdict)).toEqual([]);
  });
});
