/**
 * Prize loops (2026-12-13): a Curvy or Dirt loop's full plan sends each of its
 * three engine seeds toward one of the directions the prize index rates best
 * and keeps to the connected road network beyond the start. Fast loops, other
 * styles and a rider's own way go out as before.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planRide } from "@/server/planning/plan-service";
import type { GravelAtlasPort } from "@/application/roads/gravel-atlas";
import { prizeCellKey, prizeIndexFromCells, type PrizeCell } from "@/application/roads/prize-index";
import { MAX_PROVIDER_KEPT_LINE_POINTS } from "@/application/planner/route-provider";
import { countDeadEndSpurs } from "@/domain/geometry/dead-end-spurs";
import { resampleSketchCorridor } from "@/domain/sketch/snap";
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
        roadMeters: 4_000, dirtMeters: bendy ? 800 : 0, bendMeters: bendy ? 900 : 0, busyMeters: 0, throughMeters: 4_000,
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

const ALL_PROFILES = ["motorcycle_scenic", "motorcycle_twisty", "motorcycle_fastest", "motorcycle_adventure"];

async function asks(
  request: ProviderRouteRequest,
  setup: { readonly profiles?: readonly string[]; readonly gravelAtlas?: GravelAtlasPort; readonly env?: Record<string, string>; readonly reaches?: RouteCandidateProvider["reaches"] } = {},
) {
  const seen: ProviderRouteRequest[] = [];
  let graphReads = 0;
  const provider: RouteCandidateProvider = {
    id: "test",
    capabilities: () => ({ profiles: [...(setup.profiles ?? ["motorcycle_scenic", "motorcycle_twisty", "motorcycle_fastest"])], supportsAlternatives: true, supportsAvoidPolygons: true }),
    graph: async () => { graphReads += 1; return { encodedValues: ["og_through", "og_curve"] }; },
    ...(setup.reaches === undefined ? {} : { reaches: setup.reaches }),
    candidates: async (asked) => { seen.push(asked); return { candidates: [farms] }; },
  };
  const result = await planRide(
    { identity: { rideId: "ride_prize", rideRevision: 1, planningGeneration: 1 }, request },
    { provider, gravelAtlas: setup.gravelAtlas ?? noAtlas, prizeIndex: northernIndex(), env: setup.env ?? env, roadAuthority: null },
  );
  expect(result.ok).toBe(true);
  return { seen, graphReads };
}

/** An atlas that counts how often the planner looks in it for tours. */
function countingAtlas() {
  let lookups = 0;
  const atlas: GravelAtlasPort = {
    availability: () => ({ available: true, path: "test", schemaVersion: 3, corridorCount: 0 }),
    corridorsNear: () => { lookups += 1; return []; },
  };
  return { atlas, lookups: () => lookups };
}

describe("a start with water beside it (Kingston, NY on the Hudson, 2026-12-27)", () => {
  // Everything east of the start is across the water.
  const eastIsCutOff: RouteCandidateProvider["reaches"] = async (from, place) => place.lon <= from.lon + 0.02;
  const headingsOf = (seen: readonly ProviderRouteRequest[]) => seen.flatMap(asked => asked.discovery?.prize?.seedHeadings ?? []);

  it("sends no loop across it", async () => {
    const free = headingsOf((await asks(loopRequest("curvy"))).seen);
    expect(free.some(heading => heading > 20 && heading < 160)).toBe(true);
    const kept = headingsOf((await asks(loopRequest("curvy"), { reaches: eastIsCutOff })).seen);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.filter(heading => heading > 20 && heading < 160)).toEqual([]);
  });

  it("steers a Curvy rider's quick first answer too, which else goes any way the engine likes", async () => {
    const first = loopRequest("curvy", { includeAlternatives: false });
    expect(headingsOf((await asks(first)).seen)).toEqual([]);
    expect(headingsOf((await asks(first, { reaches: eastIsCutOff })).seen).length).toBeGreaterThan(0);
  });

  it("still plans when every way is cut off", async () => {
    expect((await asks(loopRequest("curvy"), { reaches: async () => false })).seen.length).toBeGreaterThan(0);
  });
});

describe("a timed loop through a stop", () => {
  const stop = { lat: fixture.start.lat + 0.05, lon: fixture.start.lon };
  const request: ProviderRouteRequest = { ...loopRequest("curvy"), stops: [stop] };

  it("keeps the ride time, goes where the stop is and not where the prizes are, and takes no atlas tours", async () => {
    const atlas = countingAtlas();
    const { seen, graphReads } = await asks(request, { gravelAtlas: atlas.atlas, env: { ...env, OGV_DIRT_LOOP_GENERATORS: "on" } });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(asked => asked.stops.length === 1 && asked.discovery?.targetMinutes === 120 && asked.discovery.prize === undefined)).toBe(true);
    expect(graphReads).toBeGreaterThan(0);
    expect(atlas.lookups()).toBe(0);
  });

  it("rides the stop as placed when no loop of that length passes it", async () => {
    const seen: ProviderRouteRequest[] = [];
    const provider: RouteCandidateProvider = {
      id: "test",
      capabilities: () => ({ profiles: ALL_PROFILES, supportsAlternatives: true, supportsAvoidPolygons: true }),
      candidates: async (asked) => { seen.push(asked); return { candidates: asked.discovery === undefined ? [farms] : [] }; },
    };
    const result = await planRide(
      { identity: { rideId: "ride_stop", rideRevision: 1, planningGeneration: 1 }, request },
      { provider, gravelAtlas: noAtlas, prizeIndex: northernIndex(), env, roadAuthority: null },
    );
    expect(result.ok).toBe(true);
    expect(seen.every(asked => asked.stops.length === 1)).toBe(true);
    expect(seen.some(asked => asked.discovery === undefined)).toBe(true);
  });
});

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

  it("asks only the surface and balanced lanes, and the curvy lane when the ride keeps off dirt", async () => {
    // Bench 2026-12-13: on 18 loops these two lanes held every win any lane had.
    const profiles = async (request: ProviderRouteRequest) =>
      new Set((await asks(request, { profiles: ALL_PROFILES })).seen.filter(asked => asked.discovery?.prize !== undefined).map(asked => asked.profile));
    const dirt = loopRequest("balanced", { surfacePreference: "dirt-preferred", targetUnpavedShare: 0.5 });
    expect(await profiles({ ...dirt, profile: "motorcycle_adventure" })).toEqual(new Set(["motorcycle_adventure", "motorcycle_scenic"]));
    expect(await profiles(loopRequest("curvy"))).toEqual(new Set(["motorcycle_adventure", "motorcycle_scenic"]));
    expect(await profiles(loopRequest("curvy", { surfacePreference: "pavement" }))).toEqual(new Set(["motorcycle_scenic", "motorcycle_twisty"]));
    // Other loops keep every lane.
    const backroads = (await asks(loopRequest("backroads"), { profiles: ALL_PROFILES })).seen;
    expect(new Set(backroads.map(asked => asked.profile)).size).toBeGreaterThan(2);
  });

  it("sends the home's own question north too, and asks one lane for the taste of dirt", async () => {
    // Hatboro, 2026-12-23: with no direction its loops spent over half the ride in town.
    const prized = (await asks(loopRequest("balanced"), { profiles: ALL_PROFILES })).seen.filter(asked => asked.discovery?.prize !== undefined);
    expect(new Set(prized.map(asked => asked.profile))).toEqual(new Set(["motorcycle_adventure", "motorcycle_scenic"]));
    for (const asked of prized) {
      for (const heading of asked.discovery!.prize!.seedHeadings) expect(Math.min(heading, 360 - heading)).toBeLessThan(90);
      expect(asked.options.curvePressure).toBe("strong");
      expect(asked.options.targetUnpavedShare).toBe(asked.profile === "motorcycle_adventure" ? 0.4 : undefined);
    }
  });

  it("starts the home's curve searches beside its lanes, and asks them once", async () => {
    // Hatboro, 2026-12-24: they waited ten seconds for the lanes, whose answers they never read.
    let lanesAnswered = false;
    let sweptEarly = 0;
    const result = await planRide({ identity: { rideId: "ride_curves", rideRevision: 1, planningGeneration: 1 }, request: loopRequest("balanced") }, {
      provider: {
        id: "test", capabilities: () => ({ profiles: ALL_PROFILES, supportsAlternatives: true, supportsAvoidPolygons: true }),
        graph: async () => ({ encodedValues: ["og_through", "og_curve"] }),
        candidates: async (asked) => {
          if (asked.requestId.endsWith(":balanced-curves")) { if (!lanesAnswered) sweptEarly += 1; return { candidates: [] }; }
          await new Promise(resolve => setTimeout(resolve, 20));
          lanesAnswered = true;
          return { candidates: [farms] };
        },
      },
      prizeIndex: northernIndex(), gravelAtlas: noAtlas, roadAuthority: null, env,
    });
    expect(result.ok).toBe(true);
    expect(sweptEarly).toBe(2);
  });

  it("looks the same ways for the quick first answer", async () => {
    const { seen } = await asks(loopRequest("balanced", { includeAlternatives: false }));
    expect(seen).toHaveLength(1);
    expect(seen[0]!.discovery).toMatchObject({ firstAnswer: true, prize: { connectedRoadsOnly: true } });
    // A Curvy rider's quick answer stays the engine's own: it is the faster one.
    const curvy = (await asks(loopRequest("curvy", { includeAlternatives: false }))).seen;
    expect(curvy[0]!.discovery?.prize).toBeUndefined();
  });

  it("leads \"Some gravel\" with the loop that has some", async () => {
    // Doylestown and Princeton, 2026-12-23: a gravel loop was found, and three paved ones were shown.
    const summary = farms.roadSummary!;
    const gravelly: ProviderCandidate = {
      ...farms, durationSeconds: farms.durationSeconds + 60,
      geometry: farms.geometry.map(({ lon, lat }, at) => (at === 0 || at === farms.geometry.length - 1 ? { lon, lat } : { lon: 2 * fixture.start.lon - lon, lat })),
      roadSummary: { ...summary, bendMeters: 0, surfaceByRoadClassMeters: { "gravel|unclassified": summary.totalMeters * 0.06, "asphalt|tertiary": summary.totalMeters * 0.94 } },
    };
    const paved: ProviderCandidate = { ...farms, roadSummary: { ...summary, surfaceByRoadClassMeters: { "asphalt|tertiary": summary.totalMeters } } };
    const lead = async (): Promise<number | undefined> => {
      const result = await planRide({ identity: { rideId: "ride_gravel", rideRevision: 1, planningGeneration: 1 }, request: loopRequest("balanced") }, {
        provider: {
          id: "test", capabilities: () => ({ profiles: ALL_PROFILES, supportsAlternatives: true, supportsAvoidPolygons: true }),
          graph: async () => ({ encodedValues: ["og_through", "og_curve"] }),
          candidates: async (asked) => ({ candidates: [asked.profile === "motorcycle_adventure" ? gravelly : paved] }),
        },
        prizeIndex: northernIndex(), gravelAtlas: noAtlas, roadAuthority: null, env,
      });
      return result.ok ? result.bundle.candidates.find(candidate => candidate.id === result.bundle.selectedRouteId)?.durationSeconds : undefined;
    };
    expect(await lead()).toBe(gravelly.durationSeconds);
  });

  it("leads \"Some gravel\" with a tour of the known gravel roads when that has far more", async () => {
    // Allentown, 2026-12-23: 9 miles of gravel from the atlas beside 2 from the lanes.
    const summary = farms.roadSummary!;
    const withGravel = (share: number) => ({ ...summary, surfaceByRoadClassMeters: { "gravel|unclassified": summary.totalMeters * share, "asphalt|tertiary": summary.totalMeters * (1 - share) } });
    const lane: ProviderCandidate = { ...farms, roadSummary: withGravel(0.04) };
    const tour: ProviderCandidate = {
      ...farms, durationSeconds: farms.durationSeconds + 120, roadSummary: { ...withGravel(0.18), bendMeters: 0 },
      geometry: farms.geometry.map(({ lon, lat }) => ({ lon: 2 * fixture.start.lon - lon, lat })),
    };
    const road = tour.geometry.slice(Math.floor(tour.geometry.length * 0.4), Math.floor(tour.geometry.length * 0.5));
    const gravelAtlas: GravelAtlasPort = {
      availability: () => ({ available: true, path: "test", schemaVersion: 3, corridorCount: 1 }),
      corridorsNear: () => [{
        id: "gravel-road", kind: "dirt", geometry: road, lengthMeters: 14_000, longestDirtRunMeters: 14_000, bendShare: 0.2, francoScore: 0.8, curvaturePerKm: 10, quality: 0.9,
        reversible: true, gradeMix: { grade1: 14_000 }, maxTrackGrade: 1, legalConfidence: 0.95, access: { legal: true, unknownRestrictionFlags: [], sandShare: 0 },
        seasonal: { closed: false, seasonalClosed: false, flags: [] }, sourceIds: ["gravel-road"], areaHints: [],
      }],
    };
    const result = await planRide({ identity: { rideId: "ride_tour", rideRevision: 1, planningGeneration: 1 }, request: loopRequest("balanced") }, {
      provider: {
        id: "test", capabilities: () => ({ profiles: ALL_PROFILES, supportsAlternatives: true, supportsAvoidPolygons: true }),
        graph: async () => ({ encodedValues: ["og_through", "og_curve"] }),
        candidates: async (asked) => ({ candidates: [(asked.roadSpans?.length ?? 0) > 0 ? tour : lane] }),
      },
      prizeIndex: northernIndex(), gravelAtlas, roadAuthority: null, env: { ...env, OGV_DIRT_LOOP_GENERATORS: "on", OGV_ATLAS_CALLS: "4" },
    });
    expect(result.ok && result.bundle.candidates.find(candidate => candidate.id === result.bundle.selectedRouteId)?.durationSeconds).toBe(tour.durationSeconds);
    expect(result.ok && result.bundle.candidates.length).toBeGreaterThan(1);
  });

  it("never offers a ride far from the time asked beside one that fits", async () => {
    const short = { ...farms, durationSeconds: 36 * 60, distanceMeters: farms.distanceMeters / 3, geometry: farms.geometry.map(({ lon, lat }) => ({ lon: lon + 0.05, lat })) };
    const provider = (candidates: readonly ProviderCandidate[]): RouteCandidateProvider => ({
      id: "test", capabilities: () => ({ profiles: ["motorcycle_scenic"], supportsAlternatives: true, supportsAvoidPolygons: true }),
      graph: async () => ({ encodedValues: ["og_through", "og_curve"] }), candidates: async () => ({ candidates }),
    });
    const minutes = async (candidates: readonly ProviderCandidate[]) => {
      const result = await planRide({ identity: { rideId: "ride_time", rideRevision: 1, planningGeneration: 1 }, request: loopRequest("balanced") }, { provider: provider(candidates), prizeIndex: northernIndex(), gravelAtlas: noAtlas, roadAuthority: null, env });
      return result.ok ? result.bundle.candidates.map(candidate => Math.round(candidate.durationSeconds / 60)) : result.error.code;
    };
    expect(await minutes([farms, short])).toEqual([Math.round(farms.durationSeconds / 60)]);
    expect(await minutes([short])).toEqual([36]);
  });

  it("sends no atlas tours with a Curvy prize loop; \"Some gravel\" and other dirt loops take them", async () => {
    const atlasOn = { ...env, OGV_DIRT_LOOP_GENERATORS: "on" };
    const prize = countingAtlas();
    await asks(loopRequest("curvy"), { gravelAtlas: prize.atlas, env: atlasOn });
    expect(prize.lookups()).toBe(0);
    // "Some gravel" with no other wish looks for tours beside its lanes.
    const someGravel = countingAtlas();
    await asks(loopRequest("balanced"), { gravelAtlas: someGravel.atlas, env: atlasOn });
    expect(someGravel.lookups()).toBeGreaterThan(0);
    // Backroads with some dirt is no prize loop: its atlas tours stay.
    const plain = countingAtlas();
    await asks(loopRequest("backroads"), { gravelAtlas: plain.atlas, env: atlasOn });
    expect(plain.lookups()).toBeGreaterThan(0);
  });

  it("sends \"Try another loop\" good ways too, but not the ones already ridden", async () => {
    const ways = async (variation: number) => (await asks(loopRequest("curvy", {}, variation))).seen.find(asked => asked.discovery?.prize !== undefined)?.discovery?.prize?.seedHeadings;
    const first = await ways(0);
    const again = await ways(1);
    expect(first).toBeDefined();
    expect(again).toBeDefined();
    expect(again![0]).not.toBe(first![0]);
  });

  it("leaves Fast and Backroads loops and a rider's own way to the engine as before", async () => {
    const pointed = loopRequest("curvy");
    const riderWay: ProviderRouteRequest = { ...pointed, discovery: { ...pointed.discovery!, headingDegrees: 180 } };
    const fastOnDirt = loopRequest("efficient", { surfacePreference: "dirt-preferred", targetUnpavedShare: 0.5 });
    const fastDualSport = loopRequest("efficient", { bike: { category: "dual-sport", maintainedGravel: "allow", roughTracks: "allow" } });
    for (const request of [loopRequest("efficient"), fastOnDirt, fastDualSport, loopRequest("backroads"), riderWay]) {
      const { seen } = await asks(request);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every(asked => asked.discovery?.prize === undefined)).toBe(true);
    }
  });
  it("never pulls a dual-sport rider who chose pavement onto dirt", async () => {
    const dualSport = { category: "dual-sport" as const, maintainedGravel: "allow" as const, roughTracks: "allow" as const };
    const curvyPaved = (await asks(loopRequest("curvy", { surfacePreference: "pavement", bike: dualSport }))).seen;
    const prize = curvyPaved.find(asked => asked.discovery?.prize !== undefined)?.discovery?.prize;
    expect(prize).toBeDefined();
    expect(prize?.unmappedDirtFactor).toBeUndefined();
    const balancedPaved = (await asks(loopRequest("balanced", { surfacePreference: "mostly-pavement", bike: dualSport }))).seen;
    expect(balancedPaved.some(asked => asked.discovery?.prize !== undefined)).toBe(true);
    expect(balancedPaved.every(asked => asked.discovery?.prize?.unmappedDirtFactor === undefined && asked.options.targetUnpavedShare === undefined)).toBe(true);
  });

  it("asks the plain search too when every steered loop misses the time", async () => {
    const run = async (steeredMinutes: number) => {
      const seen: ProviderRouteRequest[] = [];
      const provider: RouteCandidateProvider = {
        id: "test",
        capabilities: () => ({ profiles: ["motorcycle_scenic", "motorcycle_twisty", "motorcycle_fastest"], supportsAlternatives: true, supportsAvoidPolygons: true }),
        candidates: async (asked) => { seen.push(asked); return { candidates: [{ ...farms, durationSeconds: (asked.discovery?.prize === undefined ? 118 : steeredMinutes) * 60 }] }; },
      };
      const result = await planRide(
        { identity: { rideId: "ride_prize", rideRevision: 1, planningGeneration: 1 }, request: loopRequest("curvy") },
        { provider, gravelAtlas: noAtlas, prizeIndex: northernIndex(), env, roadAuthority: null },
      );
      if (!result.ok) throw new Error(result.error.code);
      return { plainAsked: seen.some((asked) => asked.discovery !== undefined && asked.discovery.prize === undefined),
        minutes: result.bundle.candidates.map((ride) => Math.round(ride.durationSeconds / 60)) };
    };
    const missed = await run(175);
    expect(missed.plainAsked).toBe(true);
    expect(missed.minutes).toContain(118);
    expect((await run(122)).plainAsked).toBe(false);
  });

  it("falls back to the plain search when the connected-road rule finds no loop", async () => {
    const seen: ProviderRouteRequest[] = [];
    const provider: RouteCandidateProvider = {
      id: "test",
      capabilities: () => ({ profiles: ["motorcycle_scenic", "motorcycle_twisty", "motorcycle_fastest"], supportsAlternatives: true, supportsAvoidPolygons: true }),
      graph: async () => ({ encodedValues: ["og_through", "og_curve"] }),
      candidates: async (asked) => { seen.push(asked); return { candidates: asked.discovery?.prize === undefined ? [farms] : [] }; },
    };
    const result = await planRide(
      { identity: { rideId: "ride_prize", rideRevision: 1, planningGeneration: 1 }, request: loopRequest("curvy") },
      { provider, gravelAtlas: noAtlas, prizeIndex: northernIndex(), env, roadAuthority: null },
    );
    expect(result.ok).toBe(true);
    expect(seen.some(asked => asked.discovery?.prize !== undefined)).toBe(true);
    expect(seen.some(asked => asked.discovery !== undefined && asked.discovery.prize === undefined)).toBe(true);
  });
});

describe("a ride whose stops changed", () => {
  const mirrored: ProviderCandidate = { ...farms, geometry: farms.geometry.map((point) => ({ ...point, lat: 2 * fixture.start.lat - point.lat })) };
  const stop = farms.geometry[Math.floor(farms.geometry.length / 2)]!;
  /** The router finds the rider's own ride only when it is asked to follow it. */
  async function plan(request: ProviderRouteRequest, own: ProviderCandidate | null | (() => ProviderCandidate | null) = farms, other: ProviderCandidate = mirrored) {
    const seen: ProviderRouteRequest[] = [];
    const provider: RouteCandidateProvider = {
      id: "test",
      capabilities: () => ({ profiles: ALL_PROFILES, supportsAlternatives: true, supportsAvoidPolygons: true }),
      graph: async () => ({ encodedValues: ["og_through", "og_curve"] }),
      candidates: async (asked) => {
        seen.push(asked);
        if (asked.sketch === undefined) return { candidates: [other] };
        if (own === null) throw new Error("no way along it");
        const along = typeof own === "function" ? own() : own;
        return { candidates: along === null ? [] : [along] };
      },
    };
    const result = await planRide(
      { identity: { rideId: "ride_keep", rideRevision: 1, planningGeneration: 1 }, request },
      { provider, gravelAtlas: noAtlas, prizeIndex: northernIndex(), env, roadAuthority: null },
    );
    if (!result.ok) throw new Error(result.error.message);
    const { candidates, selectedRouteId } = result.bundle;
    const notKept = [...new Set(candidates.flatMap(({ warnings }) => warnings.map(({ code }) => code).filter((code) => code.startsWith("kept-line"))))];
    return { seen, candidates, notKept, lead: candidates.find((candidate) => candidate.id === selectedRouteId)?.geometry };
  }
  const kept: ProviderRouteRequest = { ...loopRequest("balanced"), stops: [stop], keepLine: farms.geometry.filter((_, at) => at % 2 === 0) };
  const quick = (request: ProviderRouteRequest): ProviderRouteRequest => ({ ...request, options: { ...request.options, includeAlternatives: false } });

  it("leads with that same ride, and still offers others", async () => {
    const { seen, candidates, lead } = await plan(kept);
    expect(lead).toEqual(farms.geometry);
    expect(candidates.length).toBeGreaterThan(1);
    const follow = seen.find((asked) => asked.sketch !== undefined)!;
    expect(follow.stops).toEqual([stop]);
    expect(follow.discovery).toBeUndefined();
  });

  it("answers first with that ride alone, and looks for nothing else", async () => {
    const { seen, lead } = await plan(quick(kept));
    expect(lead).toEqual(farms.geometry);
    expect(seen.every((asked) => asked.sketch !== undefined)).toBe(true);
  });

  it("gives the ride back when its last stop goes", async () => {
    expect((await plan({ ...kept, stops: [] })).lead).toEqual(farms.geometry);
  });

  it("keeps leading with it when another ride has far more gravel", async () => {
    // Schwenksville, 2026-12-24: the ride just turned round was swapped for a gravelier one seconds later.
    const summary = mirrored.roadSummary!;
    const gravelly: ProviderCandidate = { ...mirrored, roadSummary: { ...summary, surfaceByRoadClassMeters: { "gravel|unclassified": summary.totalMeters * 0.3, "asphalt|unclassified": summary.totalMeters * 0.7 } } };
    const request = { ...kept, stops: [] };
    expect((await plan(loopRequest("balanced"), null, gravelly)).lead).toEqual(gravelly.geometry);
    const { candidates, lead } = await plan(request, farms, gravelly);
    expect(lead).toEqual(farms.geometry);
    expect(candidates.some((candidate) => candidate.geometry[5]!.lat === gravelly.geometry[5]!.lat)).toBe(true);
  });

  it("cuts off a dead end the ride picked up, and leads with the rest", async () => {
    // Philadelphia and Frederick, 2026-12-24: turned round, a one-way street added a stub, and another ride took its place.
    const at = Math.floor(farms.geometry.length / 3);
    const from = farms.geometry[at]!;
    const stub = Array.from({ length: 30 }, (_, step) => ({ lat: from.lat, lon: from.lon - 0.0002 * (step + 1) }));
    const stubbed: ProviderCandidate = { ...farms, geometry: [...farms.geometry.slice(0, at + 1), ...stub, ...stub.slice(0, -1).reverse(), ...farms.geometry.slice(at)] };
    expect(countDeadEndSpurs(stubbed.geometry)).toBe(1);
    let followed = 0;
    const request = { ...kept, stops: [] };
    const own = (): ProviderCandidate => { followed += 1; return followed % 2 === 1 ? stubbed : farms; };
    expect((await plan(request, own)).lead).toEqual(farms.geometry);
    expect(followed).toBe(2);
    expect((await plan(quick(request), own)).lead).toEqual(farms.geometry);
    // With the rider's own stop on it, a dead end may be the way there.
    followed = 0;
    await plan(kept, own);
    expect(followed).toBe(1);
    // One the ride had all along is a place the rider goes to: it stays.
    followed = 0;
    expect((await plan({ ...request, keepLine: resampleSketchCorridor(stubbed.geometry, MAX_PROVIDER_KEPT_LINE_POINTS) }, own)).lead).toEqual(stubbed.geometry);
    expect(followed).toBe(1);
  });

  it("plans a ride through the stop as before when that ride cannot be had", async () => {
    expect((await plan(kept, null)).lead).toEqual(mirrored.geometry);
    expect((await plan(quick(kept), null)).lead).toEqual(mirrored.geometry);
  });

  it("says so when it is another ride, and tells no answer from no way", async () => {
    expect((await plan(kept)).notKept).toEqual([]);
    expect((await plan(loopRequest("balanced"))).notKept).toEqual([]);
    for (const request of [kept, quick(kept)]) {
      expect((await plan(request, null)).notKept).toEqual(["kept-line-unanswered"]);
      expect((await plan(request, () => null)).notKept).toEqual(["kept-line-left"]);
      expect((await plan(request, () => { throw Object.assign(new Error("no way"), { code: "no-route" }); })).notKept).toEqual(["kept-line-left"]);
    }
  });
});
