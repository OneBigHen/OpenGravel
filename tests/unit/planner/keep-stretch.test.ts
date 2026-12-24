import { describe, expect, it } from "vitest";

import { createMemoryGeometryStore } from "@/application/geometry/memory-geometry-store";
import { buildProviderRequest } from "@/application/planner/build-plan-request";
import { cutLine, fewerPoints, heldAgainst, placesAlong, stretchOn, stretchWorthKeeping, throughKept } from "@/application/planner/keep-stretch";
import { authorRoadSpan, moveRoadSpan } from "@/application/planner/road-span-authoring";
import { chainage } from "@/application/ride-session/rejoin-splice";
import { haversine } from "@/domain/geometry/analysis";
import { applyRideCommand } from "@/domain/ride/reducer";
import { createRideDocument, defaultRideIntent } from "@/domain/ride/create";
import { newCommandId, newRideId, type PointId, type RoadSpanId } from "@/domain/ride/ids";
import type { Coordinate, RideDocument } from "@/domain/ride/types";
import type { RouteInstruction } from "@/domain/route/types";

const at = (x: number, y: number): Coordinate => ({ lon: -76 + x * 0.001, lat: 40.6 + y * 0.001 });
const steps = (from: Coordinate, to: Coordinate, count = 40): Coordinate[] => Array.from({ length: count }, (_, index) => ({ lon: from.lon + ((to.lon - from.lon) * index) / count, lat: from.lat + ((to.lat - from.lat) * index) / count }));
/** A square loop, about 5.5 mi (east) and 6.9 mi (north) on a side, one vertex every 200 m or so. */
const SQUARE = [...steps(at(0, 0), at(100, 0)), ...steps(at(100, 0), at(100, 100)), ...steps(at(100, 100), at(0, 100)), ...steps(at(0, 100), at(0, 0)), at(0, 0)];
const EAST_SIDE = [...steps(at(100, 20), at(100, 80)), at(100, 80)];
const span = { id: "span_1" as RoadSpanId, direction: "forward" as const, anchorRefs: [EAST_SIDE[0]!, EAST_SIDE.at(-1)!] };
const turn = (geometryIndex: number, roadName: string): RouteInstruction => ({ text: "", distanceMeters: 0, durationSeconds: 0, geometryIndex, roadName } as unknown as RouteInstruction);

describe("a ride against a kept stretch", () => {
  it("keeps it when it rides all of it the same way round", () => {
    expect(heldAgainst(span, EAST_SIDE, SQUARE).verdict).toBe("kept");
  });

  it("is not kept when the same road is ridden the other way", () => {
    const back = heldAgainst(span, EAST_SIDE, [...SQUARE].reverse());
    expect(back.verdict).toBe("partly");
    expect(back.coveredMeters / back.totalMeters).toBeGreaterThan(0.9);
  });

  it("tells part of it from none of it", () => {
    const half = [...steps(at(0, 50), at(100, 50)), ...steps(at(100, 50), at(100, 100)), at(100, 100)];
    expect(heldAgainst(span, EAST_SIDE, half)).toMatchObject({ verdict: "partly" });
    expect(heldAgainst(span, EAST_SIDE, steps(at(0, 50), at(200, 50))).verdict).toBe("lost");
    expect(heldAgainst(span, EAST_SIDE, steps(at(-300, 0), at(-300, 100))).verdict).toBe("lost");
  });

  it("is not kept by a ride that leaves the road in the middle for another one beside it", () => {
    const detour = [...steps(at(0, 0), at(100, 0)), ...steps(at(100, 0), at(100, 40)), ...steps(at(100, 40), at(120, 40)), ...steps(at(120, 40), at(120, 60)), ...steps(at(120, 60), at(100, 60)), ...steps(at(100, 60), at(100, 100)), at(100, 100)];
    expect(heldAgainst(span, EAST_SIDE, detour).verdict).toBe("partly");
  });

  it("is kept once it is ridden the right way, even when part of it was ridden backwards before", () => {
    const [south, north] = [at(100, 20), at(100, 80)];
    const backThenForth = [...steps(at(200, 80), north), ...steps(north, south), ...steps(south, at(90, 20)), ...steps(at(90, 20), south), ...steps(south, north), ...steps(north, at(200, 80)), at(200, 80)];
    expect(heldAgainst(span, EAST_SIDE, backThenForth).verdict).toBe("kept");
    // The same ride without the second pass only ever goes against it.
    expect(heldAgainst(span, EAST_SIDE, backThenForth.slice(0, 120)).verdict).toBe("partly");
  });

  it("is not fooled by a line with few points that goes in and comes straight back out", () => {
    const [south, middle] = [at(100, 20), at(100, 50)];
    expect(heldAgainst(span, EAST_SIDE, [at(100, 0), south, middle, south, at(100, 0)]).verdict).toBe("partly");
  });

  it("says unknown, never kept, when the stretch itself cannot be read", () => {
    expect(heldAgainst(span, null, SQUARE).verdict).toBe("unknown");
  });
});

describe("the road worth keeping", () => {
  /** The east side sways in 100 m wide bends; the others run straight. */
  const sway = Array.from({ length: 800 }, (_, index) => ({ lon: at(100, 0).lon + 0.0012 * Math.sin(index / 8), lat: at(0, index / 8).lat }));
  const bendy = [...SQUARE.slice(0, 40), ...sway, ...SQUARE.slice(80)];
  const [mountain, ridge, home] = [40, 840, 880];
  const instructions = [turn(0, "Valley Road"), turn(mountain, "Mountain Road"), turn(ridge, "Ridge Road"), turn(home, "Home Street")];

  it("offers the named road with the most bends, in the ride's own metres", () => {
    const found = stretchWorthKeeping({ line: bendy, instructions, taste: "curvy" })!;
    expect(found.name).toMatch(/^Mountain/);
    expect(found.fromMeters).toBeCloseTo(chainage(bendy)[mountain]!, 0);
    expect(found.toMeters).toBeCloseTo(chainage(bendy)[ridge]!, 0);
  });

  it("offers the road with the most miles off pavement to a rider who asked for that", () => {
    const total = chainage(bendy).at(-1)!;
    const [from, to] = [(chainage(bendy)[ridge]! + 500) / total, (chainage(bendy)[home]! - 500) / total];
    const surfaceRuns = [{ kind: "paved", from: 0, to: from }, { kind: "gravel", from, to }, { kind: "paved", from: to, to: 1 }];
    expect(stretchWorthKeeping({ line: bendy, instructions, surfaceRuns, taste: "dirt" })!.name).toMatch(/^Ridge/);
  });

  it("still offers a stretch where no road has a name, and nothing on a ride too short to have a part", () => {
    expect(stretchWorthKeeping({ line: bendy, taste: "curvy" })!.name).toBe("this stretch");
    expect(stretchWorthKeeping({ line: SQUARE.slice(0, 10), taste: "curvy" })).toBeNull();
  });
});

describe("finding a kept stretch on a ride", () => {
  it("finds both ends where it was cut", () => {
    const found = stretchOn(SQUARE, EAST_SIDE)!;
    const cut = cutLine(SQUARE, chainage(SQUARE), found.fromMeters, found.toMeters);
    expect(haversine(cut[0]!, EAST_SIDE[0]!)).toBeLessThan(5);
    expect(haversine(cut.at(-1)!, EAST_SIDE.at(-1)!)).toBeLessThan(5);
  });

  it("is not on a ride that goes the other way or somewhere else", () => {
    expect(stretchOn([...SQUARE].reverse(), EAST_SIDE)).toBeNull();
    expect(stretchOn(steps(at(-300, 0), at(-300, 100)), EAST_SIDE)).toBeNull();
  });

  it("takes the pass that has the whole stretch when the ride goes by its start twice", () => {
    const twice = [...steps(at(200, 20), at(100, 20)), ...steps(at(100, 20), at(0, 20)), ...SQUARE];
    const found = stretchOn(twice, EAST_SIDE)!;
    const cut = cutLine(twice, chainage(twice), found.fromMeters, found.toMeters);
    expect(haversine(cut.at(-1)!, EAST_SIDE.at(-1)!)).toBeLessThan(5);
  });
});

describe("a stretch in few enough points to send", () => {
  it("keeps its ends and its bends, and leaves a short line alone", () => {
    const winding = Array.from({ length: 4_000 }, (_, index) => ({ lon: -76 + 0.0012 * Math.sin(index / 60), lat: 40.6 + index * 0.00002 }));
    const fewer = fewerPoints(winding);
    expect(fewer.length).toBeLessThanOrEqual(256);
    expect([fewer[0], fewer.at(-1)]).toEqual([winding[0], winding.at(-1)]);
    expect(Math.abs(chainage(fewer).at(-1)! - chainage(winding).at(-1)!)).toBeLessThan(20);
    expect(heldAgainst({ ...span, anchorRefs: [winding[0]!, winding.at(-1)!] }, fewer, winding).verdict).toBe("kept");
    expect(fewerPoints(EAST_SIDE)).toBe(EAST_SIDE);
  });
});

describe("the places a loop goes through", () => {
  const must = { mode: "must" as const, direction: "forward" as const, anchors: span.anchorRefs, corridor: EAST_SIDE };

  it("goes along the stretch in its own direction, close enough together to stay on it", () => {
    const places = throughKept(at(0, 0), [], [must]);
    expect(places.length).toBeGreaterThanOrEqual(4);
    expect(places[0]).toEqual(EAST_SIDE[0]);
    expect(haversine(places.at(-1)!, EAST_SIDE.at(-1)!)).toBeLessThan(1);
  });

  it("puts a stop where the loop is shortest, never inside the stretch, and never sends more than eight places", () => {
    const [before, after] = [at(60, 0), at(60, 100)];
    const places = throughKept(at(0, 0), [before, after], [must]);
    expect(places[0]).toEqual(before);
    expect(places.at(-1)).toEqual(after);
    expect(places.length).toBeLessThanOrEqual(8);
    const seven = Array.from({ length: 7 }, (_, index) => at(index * 10, 0));
    expect(throughKept(at(0, 0), seven, [must])).toEqual(seven);
  });

  it("leaves the places alone when nothing is kept", () => {
    expect(throughKept(at(0, 0), [at(1, 1)], [{ ...must, mode: "avoid" }])).toEqual([at(1, 1)]);
  });

  it("spreads its places over the stretch, both ends included", () => {
    expect(placesAlong(EAST_SIDE, 5)).toHaveLength(5);
    expect(placesAlong(EAST_SIDE.slice(0, 2), 5)).toHaveLength(2);
  });
});

describe("keeping a stretch in the ride", () => {
  const start = (coordinate: Coordinate) => ({ id: "pt_start" as PointId, kind: "start" as const, coordinate, provenance: { type: "map" as const, selectedAt: "2026-12-24T12:00:00.000Z" } });
  const loop = (): RideDocument => {
    const document = createRideDocument({ rideId: newRideId() });
    return { ...document, intent: { ...defaultRideIntent(), shape: "loop", start: start(at(0, 0)), finish: null, time: { kind: "budget", targetMinutes: 120, toleranceMinutes: 15 } } };
  };
  const keeping = async () => {
    const store = createMemoryGeometryStore();
    let document = loop();
    const dispatch: Parameters<typeof authorRoadSpan>[0]["dispatch"] = (command) => { const result = applyRideCommand(document, command); if (result.outcome === "applied") document = result.document; return result; };
    const made = await authorRoadSpan({ document, geometry: EAST_SIDE, anchors: placesAlong(EAST_SIDE, 8), direction: "forward", mode: "must", geometryStore: store, dispatch, name: "Mountain Rd" });
    return { store, dispatch, made, now: () => document };
  };

  it("sends the loop through it as a condition and as places", async () => {
    const { store, now } = await keeping();
    const built = await buildProviderRequest(now().intent, { resolveGeometry: async (ref) => (await store.get(ref))?.payload ?? null, profileFor: () => "motorcycle_twisty" });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.request.roadSpans).toHaveLength(1);
    expect(built.request.stops.length).toBeGreaterThanOrEqual(4);
    expect(now().intent.stops).toEqual([]);
  });

  it("moves its ends as one step the rider can take back", async () => {
    const { store, dispatch, now } = await keeping();
    const before = now();
    const shorter = EAST_SIDE.slice(5, 30);
    expect(await moveRoadSpan({ document: before, spanId: before.intent.roadSpans[0]!.id, geometry: shorter, anchors: placesAlong(shorter, 8), geometryStore: store, dispatch, name: "Ridge Rd" })).toBe(true);
    const [moved] = now().intent.roadSpans;
    expect(moved).toMatchObject({ mode: "must", label: "Ridge Rd" });
    expect(moved!.anchorRefs[0]).toEqual(shorter[0]);
    expect((await store.get(before.intent.roadSpans[0]!.geometryRef))).not.toBeNull();
    expect(now().revision).toBe(before.revision + 1);
  });

  it("stays for the next loop from the same place, and goes when the rider starts somewhere else", async () => {
    const { now } = await keeping();
    const from = (coordinate: Coordinate): number => {
      const document = now();
      const result = applyRideCommand(document, { type: "ride.loopFrom", commandId: newCommandId(), rideId: document.rideId, baseRevision: document.revision, source: "map", label: "Loop", start: start(coordinate) });
      return result.outcome === "applied" ? result.document.intent.roadSpans.length : -1;
    };
    expect(from(at(5, 5))).toBe(1);
    expect(from(at(500, 500))).toBe(0);
  });
});
