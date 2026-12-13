/**
 * Prize loops (2026-12-13): a Curvy or Dirt loop's full plan sends each of its
 * three engine seeds toward one of the directions the prize index rates best
 * and keeps to the connected road network beyond the start. Fast loops, other
 * styles, variations and a rider's own way go out as before.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planRide } from "@/server/planning/plan-service";
import type { GravelAtlasPort } from "@/application/roads/gravel-atlas";
import { prizeCellKey, prizeIndexFromCells, type PrizeCell } from "@/application/roads/prize-index";
import type { ProviderCandidate, ProviderRoadRun, ProviderRouteRequest, RouteCandidateProvider } from "@/application/planner/route-provider";
import type { RoadCharacterIntent } from "@/domain/ride/types";

interface FixtureLoop {
  readonly providerId: string;
  readonly profile: string;
  readonly distanceMeters: number;
  readonly durationSeconds: number;
  readonly geometry: readonly (readonly [number, number])[];
  readonly roadSummary: ProviderCandidate["roadSummary"] & { readonly roadRuns: readonly Partial<ProviderRoadRun>[] };
}
const fixture = JSON.parse(readFileSync("tests/fixtures/route-plan/hatboro-loops.json", "utf8")) as {
  readonly start: { readonly lat: number; readonly lon: number };
  readonly northToFarms: FixtureLoop;
};
const farms: ProviderCandidate = {
  providerId: fixture.northToFarms.providerId, profile: fixture.northToFarms.profile,
  distanceMeters: fixture.northToFarms.distanceMeters, durationSeconds: fixture.northToFarms.durationSeconds,
  geometry: fixture.northToFarms.geometry.map(([lon, lat]) => ({ lon, lat })),
  roadSummary: {
    ...fixture.northToFarms.roadSummary!,
    roadRuns: fixture.northToFarms.roadSummary.roadRuns.map(run => ({ ...{ durationSeconds: null, curvatureRatio: null, toll: null }, ...run }) as ProviderRoadRun),
  },
};

/** Bendy, quiet roads everywhere north of the start; nothing south of it. */
function northernIndex() {
  const cells = new Map<number, PrizeCell>();
  const [row, column] = [Math.floor(fixture.start.lat / 0.01), Math.floor(fixture.start.lon / 0.013)];
  for (let i = row - 60; i <= row + 60; i += 1) {
    for (let j = column - 60; j <= column + 60; j += 1) {
      const centre = { lat: (i + 0.5) * 0.01, lon: (j + 0.5) * 0.013 };
      const bendy = centre.lat > fixture.start.lat + 0.03;
      cells.set(prizeCellKey(i, j), {
        roadMeters: 4_000, dirtMeters: bendy ? 800 : 0, bendMeters: bendy ? 900 : 0, busyMeters: 0,
        ...(bendy ? { curvyAnchor: centre, dirtAnchor: centre } : {}),
      });
    }
  }
  return prizeIndexFromCells(cells);
}

const noAtlas: GravelAtlasPort = { availability: () => ({ available: false, path: null, schemaVersion: null, corridorCount: 0 }), corridorsNear: () => [] };
const env = { OGV_RIDER_MODES: "on", OGV_DIRT_LOOP_GENERATORS: "off", OGV_TRAFFIC_LIVE_AVOID: "off" };

const loopRequest = (roadCharacter: RoadCharacterIntent, overrides: Partial<ProviderRouteRequest["options"]> = {}, variation = 0): ProviderRouteRequest => ({
  requestId: `prize_${roadCharacter}`, origin: fixture.start, destination: fixture.start, stops: [], shaping: [], avoidPolygons: [],
  profile: "motorcycle_twisty",
  discovery: { targetMinutes: 120, toleranceMinutes: 18, ...(variation > 0 ? { variation } : {}) },
  options: {
    vehicle: "motorcycle", includeAlternatives: true, avoidHighways: false, tollPolicy: "avoid", traffic: "protect-ride",
    surfacePreference: "mixed", roadCharacter, bike: { category: "touring", maintainedGravel: "allow", roughTracks: "avoid" },
    ...overrides,
  },
});

async function asks(request: ProviderRouteRequest) {
  const seen: ProviderRouteRequest[] = [];
  let graphReads = 0;
  const provider: RouteCandidateProvider = {
    id: "test",
    capabilities: () => ({ profiles: ["motorcycle_scenic", "motorcycle_twisty", "motorcycle_fastest"], supportsAlternatives: true, supportsAvoidPolygons: true }),
    graph: async () => { graphReads += 1; return { encodedValues: ["og_through", "og_curve"] }; },
    candidates: async (asked) => { seen.push(asked); return { candidates: [farms] }; },
  };
  const result = await planRide(
    { identity: { rideId: "ride_prize", rideRevision: 1, planningGeneration: 1 }, request },
    { provider, gravelAtlas: noAtlas, prizeIndex: northernIndex(), env, roadAuthority: null },
  );
  expect(result.ok).toBe(true);
  return { seen, graphReads };
}

describe("prize loops", () => {
  it("sends a Curvy loop's three engine seeds north, where the bends are", async () => {
    const { seen, graphReads } = await asks(loopRequest("curvy"));
    const prized = seen.filter(asked => asked.discovery?.prize !== undefined);
    expect(prized.length).toBeGreaterThan(0);
    const prize = prized[0]!.discovery!.prize!;
    expect(prize.connectedRoadsOnly).toBe(true);
    expect(prize.unmappedDirtFactor).toBeUndefined();
    expect(prize.seedHeadings.length).toBeGreaterThan(0);
    for (const heading of prize.seedHeadings) expect(Math.min(heading, 360 - heading)).toBeLessThan(90);
    // One bearing per engine seed: the full plan keeps all three seeds.
    expect(prize.seedHeadings).toHaveLength(3);
    expect(prized[0]!.discovery!.seedCount).toBeUndefined();
    expect(prized.every(asked => asked.options.curvePressure === "strong")).toBe(true);
    // The connected-road rule needs to know the graph carries it.
    expect(graphReads).toBeGreaterThan(0);
  });

  it("leans a Dirt OK loop on mapped dirt", async () => {
    const { seen } = await asks(loopRequest("balanced", { surfacePreference: "dirt-preferred", targetUnpavedShare: 0.5 }));
    const prize = seen.find(asked => asked.discovery?.prize !== undefined)?.discovery?.prize;
    expect(prize?.unmappedDirtFactor).toBe(0.4);
  });

  it("leaves Fast and Backroads loops, \"Try another loop\" and a rider's own way to the engine as before", async () => {
    const pointed = loopRequest("curvy");
    const riderWay: ProviderRouteRequest = { ...pointed, discovery: { ...pointed.discovery!, headingDegrees: 180 } };
    const fastOnDirt = loopRequest("efficient", { surfacePreference: "dirt-preferred", targetUnpavedShare: 0.5 });
    const fastDualSport = loopRequest("efficient", { bike: { category: "dual-sport", maintainedGravel: "allow", roughTracks: "allow" } });
    for (const request of [loopRequest("efficient"), fastOnDirt, fastDualSport, loopRequest("backroads"), loopRequest("curvy", {}, 1), riderWay]) {
      const { seen } = await asks(request);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every(asked => asked.discovery?.prize === undefined)).toBe(true);
    }
  });
});
