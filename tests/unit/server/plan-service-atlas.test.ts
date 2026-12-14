import { expect, it, vi } from "vitest";
import { planRide } from "@/server/planning/plan-service";
import type { GravelAtlasPort } from "@/application/roads/gravel-atlas";
import type { ProviderCandidate, ProviderRouteRequest, RouteCandidateProvider } from "@/application/planner/route-provider";
const request: ProviderRouteRequest = { requestId: "atlas_plan", origin: { lat: 40, lon: -75 }, destination: { lat: 40.1, lon: -75 }, stops: [], shaping: [], avoidPolygons: [], profile: "motorcycle_adventure", options: { vehicle: "motorcycle", includeAlternatives: true, avoidHighways: false, tollPolicy: "avoid", surfacePreference: "dirt-preferred", traffic: "minimize-delay" } };
const provider: RouteCandidateProvider = { id: "test", capabilities: () => ({ profiles: ["motorcycle_adventure", "motorcycle_fastest"], supportsAlternatives: true, supportsAvoidPolygons: true }), candidates: async () => ({ candidates: [{ providerId: "test", profile: "motorcycle_adventure", geometry: [request.origin, request.destination], distanceMeters: 10000, durationSeconds: 900, roadSummary: { totalMeters: 10000, surfaceByRoadClassMeters: { "gravel|unclassified": 10000 }, curvatureMeters: {}, tollMeters: 0 } }] }) };
const makeAtlas = (): GravelAtlasPort => ({ availability: () => ({ available: true, path: null, schemaVersion: 3, corridorCount: 0 }), corridorsNear: vi.fn(() => []) });
const loop = (surface: "mixed" | "dirt-preferred" | "pavement" | "mostly-pavement"): ProviderRouteRequest => ({ ...request, destination: request.origin, discovery: { targetMinutes: 30, toleranceMinutes: 4.5 }, options: { ...request.options, surfacePreference: surface } });
const loopProvider = (): RouteCandidateProvider => ({ ...provider, candidates: async (asked, signal) => {
  const answer = await provider.candidates(asked, signal);
  return { candidates: answer.candidates.map(candidate => ({ ...candidate, durationSeconds: 30 * 60, geometry: [asked.origin, { lon: asked.origin.lon + 0.01, lat: asked.origin.lat + 0.01 }, asked.origin] })) };
} });

it("never queries the atlas for a point-to-point plan", async () => {
  const atlas = makeAtlas();
  const result = await planRide({ identity: { rideId: "ride_atlas", rideRevision: 1, planningGeneration: 1 }, request }, { provider, gravelAtlas: atlas, env: { OGV_DIRT_LOOP_GENERATORS: "on", OGV_TRAFFIC_LIVE_AVOID: "off" }, roadAuthority: null });
  expect(result.ok).toBe(true);
  expect(atlas.corridorsNear).not.toHaveBeenCalled();
});

it("the rider kill switch prevents atlas queries", async () => {
  const atlas = makeAtlas();
  await planRide({ identity: { rideId: "ride_atlas", rideRevision: 1, planningGeneration: 1 }, request: loop("mixed") }, { provider: loopProvider(), gravelAtlas: atlas, env: { OGV_RIDER_MODES: "off", OGV_DIRT_LOOP_GENERATORS: "on" }, roadAuthority: null });
  expect(atlas.corridorsNear).not.toHaveBeenCalled();
});

it("does not query the atlas for a first-route answer", async () => {
  const atlas = makeAtlas();
  const first = loop("mixed");
  const result = await planRide({ identity: { rideId: "ride_atlas", rideRevision: 1, planningGeneration: 1 }, request: { ...first, options: { ...first.options, includeAlternatives: false } } }, { provider: loopProvider(), gravelAtlas: atlas, env: { OGV_DIRT_LOOP_GENERATORS: "on" }, roadAuthority: null });
  expect(result.ok).toBe(true);
  expect(atlas.corridorsNear).not.toHaveBeenCalled();
});

it("queries dirt for Mixed loops without a redundant fastest-loop baseline", async () => {
  const atlas = makeAtlas();
  const candidates = vi.fn(loopProvider().candidates);
  const result = await planRide({ identity: { rideId: "ride_atlas", rideRevision: 1, planningGeneration: 1 }, request: loop("mixed") }, { provider: { ...provider, candidates }, gravelAtlas: atlas, env: { OGV_DIRT_LOOP_GENERATORS: "on", OGV_TRAFFIC_LIVE_AVOID: "off" }, roadAuthority: null });
  expect(result.ok).toBe(true);
  expect(atlas.corridorsNear).toHaveBeenCalledWith(expect.anything(), "dirt", expect.anything());
  expect(candidates.mock.calls.some(([asked]) => asked.requestId.endsWith(":fastest"))).toBe(false);
});

it.each(["dirt-preferred", "mixed", "pavement", "mostly-pavement"] as const)("limits the dirt-loop atlas to dirt-seeking loops: %s", async surface => {
  const atlas = makeAtlas();
  const env = { OGV_DIRT_LOOP_GENERATORS: "on", OGV_TRAFFIC_LIVE_AVOID: "off" };
  const result = await planRide({ identity: { rideId: "ride_atlas", rideRevision: 1, planningGeneration: 1 }, request: loop(surface) }, { provider: loopProvider(), gravelAtlas: atlas, env, roadAuthority: null });
  expect(result.ok).toBe(true);
  expect(atlas.corridorsNear).toHaveBeenCalledTimes(surface === "mixed" || surface === "dirt-preferred" ? 1 : 0);
  const pointAtlas = makeAtlas();
  await planRide({ identity: { rideId: "ride_atlas", rideRevision: 1, planningGeneration: 1 }, request: { ...request, options: { ...request.options, surfacePreference: surface } } }, { provider, gravelAtlas: pointAtlas, env, roadAuthority: null });
  expect(pointAtlas.corridorsNear).not.toHaveBeenCalled();
});

it("leads a Mixed loop with the atlas gravel loop instead of a paved one (live QA 2026-12-13)", async () => {
  const origin = loop("mixed").origin;
  const gravelRoad = {
    id: "gravel-road", kind: "dirt" as const,
    geometry: [{ lat: 40.01, lon: -75.01 }, { lat: 40.02, lon: -75.0 }, { lat: 40.01, lon: -74.99 }],
    lengthMeters: 3_000, longestDirtRunMeters: 3_000, bendShare: 0.2, francoScore: 0.6, curvaturePerKm: 10, quality: 0.9, reversible: true,
    gradeMix: { grade1: 3_000 }, maxTrackGrade: 1, legalConfidence: 0.95,
    access: { legal: true, unknownRestrictionFlags: [], sandShare: 0 }, seasonal: { closed: false, seasonalClosed: false, flags: [] },
    sourceIds: ["way/1"], areaHints: [],
  };
  const atlas: GravelAtlasPort = { availability: () => ({ available: true, path: null, schemaVersion: 3, corridorCount: 1 }), corridorsNear: vi.fn(() => [gravelRoad]) };
  // The paved loop is the curvier one, so Balanced's bend pick alone would lead with it.
  const paved = [origin, { lat: 40.004, lon: -75.012 }, { lat: 40, lon: -75.02 }, { lat: 40.008, lon: -75.024 }, { lat: 40.004, lon: -75.03 }, { lat: 40.015, lon: -75.03 }, { lat: 40.012, lon: -75.02 }, origin];
  const ride: RouteCandidateProvider = { ...provider, candidates: async (asked) => {
    const atlasTour = (asked.roadSpans?.length ?? 0) > 0;
    const answer: ProviderCandidate = {
      providerId: "test", profile: asked.profile, durationSeconds: 30 * 60, distanceMeters: 12_000,
      geometry: atlasTour ? [origin, ...asked.roadSpans!.flatMap(span => span.anchors), origin] : paved,
      roadSummary: { totalMeters: 12_000, surfaceByRoadClassMeters: atlasTour ? { "gravel|track": 3_000, "asphalt|tertiary": 9_000 } : { "asphalt|tertiary": 12_000 }, curvatureMeters: {}, tollMeters: 0, bendMeters: atlasTour ? 0 : 6_000 },
    };
    return { candidates: [answer] };
  } };
  const result = await planRide({ identity: { rideId: "ride_atlas", rideRevision: 1, planningGeneration: 1 }, request: { ...loop("mixed"), options: { ...loop("mixed").options, roadCharacter: "balanced" } } }, { provider: ride, gravelAtlas: atlas, env: { OGV_DIRT_LOOP_GENERATORS: "on", OGV_TRAFFIC_LIVE_AVOID: "off" }, roadAuthority: null });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const shown = result.bundle.candidates.find(candidate => candidate.id === result.bundle.selectedRouteId);
  expect(shown?.geometry.some(point => point.lat === 40.02 && point.lon === -75.0)).toBe(true);
  expect(result.bundle.candidates.length).toBeGreaterThan(1);
});

it("keeps the heading pick when the rider chose a direction for the Mixed loop", async () => {
  const origin = loop("mixed").origin;
  const gravelRoad = {
    id: "gravel-road", kind: "dirt" as const,
    geometry: [{ lat: 40.01, lon: -75.01 }, { lat: 40.02, lon: -75.0 }, { lat: 40.01, lon: -74.99 }],
    lengthMeters: 3_000, longestDirtRunMeters: 3_000, bendShare: 0.2, francoScore: 0.6, curvaturePerKm: 10, quality: 0.9, reversible: true,
    gradeMix: { grade1: 3_000 }, maxTrackGrade: 1, legalConfidence: 0.95,
    access: { legal: true, unknownRestrictionFlags: [], sandShare: 0 }, seasonal: { closed: false, seasonalClosed: false, flags: [] },
    sourceIds: ["way/1"], areaHints: [],
  };
  const atlas: GravelAtlasPort = { availability: () => ({ available: true, path: null, schemaVersion: 3, corridorCount: 1 }), corridorsNear: vi.fn(() => [gravelRoad]) };
  // The paved loop is the curvier one, so Balanced's bend pick alone would lead with it.
  const paved = [origin, { lat: 40.004, lon: -75.012 }, { lat: 40, lon: -75.02 }, { lat: 40.008, lon: -75.024 }, { lat: 40.004, lon: -75.03 }, { lat: 40.015, lon: -75.03 }, { lat: 40.012, lon: -75.02 }, origin];
  const ride: RouteCandidateProvider = { ...provider, candidates: async (asked) => {
    const atlasTour = (asked.roadSpans?.length ?? 0) > 0;
    const answer: ProviderCandidate = {
      providerId: "test", profile: asked.profile, durationSeconds: 30 * 60, distanceMeters: 12_000,
      geometry: atlasTour ? [origin, ...asked.roadSpans!.flatMap(span => span.anchors), origin] : paved,
      roadSummary: { totalMeters: 12_000, surfaceByRoadClassMeters: atlasTour ? { "gravel|track": 3_000, "asphalt|tertiary": 9_000 } : { "asphalt|tertiary": 12_000 }, curvatureMeters: {}, tollMeters: 0, bendMeters: atlasTour ? 0 : 6_000 },
    };
    return { candidates: [answer] };
  } };
  const result = await planRide({ identity: { rideId: "ride_atlas", rideRevision: 1, planningGeneration: 1 }, request: { ...loop("mixed"), discovery: { ...loop("mixed").discovery!, headingDegrees: 270 }, options: { ...loop("mixed").options, roadCharacter: "balanced" } } }, { provider: ride, gravelAtlas: atlas, env: { OGV_DIRT_LOOP_GENERATORS: "on", OGV_TRAFFIC_LIVE_AVOID: "off" }, roadAuthority: null });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const shown = result.bundle.candidates.find(candidate => candidate.id === result.bundle.selectedRouteId);
  expect(shown?.geometry.some(point => point.lat === 40.02 && point.lon === -75.0)).toBe(false);
});
