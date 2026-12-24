import { beforeEach, describe, expect, it } from "vitest";

import {
  createAtlasGenerators,
  forgetSpurRoads,
  runFunGenerators,
  type AtlasGeneratorId,
  type FunGeneratorContext,
  type FunRouteMeasurement,
  type ProductionRoute,
} from "@/application/planner/atlas-generators";
import type {
  ProviderCandidate,
  ProviderRouteRequest,
} from "@/application/planner/route-provider";
import type { GravelAtlasCorridor } from "@/application/roads/gravel-atlas";
import type { Coordinate } from "@/domain/ride/types";

const ORIGIN: Coordinate = { lon: -75.5, lat: 40.5 };
const DESTINATION: Coordinate = { lon: -75.1, lat: 40.5 };

const REQUEST: ProviderRouteRequest = {
  requestId: "atlas-test",
  origin: ORIGIN,
  destination: DESTINATION,
  stops: [],
  shaping: [],
  profile: "motorcycle_adventure",
  avoidPolygons: [],
  options: {
    includeAlternatives: true,
    avoidHighways: false,
    tollPolicy: "allow-with-warning",
    surfacePreference: "dirt-preferred",
    roadCharacter: "balanced",
    vehicle: "motorcycle",
  },
};

function line(...points: Coordinate[]): readonly Coordinate[] {
  return points;
}

function corridor(
  id: string,
  overrides: Partial<GravelAtlasCorridor> = {},
): GravelAtlasCorridor {
  return {
    id,
    kind: "dirt",
    geometry: line(
      { lon: -75.36, lat: 40.5 },
      { lon: -75.3, lat: 40.55 },
      { lon: -75.24, lat: 40.5 },
    ),
    lengthMeters: 6_000,
    longestDirtRunMeters: 5_000,
    bendShare: 0.22,
    francoScore: 0.8,
    curvaturePerKm: 18,
    quality: 0.9,
    reversible: true,
    gradeMix: { grade1: 4_000, grade2: 2_000 },
    maxTrackGrade: 2,
    legalConfidence: 0.95,
    access: { legal: true, unknownRestrictionFlags: [], sandShare: 0 },
    seasonal: { closed: false, seasonalClosed: false, flags: [] },
    sourceIds: [id],
    areaHints: [],
    ...overrides,
  };
}

function measurement(overrides: Partial<FunRouteMeasurement> = {}): FunRouteMeasurement {
  return {
    fingerprint: "production",
    durationSeconds: 1_800,
    distanceMeters: 50_000,
    bendShare: 0.08,
    curvatureUnit: 0.2,
    backroadShare: 0.3,
    longestBendRunMeters: 400,
    ...overrides,
  };
}

const PRODUCTION: ProductionRoute = {
  id: "production",
  geometry: line(ORIGIN, DESTINATION),
  measurement: measurement(),
};

function context(
  request: ProviderRouteRequest = REQUEST,
  production: readonly ProductionRoute[] = [PRODUCTION],
): FunGeneratorContext {
  return { request, production };
}

function candidate(
  request: ProviderRouteRequest,
  overrides: Partial<ProviderCandidate> = {},
): ProviderCandidate {
  const anchors = request.roadSpans?.flatMap((span) => span.anchors) ?? request.shaping;
  return {
    providerId: "test",
    profile: request.profile,
    geometry: [request.origin, ...anchors, request.destination],
    distanceMeters: 55_000,
    durationSeconds: 1_950,
    roadSummary: {
      totalMeters: 55_000,
      surfaceByRoadClassMeters: {
        "gravel|tertiary": 18_000,
        "asphalt|tertiary": 37_000,
      },
      curvatureMeters: {},
      tollMeters: 0,
      roadRuns: [],
    },
    ...overrides,
  };
}

async function executeFirst(
  id: AtlasGeneratorId,
  corridors: readonly GravelAtlasCorridor[],
  request = REQUEST,
  answer?: (request: ProviderRouteRequest) => ProviderCandidate | null,
) {
  const generator = createAtlasGenerators(corridors).find((item) => item.id === id);
  expect(generator).toBeDefined();
  const probes = generator!.propose(context(request));
  expect(probes.length).toBeGreaterThan(0);
  const requests: ProviderRouteRequest[] = [];
  const execution = await probes[0]!.execute(async (probeRequest) => {
    requests.push(probeRequest);
    return answer?.(probeRequest) ?? candidate(probeRequest);
  });
  return { generator: generator!, probes, requests, execution };
}

describe("atlas dirt and backroad generators", () => {
  it("registers atlas ids before the existing family without changing its array", () => {
    const generators = createAtlasGenerators([corridor("dirt")]);
    expect(generators.map((generator) => generator.id)).toEqual([
      "gravel-prize",
      "backroad-stitch",
    ]);
  });

  it("builds ordered entry/mid/exit must spans and flat diagnostics", async () => {
    const result = await executeFirst("gravel-prize", [corridor("dirt")]);
    const request = result.requests[0]!;
    expect(request.roadSpans).toHaveLength(1);
    expect(request.roadSpans![0]!.mode).toBe("must");
    expect(request.roadSpans![0]!.anchors.length).toBeGreaterThanOrEqual(3);
    expect(request.roadSpans![0]!.corridor!.length).toBeLessThanOrEqual(256);
    expect(result.execution.candidate?.providerMetadata).toMatchObject({
      atlasCorridorIds: JSON.stringify(["dirt"]),
      observedUnpavedShare: expect.any(Number),
      addedMinutes: expect.any(Number),
    });
  });

  it("uses the fastest production route for the point-to-point cap", async () => {
    const slower = { ...PRODUCTION, id: "slower", measurement: measurement({ durationSeconds: 1_900 }) };
    const fastest = { ...PRODUCTION, id: "fastest", measurement: measurement({ durationSeconds: 1_500 }) };
    const generator = createAtlasGenerators([corridor("dirt", { lengthMeters: 2_000, longestDirtRunMeters: 2_000 })])[0]!;
    const probes = generator.propose(context(REQUEST, [slower, fastest]));
    const result = await probes[0]!.execute(async (probeRequest) =>
      candidate(probeRequest, { durationSeconds: 2_100 }),
    );
    expect(result.candidate).toBeNull();
    expect(result.note).toBe("time-cap");
  });

  it("rejects routes with no measured surface summary", async () => {
    const result = await executeFirst("gravel-prize", [corridor("dirt")], REQUEST, (request) =>
      candidate(request, { roadSummary: undefined }),
    );
    expect(result.execution.candidate).toBeNull();
    expect(result.execution.note).toBe("missing-unpaved-evidence");
  });

  it("does not count sand as unpaved value and rejects a known sand route", async () => {
    const result = await executeFirst("gravel-prize", [corridor("dirt")], REQUEST, (request) =>
      candidate(request, {
        roadSummary: {
          totalMeters: 55_000,
          surfaceByRoadClassMeters: {
            "sand|track": 1_000,
            "asphalt|tertiary": 54_000,
          },
          curvatureMeters: {},
          tollMeters: 0,
        },
      }),
    );
    expect(result.execution.candidate).toBeNull();
    expect(result.execution.note).toBe("sand-route");
  });

  it("filters illegal, closed, and rough corridors for street riders", () => {
    const streetRequest: ProviderRouteRequest = {
      ...REQUEST,
      options: {
        ...REQUEST.options,
        surfacePreference: "mixed",
        bike: { category: "street", maintainedGravel: "avoid", roughTracks: "avoid" },
      },
    };
    const generator = createAtlasGenerators([
      corridor("sand", { access: { legal: true, unknownRestrictionFlags: [], sandShare: 0.1 } }),
      corridor("closed", { seasonal: { closed: true, seasonalClosed: false, flags: [] } }),
      corridor("rough", { maxTrackGrade: 3 }),
      corridor("illegal", { access: { legal: false, unknownRestrictionFlags: ["private"], sandShare: 0 } }),
    ])[0]!;
    expect(generator.propose(context(streetRequest))).toEqual([]);
  });

  it("permits grade 3/4 only for dual-sport rough-track requests", () => {
    const rough = corridor("rough", { maxTrackGrade: 4, gradeMix: { grade4: 6_000 } });
    const street = {
      ...REQUEST,
      options: {
        ...REQUEST.options,
        bike: { category: "street" as const, maintainedGravel: "allow" as const, roughTracks: "avoid" as const },
      },
    };
    const dual = {
      ...REQUEST,
      options: {
        ...REQUEST.options,
        bike: { category: "dual-sport" as const, maintainedGravel: "allow" as const, roughTracks: "allow" as const },
      },
    };
    expect(createAtlasGenerators([rough])[0]!.propose(context(street))).toEqual([]);
    expect(createAtlasGenerators([rough])[0]!.propose(context(dual)).length).toBeGreaterThan(0);
  });

  it("skips authored itinerary geometry rather than rewriting it", () => {
    const authored = { ...REQUEST, stops: [{ lon: -75.3, lat: 40.5 }] };
    const generator = createAtlasGenerators([corridor("dirt")])[0]!;
    expect(generator.propose(context(authored))).toEqual([]);
  });

  it("rejects a loop that misses the requested lower time window", async () => {
    const loop = {
      ...REQUEST,
      destination: ORIGIN,
      discovery: { targetMinutes: 120, toleranceMinutes: 10 },
    };
    const result = await executeFirst("gravel-prize", [corridor("dirt")], loop, (request) =>
      candidate(request, { durationSeconds: 4_000 }),
    );
    expect(result.execution.candidate).toBeNull();
    expect(result.execution.note).toBe("loop-shortfall");
  });

  it("limits atlas proposals to two distinct sequences", () => {
    const generators = createAtlasGenerators([
      corridor("a", { geometry: line({ lon: -75.38, lat: 40.5 }, { lon: -75.33, lat: 40.55 }) }),
      corridor("b", { geometry: line({ lon: -75.3, lat: 40.55 }, { lon: -75.24, lat: 40.5 }) }),
      corridor("c", { geometry: line({ lon: -75.2, lat: 40.52 }, { lon: -75.16, lat: 40.5 }) }),
    ]);
    for (const generator of generators) {
      const probes = generator.propose(context());
      expect(probes.length).toBeLessThanOrEqual(2);
      expect(new Set(probes.map((probe) => probe.id)).size).toBe(probes.length);
      expect(probes.every((probe) => probe.maxProviderCalls >= 1 && probe.maxProviderCalls <= 2)).toBe(true);
    }
  });

  it("never proposes dead ends or corridors the router could not ride", () => {
    const dirt = corridor("dirt");
    const generator = createAtlasGenerators([
      corridor("dead-start", { entryLinks: 0, exitLinks: 2 }),
      corridor("dead-end", { entryLinks: 2, exitLinks: 0 }),
      corridor("unroutable", { routable: false }),
    ])[0]!;
    expect(generator.propose(context())).toEqual([]);
    expect(createAtlasGenerators([dirt, corridor("through", { entryLinks: 1, exitLinks: 3, routable: true })])[0]!.propose(context()).length).toBeGreaterThan(0);
  });

  it("rides a reversible corridor in the direction that costs the least connector", async () => {
    const backwards = corridor("flip", {
      reversible: true,
      geometry: line({ lon: -75.2, lat: 40.5 }, { lon: -75.3, lat: 40.52 }, { lon: -75.4, lat: 40.5 }),
    });
    const result = await executeFirst("gravel-prize", [backwards]);
    const anchors = result.requests[0]!.roadSpans![0]!.anchors;
    expect(anchors[0]!.lon).toBeLessThan(anchors.at(-1)!.lon);
  });

  it("retries with a narrower sequence that still fits once the first attempt overruns the time cap", async () => {
    const generator = createAtlasGenerators([
      corridor("strong", { geometry: line({ lon: -75.4, lat: 40.5 }, { lon: -75.36, lat: 40.52 }, { lon: -75.32, lat: 40.5 }), quality: 0.95, lengthMeters: 2_000, longestDirtRunMeters: 2_000 }),
      corridor("weak", { geometry: line({ lon: -75.28, lat: 40.5 }, { lon: -75.24, lat: 40.52 }, { lon: -75.2, lat: 40.5 }), quality: 0.3, lengthMeters: 2_000, longestDirtRunMeters: 2_000 }),
    ])[0]!;
    const probe = generator.propose(context())[0]!;
    expect(probe.maxProviderCalls).toBe(2);
    const spanCounts: number[] = [];
    const execution = await probe.execute(async (request) => {
      spanCounts.push(request.roadSpans!.length);
      return candidate(request, { durationSeconds: spanCounts.length === 1 ? 2_500 : 1_900 });
    });
    expect(spanCounts).toEqual([2, 1]);
    expect(execution.candidate).not.toBeNull();
    expect(execution.candidate?.providerMetadata?.["atlasCorridorIds"]).toBe(JSON.stringify(["strong"]));
    expect(execution.sourceIds).toEqual(["strong"]);
  });

  it("measures detours against the fastest route: far corridors are ignored, near ones are ridden in travel order", () => {
    const far = corridor("far", { geometry: line({ lon: -75.4, lat: 40.7 }, { lon: -75.3, lat: 40.72 }, { lon: -75.2, lat: 40.7 }) });
    expect(createAtlasGenerators([far])[0]!.propose(context())).toEqual([]);
    const near = corridor("near", {
      reversible: true,
      lengthMeters: 3_000,
      longestDirtRunMeters: 3_000,
      geometry: line({ lon: -75.25, lat: 40.505 }, { lon: -75.3, lat: 40.51 }, { lon: -75.35, lat: 40.505 }),
    });
    const probe = createAtlasGenerators([near])[0]!.propose(context())[0]!;
    expect(probe.id).toContain("near");
    expect(probe.forecast.addedSeconds).not.toBeNull();
  });
});

it("offers atlas dirt for Mixed loops, while leaving Mixed point-to-point alone", () => {
  const mixed: ProviderRouteRequest = { ...REQUEST, destination: ORIGIN, discovery: { targetMinutes: 60, toleranceMinutes: 9 }, options: { ...REQUEST.options, surfacePreference: "mixed" } };
  const generator = createAtlasGenerators([corridor("near")])[0]!;
  expect(generator.propose(context(mixed)).length).toBeGreaterThan(0);
  expect(generator.propose(context({ ...mixed, discovery: undefined, destination: DESTINATION }))).toEqual([]);
});

it("calibrates a short atlas loop toward a longer corridor sequence instead of discarding the dirt", async () => {
  const loop: ProviderRouteRequest = { ...REQUEST, destination: ORIGIN, discovery: { targetMinutes: 60, toleranceMinutes: 9 } };
  const generator = createAtlasGenerators([
    corridor("one", { lengthMeters: 8000, geometry: line({ lon: -75.49, lat: 40.51 }, { lon: -75.46, lat: 40.55 }, { lon: -75.43, lat: 40.51 }) }),
    corridor("two", { lengthMeters: 8000, geometry: line({ lon: -75.43, lat: 40.51 }, { lon: -75.40, lat: 40.55 }, { lon: -75.37, lat: 40.51 }) }),
    corridor("three", { lengthMeters: 8000, geometry: line({ lon: -75.37, lat: 40.51 }, { lon: -75.34, lat: 40.55 }, { lon: -75.31, lat: 40.51 }) }),
  ])[0]!;
  const probe = generator.propose(context(loop))[0]!;
  let calls = 0;
  const result = await probe.execute(async (request) => candidate(request, { durationSeconds: ++calls === 1 ? 35 * 60 : 60 * 60 }));
  expect(calls).toBeGreaterThan(1);
  expect(result.candidate?.durationSeconds).toBe(60 * 60);
});

describe("dead-end atlas roads (live QA 2026-12-13: Mixed loops came back 1% unpaved)", () => {
  beforeEach(() => forgetSpurRoads());
  const loop: ProviderRouteRequest = { ...REQUEST, destination: ORIGIN, discovery: { targetMinutes: 60, toleranceMinutes: 9 } };
  const roads = (): GravelAtlasCorridor[] => [
    corridor("gated", { lengthMeters: 8000, geometry: line({ lon: -75.49, lat: 40.51 }, { lon: -75.46, lat: 40.55 }, { lon: -75.43, lat: 40.51 }) }),
    corridor("two", { lengthMeters: 8000, geometry: line({ lon: -75.43, lat: 40.51 }, { lon: -75.40, lat: 40.55 }, { lon: -75.37, lat: 40.51 }) }),
    corridor("three", { lengthMeters: 8000, geometry: line({ lon: -75.37, lat: 40.51 }, { lon: -75.34, lat: 40.55 }, { lon: -75.31, lat: 40.51 }) }),
  ];
  // The router rides the gated road to its top, turns round on it and comes
  // back the same way before going on.
  const spur = (request: ProviderRouteRequest): ProviderCandidate => {
    const ridden = candidate(request, { durationSeconds: 3600 });
    const top = ridden.geometry.findIndex(point => point.lon === -75.46 && point.lat === 40.55);
    const turn = { lon: -75.4645, lat: 40.544 };
    return { ...ridden, geometry: [...ridden.geometry.slice(0, top + 1), turn, ...ridden.geometry.slice(top)] };
  };
  const usesGated = (request: ProviderRouteRequest): boolean =>
    request.roadSpans?.some(span => span.anchors.some(point => point.lon === -75.46 && point.lat === 40.55)) ?? false;

  it("drops the road that ends in a turnaround and tries the next tour without it", async () => {
    const probe = createAtlasGenerators(roads())[0]!.propose(context(loop))[0]!;
    const sent: ProviderRouteRequest[] = [];
    const result = await probe.execute(async (request) => {
      sent.push(request);
      return usesGated(request) ? spur(request) : candidate(request, { durationSeconds: 3600 });
    });
    expect(usesGated(sent[0]!)).toBe(true);
    expect(sent.length).toBe(2);
    expect(usesGated(sent[1]!)).toBe(false);
    expect(result.note).toBe("ok");
    expect(result.candidate).not.toBeNull();
  });

  it("remembers the road for the next plan, so it is not ridden into again", async () => {
    const first = createAtlasGenerators(roads())[0]!.propose(context(loop))[0]!;
    await first.execute(async (request) => usesGated(request) ? spur(request) : candidate(request, { durationSeconds: 3600 }));
    const sent: ProviderRouteRequest[] = [];
    const next = createAtlasGenerators(roads())[0]!.propose(context(loop))[0]!;
    await next.execute(async (request) => { sent.push(request); return candidate(request, { durationSeconds: 3600 }); });
    expect(sent.some(usesGated)).toBe(false);
  });

  it("keeps a banned road out of every later try, not just the next one", async () => {
    const probe = createAtlasGenerators(roads(), 3)[0]!.propose(context(loop))[0]!;
    const sent: ProviderRouteRequest[] = [];
    await probe.execute(async (request) => {
      sent.push(request);
      if (sent.length === 1) return spur(request);
      return null; // no path: the next try must still leave the gated road out
    });
    expect(sent.length).toBe(3);
    expect(sent.slice(1).some(usesGated)).toBe(false);
  });

  it("does not blame a road when the turnaround was on a nearby side road", async () => {
    const probe = createAtlasGenerators(roads())[0]!.propose(context(loop))[0]!;
    await probe.execute(async (request) => {
      const ridden = candidate(request, { durationSeconds: 3600 });
      if (!usesGated(request)) return ridden;
      // Out and back on a side road 1 km east of the gated road's top.
      const top = ridden.geometry.findIndex(point => point.lon === -75.46 && point.lat === 40.55);
      const side = [{ lon: -75.452, lat: 40.551 }, { lon: -75.448, lat: 40.552 }, { lon: -75.452, lat: 40.551 }, { lon: -75.46, lat: 40.55 }];
      return { ...ridden, geometry: [...ridden.geometry.slice(0, top + 1), ...side, ...ridden.geometry.slice(top + 1)] };
    });
    const sent: ProviderRouteRequest[] = [];
    await createAtlasGenerators(roads())[0]!.propose(context(loop))[0]!.execute(async (request) => { sent.push(request); return candidate(request, { durationSeconds: 3600 }); });
    expect(usesGated(sent[0]!)).toBe(true);
  });

  it("reports the turnaround when no other tour is left", async () => {
    const probe = createAtlasGenerators([roads()[0]!])[0]!.propose(context(loop))[0]!;
    const result = await probe.execute(async (request) => spur(request));
    expect(result.candidate).toBeNull();
    expect(result.note).toBe("dead-end-spur");
  });
});

it("reports unknown surface in the denominator instead of inflating observed dirt", async () => {
  const result = await executeFirst("gravel-prize", [corridor("known-road")], REQUEST, request => candidate(request, {
    roadSummary: { totalMeters: 10000, surfaceByRoadClassMeters: { "gravel|track": 2000, "missing|unclassified": 8000 }, curvatureMeters: {}, tollMeters: 0 },
  }));
  expect(result.execution.candidate?.providerMetadata?.["observedUnpavedShare"]).toBe(0.2);
});

it("keeps nonreversible atlas loop corridors in their legal direction", async () => {
  const road = corridor("one-way", { reversible: false });
  const loop: ProviderRouteRequest = { ...REQUEST, destination: ORIGIN, discovery: { targetMinutes: 60, toleranceMinutes: 9 } };
  const result = await executeFirst("gravel-prize", [road], loop, request => candidate(request, { durationSeconds: 3600 }));
  expect(result.requests[0]!.roadSpans![0]!.anchors[0]).toEqual(road.geometry[0]);
  expect(result.requests[0]!.roadSpans![0]!.anchors.at(-1)).toEqual(road.geometry.at(-1));
  expect(result.requests[0]!.roadSpans![0]!.direction).toBe("forward");
});

it.each(["pavement", "mostly-pavement"] as const)("never adds dirt tours to a %s loop", surface => {
  const loop: ProviderRouteRequest = { ...REQUEST, destination: ORIGIN, discovery: { targetMinutes: 60, toleranceMinutes: 9 }, options: { ...REQUEST.options, surfacePreference: surface } };
  expect(createAtlasGenerators([corridor("near")])[0]!.propose(context(loop))).toEqual([]);
});

it.each([
  { access: { legal: false, unknownRestrictionFlags: [], sandShare: 0 } },
  { seasonal: { closed: true, seasonalClosed: false, flags: [] } },
  { routable: false },
  { exitLinks: 0 },
  { maxTrackGrade: 4 },
])("never proposes a dirt loop through a prohibited corridor: %j", forbidden => {
  const loop: ProviderRouteRequest = { ...REQUEST, destination: ORIGIN, discovery: { targetMinutes: 60, toleranceMinutes: 9 } };
  expect(createAtlasGenerators([corridor("forbidden", forbidden)])[0]!.propose(context(loop))).toEqual([]);
});

it("leaves the existing short-loop behavior of paved backroad probes unchanged", async () => {
  const loop: ProviderRouteRequest = { ...REQUEST, destination: ORIGIN, discovery: { targetMinutes: 60, toleranceMinutes: 9 }, options: { ...REQUEST.options, surfacePreference: "pavement", roadCharacter: "curvy" } };
  const result = await executeFirst("backroad-stitch", [
    corridor("backroad-one", { kind: "backroad", geometry: line({ lon: -75.49, lat: 40.5 }, { lon: -75.46, lat: 40.51 }) }),
    corridor("backroad-two", { kind: "backroad", geometry: line({ lon: -75.46, lat: 40.51 }, { lon: -75.43, lat: 40.5 }) }),
  ], loop, request => candidate(request, { durationSeconds: 35 * 60 }));
  expect(result.requests).toHaveLength(1);
  expect(result.execution.note).toBe("loop-shortfall");
});

describe("tours for \"Some gravel\" and for asking again", () => {
  beforeEach(() => forgetSpurRoads());
  const loop: ProviderRouteRequest = { ...REQUEST, destination: ORIGIN, discovery: { targetMinutes: 60, toleranceMinutes: 9 } };
  // Long enough that an hour holds one of them, not all.
  const near = (id: string, lon: number, lat = 40.51) => corridor(id, { lengthMeters: 24_000, geometry: line({ lon, lat }, { lon: lon + 0.03, lat: lat + 0.04 }, { lon: lon + 0.06, lat }) });
  const roads = () => [near("east", -75.49), near("further-east", -75.43), near("west", -75.57), near("north", -75.53, 40.55)];
  const first = (variation?: number, calls?: number) =>
    createAtlasGenerators(roads(), calls)[0]!.propose(context(variation === undefined ? loop : { ...loop, discovery: { ...loop.discovery!, variation } }));

  it("asks again with gravel roads the first tour did not take", () => {
    const [again] = first(1);
    expect(again).toBeDefined();
    expect(again!.sourceIds.some(id => first()[0]!.sourceIds.includes(id))).toBe(false);
  });

  it("strings the same roads differently when there are no others", () => {
    const few = roads().slice(0, 2).map(road => ({ ...road, lengthMeters: 8000 }));
    const tour = (variation: number) => createAtlasGenerators(few)[0]!.propose(context({ ...loop, discovery: { ...loop.discovery!, variation } }))[0];
    expect(tour(1)).toBeDefined();
    expect(tour(1)!.id).not.toBe(tour(0)!.id);
  });

  it("spends more calls on a second search that shares no road with the first", () => {
    expect(first(undefined, 4)).toHaveLength(1);
    const [one, two] = first(undefined, 8);
    expect(one!.maxProviderCalls + two!.maxProviderCalls).toBeLessThanOrEqual(8);
    expect(two!.sourceIds.some(id => one!.sourceIds.includes(id))).toBe(false);
  });

  it("looks for both at once, and does not wait for the second when the first is good", async () => {
    let asked = 0;
    let dropped = 0;
    const report = await runFunGenerators({
      context: context(loop, []),
      generators: createAtlasGenerators(roads(), 8),
      provider: {
        id: "test",
        capabilities: () => ({ profiles: [], supportsAlternatives: true, supportsAvoidPolygons: true }),
        candidates: (request, signal) => {
          asked += 1;
          if (asked === 1) return Promise.resolve({ candidates: [candidate(request, { durationSeconds: 3600 })] });
          return new Promise((_resolve, reject) => signal.addEventListener("abort", () => { dropped += 1; reject(new Error("aborted")); }));
        },
      },
      budget: { maxProviderCalls: 8, deadlineMs: 5_000 },
      allocation: "fixed", signal: new AbortController().signal, duplicateSimilarityThreshold: 0.8, firstOnly: true,
      verify: async () => ({ eligible: true, measurement: measurement() }),
    });
    expect(asked).toBe(2);
    expect(dropped).toBe(1);
    expect(report.pool).toHaveLength(1);
  });
});
