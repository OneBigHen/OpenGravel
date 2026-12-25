import { describe, expect, it, vi } from "vitest";

import { createMemoryGeometryStore } from "@/application/geometry/memory-geometry-store";
import { openAroundMiles, saveMiles } from "@/application/library/miles-ride";
import { bestMilesOf, milesLine, milesToKeep, moveMiles, riddenLine } from "@/application/ride-metrics/best-miles";
import { chainage } from "@/application/ride-session/rejoin-splice";
import { haversine, pointToSegmentDistanceMeters } from "@/domain/geometry/analysis";
import { applyRideCommand } from "@/domain/ride/reducer";
import { newCommandId, newPointId, newRideId } from "@/domain/ride/ids";
import { isMilesRide } from "@/domain/ride/miles-ride";
import type { Coordinate, RideDocument } from "@/domain/ride/types";
import type { RouteInstruction } from "@/domain/route/types";
import { HIDE_ZONE_METERS } from "@/domain/sharing/privacy";
import { minutesAlong } from "@/ui/next/useRideAsk";

const at = (x: number, y: number): Coordinate => ({ lon: -76 + x * 0.001, lat: 40.6 + y * 0.001 });
const steps = (from: Coordinate, to: Coordinate, count = 200): Coordinate[] => Array.from({ length: count }, (_, index) => ({ lon: from.lon + ((to.lon - from.lon) * index) / count, lat: from.lat + ((to.lat - from.lat) * index) / count }));
/** A loop of about 25 mi; its east side sways in wide bends for 6.9 mi. */
const SWAY = Array.from({ length: 800 }, (_, index) => ({ lon: at(100, 0).lon + 0.0012 * Math.sin(index / 8), lat: at(0, index / 8).lat }));
const LOOP = [...steps(at(0, 0), at(100, 0)), ...SWAY, ...steps(at(100, 100), at(0, 100)), ...steps(at(0, 100), at(0, 0)), at(0, 0)];
const turn = (geometryIndex: number, roadName: string): RouteInstruction => ({ text: "", type: "turn", distanceMeters: 0, durationSeconds: 0, geometryIndex, roadName });
const PLAN = { line: LOOP, instructions: [turn(0, "Valley Road"), turn(200, "Mountain Road"), turn(1000, "Ridge Road"), turn(1200, "Home Street")] };
/** The same roads as a phone records them: a few metres off, and standing still for a while. */
const TRACE = [...LOOP.slice(0, 300), ...Array.from({ length: 60 }, () => LOOP[300]!), ...LOOP.slice(300)].map(({ lon, lat }, index) => ({ lon: lon + 0.00003 * Math.sin(index), lat: lat + 0.00003 * Math.cos(index * 1.7) }));

describe("the best miles of a ride that was ridden", () => {
  it("are the plan's best road, by name, on the road as it was ridden", () => {
    const best = bestMilesOf(TRACE, PLAN)!;
    expect(best.name).toMatch(/^Mountain/);
    const line = riddenLine(TRACE);
    const chain = chainage(line);
    const from = line[chain.findIndex((meters) => meters >= best.fromMeters)]!;
    expect(haversine(from, LOOP[200]!)).toBeLessThan(100);
  });

  it("keep their name on a trace with a fix every 140 m that cuts the bends", () => {
    const sparse = LOOP.filter((_, index) => index % 10 === 3).map(({ lon, lat }, index) => ({ lon: lon + 0.00006 * Math.sin(index * 2.3), lat: lat + 0.00006 * Math.cos(index * 1.7) }));
    expect(bestMilesOf(sparse, PLAN)?.name).toMatch(/^Mountain/);
  });

  it("are not that road when it was ridden the other way", () => {
    const best = bestMilesOf([...TRACE].reverse(), PLAN);
    expect(best?.name ?? null).toBeNull();
  });

  it("have no name when nobody knows it, and are still where it bends", () => {
    const best = bestMilesOf(TRACE, null)!;
    expect(best.name).toBeNull();
    const cut = milesLine(milesToKeep(TRACE, best)!);
    expect(cut.every(({ lon }) => Math.abs(lon - at(100, 0).lon) < 0.03)).toBe(true);
  });

  it("are not a road that was planned and then left out", () => {
    // Straight across the middle instead of up the east side.
    const short = [...steps(at(0, 0), at(50, 0)), ...steps(at(50, 0), at(50, 100)), ...steps(at(50, 100), at(0, 100)), ...steps(at(0, 100), at(0, 0)), at(0, 0)];
    expect(bestMilesOf(short, PLAN)?.name ?? null).toBeNull();
  });

  it("are not offered on a ride too short to have any", () => {
    expect(bestMilesOf(steps(at(0, 0), at(30, 0)), null)).toBeNull();
    expect(milesToKeep([at(0, 0)], null)).toBeNull();
  });

  it("cannot be moved to where the ride began or ended, nor past the rider's home", () => {
    const line = riddenLine(LOOP);
    const total = chainage(line).at(-1)!;
    const home = at(100, 50);
    for (const homes of [[], [home]]) {
      let miles = milesToKeep(LOOP, { name: "Valley Rd", fromMeters: 0, toMeters: 12_000 }, homes)!;
      miles = moveMiles(moveMiles(miles, "from", -1), "to", total + 1);
      const cut = milesLine(miles);
      for (const own of [LOOP[0]!, LOOP.at(-1)!, ...homes]) expect(Math.min(...cut.map((point) => haversine(own, point)))).toBeGreaterThan(HIDE_ZONE_METERS - 1);
    }
  });

  it("never run past the rider's home between two fixes far apart", () => {
    // No signal for 1.6 km either side of a house on the best road.
    const home = LOOP[600]!;
    const gap = LOOP.filter((point) => haversine(home, point) > 800);
    const miles = milesToKeep(gap, bestMilesOf(LOOP, PLAN), [home])!;
    const cut = milesLine(moveMiles(moveMiles(miles, "from", -1), "to", 999_999));
    for (let index = 1; index < cut.length; index += 1) expect(pointToSegmentDistanceMeters(home, cut[index - 1]!, cut[index]!)).toBeGreaterThan(HIDE_ZONE_METERS);
  });

  it("keep their two ends apart", () => {
    const miles = milesToKeep(LOOP, bestMilesOf(LOOP, PLAN))!;
    const pushed = moveMiles(miles, "from", miles.mostMeters);
    expect(pushed.toMeters - pushed.fromMeters).toBeGreaterThan(700);
    expect(pushed.toMeters).toBe(miles.toMeters);
  });

  it("are looked for again when what was stored makes no sense", () => {
    expect(milesToKeep(LOOP, { name: "X", fromMeters: 5, toMeters: 9_999_999 })?.name).toBeNull();
    expect(milesToKeep(LOOP, { name: "X", fromMeters: Number.NaN, toMeters: 1 })?.name).toBeNull();
  });
});

describe("a ride built around them", () => {
  const line = milesLine(milesToKeep(LOOP, bestMilesOf(LOOP, PLAN))!);
  const start = (coordinate: Coordinate) => ({ id: newPointId(), kind: "start" as const, coordinate, provenance: { type: "map-pin" as const } }) as never;
  const loopFrom = (document: RideDocument, coordinate: Coordinate) => {
    const result = applyRideCommand(document, { type: "ride.loopFrom", commandId: newCommandId(), rideId: document.rideId, baseRevision: document.revision, source: "map", label: "Loop", start: start(coordinate) });
    if (result.outcome !== "applied") throw new Error(result.outcome);
    return result.document;
  };
  async function opened(): Promise<{ document: RideDocument; marked: string | undefined }> {
    const storage = new Map<string, string>();
    const createDerivative = vi.fn(async (_kind: string, _id: string, document: RideDocument, options?: { title?: string | null }) => ({ ...document, rideId: newRideId(), title: options?.title ?? null }));
    const document = await openAroundMiles({ name: " Mountain Rd ", line, from: { type: "derived", sourceId: "ride_1" } },
      { geometryStore: createMemoryGeometryStore(), library: { createDerivative, saveNamed: vi.fn() } as never },
      { storage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value); }, removeItem: (key) => { storage.delete(key); } } });
    return { document, marked: [...storage.values()][0] };
  }

  it("has the road, ridden the same way, and nothing else of the ride it came from", async () => {
    const { document, marked } = await opened();
    expect(isMilesRide(document)).toBe(true);
    expect(document.intent.roadSpans[0]).toMatchObject({ mode: "must", direction: "forward", label: "Mountain Rd" });
    expect(document.intent.start).toBeNull();
    expect(document.title).toBeNull();
    expect(marked).toContain(document.rideId);
  });

  it("keeps the road when its first loop starts where the rider is, and when it starts at the road itself", async () => {
    const { document } = await opened();
    const fromHome = loopFrom(document, at(-300, 0));
    expect(fromHome.intent.roadSpans).toHaveLength(1);
    expect(loopFrom(fromHome, line[0]!).intent.roadSpans).toHaveLength(1);
    // Two counties away from both, it is a new question.
    expect(loopFrom(fromHome, at(900, 0)).intent.roadSpans).toHaveLength(0);
  });

  it("asks for as long as it takes to get there and back, or says it is too far", () => {
    const places = [line[0]!, line.at(-1)!];
    expect(minutesAlong(line[0]!, places)).toBe(60);
    expect(minutesAlong(at(-300, 0), places)).toBe(120);
    expect(minutesAlong(at(-3000, 0), places)).toBeNull();
  });

  it("is saved with its road and its miles", async () => {
    const saveNamed = vi.fn(async (document: RideDocument) => ({ document, savedAt: "" }));
    await saveMiles({ name: "", line, from: { type: "derived", sourceId: "ride_1" } }, { geometryStore: createMemoryGeometryStore(), library: { createDerivative: vi.fn(), saveNamed } as never });
    const [document, options] = saveNamed.mock.calls[0] as unknown as [RideDocument, { title: string; plannedRoute: { geometry: readonly Coordinate[]; distanceMeters: number } }];
    expect(isMilesRide(document)).toBe(true);
    expect(options.title).toMatch(/^Best miles, [A-Z][a-z]{2} \d{1,2}$/);
    expect(options.plannedRoute.distanceMeters / 1609).toBeGreaterThan(6);
  });

  it("is saved on the road itself where the router knows it, and as ridden where it does not", async () => {
    const road = line.map(({ lon, lat }) => ({ lon: lon + 0.0001, lat }));
    const saved = async (roadUnder: () => Promise<readonly Coordinate[] | null>): Promise<readonly Coordinate[]> => {
      const geometryStore = createMemoryGeometryStore();
      const saveNamed = vi.fn(async (document: RideDocument) => ({ document, savedAt: "" }));
      await saveMiles({ name: "Mountain Rd", line, from: { type: "derived", sourceId: "ride_1" } }, { geometryStore, roadUnder, library: { createDerivative: vi.fn(), saveNamed } as never });
      const [span] = saveNamed.mock.calls[0]![0].intent.roadSpans;
      const payload = (await geometryStore.get(span!.geometryRef))?.payload;
      return payload?.kind === "line" ? payload.coordinates : [];
    };
    expect((await saved(async () => road))[0]!.lon).toBeCloseTo(road[0]!.lon, 9);
    expect((await saved(async () => null))[0]!.lon).toBeCloseTo(line[0]!.lon, 9);
  });
});
