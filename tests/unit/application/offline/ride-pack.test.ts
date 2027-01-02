import { describe, expect, it, vi } from "vitest";

import {
  createRidePackService,
  formatKeptSize,
  rideCorridorTiles,
  rideLineKey,
  rideTilePath,
  RideTileError,
  tileAt,
  tileKey,
  type KeepSource,
  type RidePackRecord,
  type RideTileStorePort,
} from "@/application/offline/ride-pack";
import type { Coordinate } from "@/domain/ride/types";
import type { RouteEvidence } from "@/domain/route/types";
import type { LineFacts, LineTurns } from "@/application/planner/line-turns";
import type { WayOff } from "@/application/ride-session/ways-off";

/** A ~25 km wiggly line near Rothrock, with a long straight leg. */
const LINE: readonly Coordinate[] = [
  { lon: -77.89, lat: 40.72 },
  { lon: -77.86, lat: 40.735 },
  { lon: -77.83, lat: 40.73 },
  { lon: -77.8, lat: 40.75 },
  { lon: -77.78, lat: 40.78 },
  { lon: -77.74, lat: 40.79 },
  { lon: -77.72, lat: 40.82 },
];

function fakeTiles(options: { readonly fail?: (path: string) => Error | null } = {}): RideTileStorePort & { readonly kept: Map<string, number>; assets: boolean } {
  const kept = new Map<string, number>();
  const store = {
    kept,
    assets: false,
    async fetchAndKeep(path: string) {
      const error = options.fail?.(path) ?? null;
      if (error !== null) throw error;
      kept.set(path, 1_000);
      return 1_000;
    },
    async missing(paths: readonly string[]) { return paths.filter((path) => !kept.has(path)); },
    async remove(paths: readonly string[]) { for (const path of paths) kept.delete(path); },
    async sizeOf(path: string) { return kept.get(path) ?? 0; },
    async keepMapAssets() { store.assets = true; },
    async hasMapAssets() { return store.assets; },
  };
  return store;
}

function fakePacks() {
  const rows = new Map<string, RidePackRecord>();
  return {
    rows,
    async get(rideId: string) { return rows.get(rideId) ?? null; },
    async put(record: RidePackRecord) { rows.set(record.rideId, record); },
    async delete(rideId: string) { rows.delete(rideId); },
    async list() { return [...rows.values()]; },
  };
}

const source = (rideId: string, line: readonly Coordinate[] = LINE): KeepSource => ({
  rideId,
  title: "Rothrock loop",
  line,
  instructions: [{ text: "Turn left", distanceMeters: 100, durationSeconds: 10, type: "turn", maneuver: "left" }],
  surfaceRuns: [{ from: 0, to: 500, kind: "gravel" }],
});

describe("ride corridor tiles", () => {
  it("is the same list every time for the same line", () => {
    const first = rideCorridorTiles(LINE).map(tileKey);
    const second = rideCorridorTiles([...LINE]).map(tileKey);
    expect(second).toEqual(first);
    expect(first).toMatchSnapshot();
  });

  it("covers every point of the line, and the points between them, at zoom 14", () => {
    const keys = new Set(rideCorridorTiles(LINE).map(tileKey));
    for (let index = 0; index + 1 < LINE.length; index += 1) {
      const a = LINE[index]!;
      const b = LINE[index + 1]!;
      for (let t = 0; t <= 1; t += 0.01) {
        const point = { lon: a.lon + (b.lon - a.lon) * t, lat: a.lat + (b.lat - a.lat) * t };
        expect(keys.has(tileKey(tileAt(point, 14)))).toBe(true);
      }
    }
  });

  it("reaches half a mile either side of the line", () => {
    const keys = new Set(rideCorridorTiles(LINE).map(tileKey));
    // 700 m north of the first point: inside the corridor.
    expect(keys.has(tileKey(tileAt({ lon: -77.89, lat: 40.72 + 700 / 111_320 }, 14)))).toBe(true);
  });

  it("holds zooms 8 to 14 only, and nothing for a line it cannot read", () => {
    const zooms = new Set(rideCorridorTiles(LINE).map((tile) => tile.z));
    expect([...zooms].sort((a, b) => a - b)).toEqual([8, 9, 10, 11, 12, 13, 14]);
    expect(rideCorridorTiles([{ lon: -77.89, lat: 40.72 }])).toEqual([]);
    expect(rideCorridorTiles([{ lon: Number.NaN, lat: 40 }, { lon: -77, lat: 40 }])).toEqual([]);
  });

  it("names tiles under our own tile path", () => {
    expect(rideTilePath({ z: 14, x: 4567, y: 6123 })).toBe("/api/offline/tiles/14/4567/6123");
    expect(rideTilePath({ z: 8, x: 1, y: 2 }, "/og")).toBe("/og/api/offline/tiles/8/1/2");
  });

  it("fingerprints a line exactly", () => {
    expect(rideLineKey(LINE)).toBe(rideLineKey([...LINE]));
    expect(rideLineKey(LINE)).not.toBe(rideLineKey([...LINE.slice(0, -1), { lon: -77.72, lat: 40.821 }]));
  });
});

describe("keeping a ride", () => {
  it("keeps every tile and the ride's data, then says it is kept", async () => {
    const tiles = fakeTiles();
    const packs = fakePacks();
    const progress: number[] = [];
    const service = createRidePackService({ loadRide: async (id) => source(id), tiles, packs, now: () => "2026-11-14T14:14:00.000Z" });
    const outcome = await service.keepRide("ride_a", { onProgress: (p) => progress.push(p.done) });
    const expected = rideCorridorTiles(LINE).length;
    expect(outcome).toEqual({ status: "kept", turns: true, bytes: expected * 1_000, tiles: expected });
    expect(progress.at(-1)).toBe(expected);
    expect(await service.rideIsKept("ride_a")).toBe(true);
    const record = packs.rows.get("ride_a")!;
    expect(record.instructions).toHaveLength(1);
    expect(record.surfaceRuns).toEqual([{ from: 0, to: 500, kind: "gravel" }]);
    expect(await service.keptRides()).toEqual([{ rideId: "ride_a", title: "Rothrock loop", keptAt: "2026-11-14T14:14:00.000Z", bytes: expected * 1_000, turns: true }]);
    expect((await service.keptPackForLine(LINE))?.rideId).toBe("ride_a");
  });

  it("is not kept when one tile is missing, even though the record says it was", async () => {
    const tiles = fakeTiles();
    const service = createRidePackService({ loadRide: async (id) => source(id), tiles, packs: fakePacks() });
    await service.keepRide("ride_a");
    const [first] = tiles.kept.keys();
    tiles.kept.delete(first!);
    expect(await service.rideIsKept("ride_a")).toBe(false);
    expect(await service.keptRides()).toEqual([]);
    expect(await service.keptPackForLine(LINE)).toBeNull();
  });

  it("is not kept without the map's labels and symbols", async () => {
    const tiles = fakeTiles();
    const service = createRidePackService({ loadRide: async (id) => source(id), tiles, packs: fakePacks() });
    await service.keepRide("ride_a");
    tiles.assets = false;
    expect(await service.rideIsKept("ride_a")).toBe(false);
  });

  it("a failed tile says so, stays off and leaves nothing behind", async () => {
    const tiles = fakeTiles({ fail: (path) => path.startsWith("/api/offline/tiles/13/") ? new RideTileError("network", "x") : null });
    const packs = fakePacks();
    const service = createRidePackService({ loadRide: async (id) => source(id), tiles, packs, concurrency: 1 });
    const outcome = await service.keepRide("ride_a");
    expect(outcome).toEqual({ status: "failed", reason: "network", message: "Part of the map did not download. Try again with signal." });
    expect(await service.rideIsKept("ride_a")).toBe(false);
    expect(packs.rows.size).toBe(0);
    expect(tiles.kept.size).toBe(0);
  });

  it("full storage says so and stays off", async () => {
    const quota = Object.assign(new Error("full"), { name: "QuotaExceededError" });
    const service = createRidePackService({ loadRide: async (id) => source(id), tiles: fakeTiles({ fail: () => quota }), packs: fakePacks() });
    expect(await service.keepRide("ride_a")).toMatchObject({ status: "failed", reason: "storage-full" });
    const refused = createRidePackService({ loadRide: async (id) => source(id), tiles: fakeTiles(), packs: fakePacks(), hasSpaceFor: async () => false });
    expect(await refused.keepRide("ride_a")).toMatchObject({ status: "failed", reason: "storage-full", message: "There is not enough storage on this phone to keep this ride." });
  });

  it("a ride outside our map is refused, not kept with holes", async () => {
    const service = createRidePackService({
      loadRide: async (id) => source(id),
      tiles: fakeTiles({ fail: () => new RideTileError("not-covered", "x") }),
      packs: fakePacks(),
    });
    expect(await service.keepRide("ride_a")).toMatchObject({ status: "failed", reason: "not-covered" });
  });

  it("a ride with no line has nothing to keep", async () => {
    const service = createRidePackService({ loadRide: async () => null, tiles: fakeTiles(), packs: fakePacks() });
    expect(await service.keepRide("ride_a")).toMatchObject({ status: "failed", reason: "no-line" });
  });

  it("removing one ride keeps the tiles another kept ride still needs", async () => {
    const tiles = fakeTiles();
    const service = createRidePackService({
      loadRide: async (id) => source(id, id === "ride_b" ? LINE.slice(0, 3) : LINE),
      tiles,
      packs: fakePacks(),
    });
    await service.keepRide("ride_a");
    await service.keepRide("ride_b");
    await service.dropRide("ride_a");
    expect(await service.rideIsKept("ride_a")).toBe(false);
    expect(await service.rideIsKept("ride_b")).toBe(true);
    await service.dropRide("ride_b");
    expect(tiles.kept.size).toBe(0);
  });

  it("reads sizes the way a rider does", () => {
    expect(formatKeptSize(31_400_000)).toBe("31 MB");
    expect(formatKeptSize(812_000)).toBe("812 KB");
    expect(formatKeptSize(0)).toBe("0 MB");
  });
});

describe("early ways home kept with a ride", () => {
  const way = (leaveMeters: number, road = "Ridge Rd"): WayOff => ({
    kind: "home", leaveMeters, meetMeters: null, road, leg: { geometry: [LINE[1]!, LINE[0]!], distanceMeters: 5_000, durationSeconds: 400, instructions: [] },
    addedSeconds: -2_400, addedMeters: -9_000, closureChecked: true, skips: [], surface: null, checkedAtMs: 1,
  });
  const TURNED: LineTurns = { line: [...LINE], instructions: [{ text: "Turn left", distanceMeters: 100, durationSeconds: 10, type: "turn", geometryIndex: 2 }] };

  it("are stored in order, one to a junction, and counted", async () => {
    const service = createRidePackService({
      loadRide: async (id) => ({ ...source(id), waysHome: async (ride, found) => { expect(ride.line).toBe(LINE); [way(9_000), way(3_000, "Mill Rd"), way(9_300, "Same corner")].forEach(found); } }),
      tiles: fakeTiles(), packs: fakePacks(),
    });
    expect(await service.keepRide("ride_a")).toMatchObject({ status: "kept", waysHome: 2 });
    expect((await service.keptPackForLine(LINE))?.waysHome?.map(({ road }) => road)).toEqual(["Mill Rd", "Ridge Rd"]);
    expect((await service.keptRides())[0]?.waysHome).toBe(2);
  });

  it("never hold up the ride: those found in time are kept, and the ride without any", async () => {
    let asked: AbortSignal | undefined;
    const slow = createRidePackService({
      loadRide: async (id) => ({ ...source(id), waysHome: (_ride, found, signal) => { asked = signal; found(way(3_000)); return new Promise(() => undefined); } }),
      tiles: fakeTiles(), packs: fakePacks(), waysWaitMs: 20,
    });
    expect(await slow.keepRide("ride_a")).toMatchObject({ status: "kept", waysHome: 1 });
    expect(asked?.aborted).toBe(true);
    const failing = createRidePackService({ loadRide: async (id) => ({ ...source(id), waysHome: async () => { throw new Error("busy"); } }), tiles: fakeTiles(), packs: fakePacks() });
    const outcome = await failing.keepRide("ride_a");
    expect(outcome.status).toBe("kept");
    expect(outcome).not.toHaveProperty("waysHome");
  });

  it("are looked for on a GPX once its turns are known, and not without them", async () => {
    const waysHome = vi.fn<NonNullable<KeepSource["waysHome"]>>(async (_ride, found) => found(way(3_000)));
    const gpx = (facts: LineFacts): KeepSource => ({ rideId: "gpx", title: "Friend", line: LINE, facts: async () => facts, waysHome });
    const keep = (facts: LineFacts) => createRidePackService({ loadRide: async () => gpx(facts), tiles: fakeTiles(), packs: fakePacks() }).keepRide("gpx");
    expect(await keep({ turns: null, evidence: null })).toMatchObject({ status: "kept", turns: false });
    expect(waysHome).not.toHaveBeenCalled();
    expect(await keep({ turns: TURNED, evidence: null })).toMatchObject({ turns: true, waysHome: 1 });
    expect(waysHome.mock.calls[0]![0].instructions).toEqual(TURNED.instructions);
  });

  it("found again while riding, replace the ones at the same junctions; a ride let go does not come back", async () => {
    const packs = fakePacks();
    const service = createRidePackService({ loadRide: async (id) => source(id), tiles: fakeTiles(), packs });
    await service.keepRide("ride_a");
    const roads = () => packs.rows.get("ride_a")!.waysHome?.map(({ road }) => road);
    await service.keepWaysHome(LINE, [way(3_000, "Mill Rd"), way(9_000), way(15_000, "Shut Rd")], 0);
    // Asked again from mile 5 on: what is behind stays, and a way the router no longer finds goes.
    await service.keepWaysHome(LINE, [way(9_100, "New Rd")], 8_000);
    await service.keepWaysHome([...LINE].reverse(), [way(5_000, "Elsewhere")], 0);
    expect(roads()).toEqual(["Mill Rd", "New Rd"]);
    await service.keepWaysHome(LINE, [], 0);
    expect(roads()).toEqual([]);
    expect((await service.keptRides())[0]).not.toHaveProperty("waysHome");
    await Promise.all([service.keepWaysHome(LINE, [way(3_000)], 0), service.dropRide("ride_a"), service.keepWaysHome(LINE, [way(3_000)], 0)]);
    expect(packs.rows.size).toBe(0);
  });

  it("and turns found at the same moment are both kept", async () => {
    const service = createRidePackService({ loadRide: async () => ({ rideId: "gpx", title: "Friend", line: LINE }), tiles: fakeTiles(), packs: fakePacks() });
    await service.keepRide("gpx");
    await Promise.all([service.keepFacts(LINE, { turns: TURNED, evidence: null }), service.keepWaysHome(LINE, [way(3_000)], 0)]);
    expect(await service.keptPackForLine(LINE)).toMatchObject({ turns: TURNED, waysHome: [{ road: "Ridge Rd" }] });
  });

  it("stopping it while they are looked for leaves nothing kept", async () => {
    const [tiles, packs, stop] = [fakeTiles(), fakePacks(), new AbortController()];
    const service = createRidePackService({ loadRide: async (id) => ({ ...source(id), waysHome: () => new Promise(() => undefined) }), tiles, packs });
    const outcome = await service.keepRide("ride_a", { signal: stop.signal, onProgress: ({ waysLeft }) => { if (waysLeft) stop.abort(); } });
    expect(outcome).toMatchObject({ status: "failed", reason: "cancelled" });
    expect([packs.rows.size, tiles.kept.size]).toEqual([0, 0]);
  });
});

describe("a kept GPX and its turns", () => {
  // The line with a point added at a turn between its own second and third.
  const TURNS: LineTurns = {
    line: [...LINE.slice(0, 2), { lon: -77.845, lat: 40.7325 }, ...LINE.slice(2)],
    instructions: [{ text: "Turn left", distanceMeters: 100, durationSeconds: 10, type: "turn", maneuver: "left", geometryIndex: 2 }],
  };
  const SURFACE = { surfaceMix: { value: 1 } } as unknown as RouteEvidence;
  const FACTS: LineFacts = { turns: TURNS, evidence: SURFACE };
  const bare = (facts?: KeepSource["facts"]): KeepSource => ({ rideId: "gpx", title: "Friend", line: LINE, ...(facts === undefined ? {} : { facts }) });

  it("keeps the turns, and is still the same kept ride once Start has joined them to the line", async () => {
    const service = createRidePackService({ loadRide: async () => bare(async () => FACTS), tiles: fakeTiles(), packs: fakePacks() });
    expect((await service.keepRide("gpx")).status).toBe("kept");
    expect((await service.keptPackForLine(LINE))?.turns).toEqual(TURNS);
    expect((await service.keptPackForLine(TURNS.line))?.rideId).toBe("gpx");
    // Another ride, a part of this one, or this one with a detour on the end is not it.
    expect(await service.keptPackForLine(LINE.slice(0, -1))).toBeNull();
    expect(await service.keptPackForLine([...LINE, { lon: -77.7, lat: 40.9 }])).toBeNull();
    expect(await service.keptPackForLine([...LINE].reverse())).toBeNull();
    // Through all its points, but by way of another valley: not the ride that was kept.
    expect(await service.keptPackForLine([...LINE.slice(0, 2), { lon: -77.845, lat: 40.76 }, ...LINE.slice(2)])).toBeNull();
    expect((await service.keptRides())[0]?.turns).toBe(true);
  });

  it("never keeps turns for another line, and knows its own from a rounded or a doubled-back one", async () => {
    const elsewhere: LineTurns = { ...TURNS, line: [...LINE.slice(0, 2), { lon: -77.845, lat: 40.76 }, ...LINE.slice(2)] };
    const service = createRidePackService({ loadRide: async () => bare(async () => ({ turns: elsewhere, evidence: null })), tiles: fakeTiles(), packs: fakePacks() });
    expect(await service.keepRide("gpx")).toMatchObject({ status: "kept", turns: false });
    await service.keepFacts(LINE, { turns: elsewhere, evidence: null });
    expect((await service.keptPackForLine(LINE))?.turns).toBeUndefined();
    const rounded = TURNS.line.map(({ lon, lat }) => ({ lon: lon + 0.0000002, lat: lat - 0.0000001 }));
    expect((await service.keptPackForLine(rounded))?.rideId).toBe("gpx");
    const between = (share: number): Coordinate => ({ lon: LINE[0]!.lon + (LINE[1]!.lon - LINE[0]!.lon) * share, lat: LINE[0]!.lat + (LINE[1]!.lat - LINE[0]!.lat) * share });
    expect(await service.keptPackForLine([LINE[0]!, between(0.7), between(0.4), ...LINE.slice(1)])).toBeNull();
    expect((await service.keptPackForLine([LINE[0]!, between(0.4), between(0.7), ...LINE.slice(1)]))?.rideId).toBe("gpx");
  });

  it("kept again right after stopping it, it waits for the first to clear up and has every tile", async () => {
    const [tiles, packs, stop] = [fakeTiles(), fakePacks(), new AbortController()];
    const remove = tiles.remove;
    tiles.remove = async (paths) => { await new Promise((resolve) => { setTimeout(resolve, 20); }); await remove(paths); };
    // The page was left and opened again: two services, one phone.
    const [first, second] = [
      createRidePackService({ loadRide: async () => bare(() => new Promise(() => undefined)), tiles, packs }),
      createRidePackService({ loadRide: async () => bare(async () => FACTS), tiles, packs }),
    ];
    let again: ReturnType<typeof second.keepRide> | undefined;
    const outcome = await first.keepRide("gpx", { signal: stop.signal, onProgress: ({ turnsLeft }) => { if (turnsLeft) { stop.abort(); again = second.keepRide("gpx"); } } });
    expect(outcome).toMatchObject({ reason: "cancelled" });
    expect(await again).toMatchObject({ status: "kept", turns: true });
    expect(await second.rideIsKept("gpx")).toBe(true);
  });

  it("stopping it at 100%, while only the turns are missing, leaves nothing kept", async () => {
    const tiles = fakeTiles();
    const packs = fakePacks();
    const stop = new AbortController();
    let asked: AbortSignal | undefined;
    let answer: (facts: LineFacts) => void = () => undefined;
    const service = createRidePackService({
      loadRide: async () => bare((signal) => { asked = signal; return new Promise((resolve) => { answer = resolve; }); }), tiles, packs,
    });
    const outcome = await service.keepRide("gpx", { signal: stop.signal, onProgress: ({ turnsLeft }) => { if (turnsLeft) stop.abort(); } });
    answer(FACTS);
    expect(outcome).toMatchObject({ status: "failed", reason: "cancelled" });
    expect(asked?.aborted).toBe(true);
    expect(packs.rows.size).toBe(0);
    expect(tiles.kept.size).toBe(0);
  });

  it("stopping it while it is being written puts back what was there", async () => {
    const tiles = fakeTiles();
    const packs = fakePacks();
    const stop = new AbortController();
    const put = packs.put;
    packs.put = async (record) => { await put(record); stop.abort(); };
    const service = createRidePackService({ loadRide: async () => bare(), tiles, packs });
    expect(await service.keepRide("gpx", { signal: stop.signal })).toMatchObject({ reason: "cancelled" });
    expect(packs.rows.size).toBe(0);
    expect(tiles.kept.size).toBe(0);
  });

  it("does not wait forever for the turns: the map and the track are kept, and it says the turns are not", async () => {
    let asked: AbortSignal | undefined;
    const service = createRidePackService({
      loadRide: async () => bare((signal) => { asked = signal; return new Promise(() => undefined); }), tiles: fakeTiles(), packs: fakePacks(), turnsWaitMs: 20,
    });
    expect(await service.keepRide("gpx")).toMatchObject({ status: "kept", turns: false });
    expect(asked?.aborted).toBe(true);
    expect((await service.keptRides())[0]?.turns).toBe(false);
  });

  it("is kept without turns when they cannot be had, and takes them later", async () => {
    const service = createRidePackService({ loadRide: async () => bare(async () => { throw new Error("busy"); }), tiles: fakeTiles(), packs: fakePacks() });
    expect((await service.keepRide("gpx")).status).toBe("kept");
    expect((await service.keptPackForLine(LINE))?.turns).toBeUndefined();
    expect((await service.keptPackForLine(LINE))?.evidence).toBeUndefined();
    await service.keepFacts(LINE, FACTS);
    expect(await service.keptPackForLine(LINE)).toMatchObject({ turns: TURNS, evidence: SURFACE });
    // Turns that could not be had this time do not take away the ones on the phone.
    await service.keepFacts(LINE, { turns: null, evidence: SURFACE });
    expect(await service.keptPackForLine(LINE)).toMatchObject({ turns: TURNS, evidence: SURFACE });
  });

  it("keeps the surface that was measured, with or without turns", async () => {
    for (const turns of [TURNS, null]) {
      const service = createRidePackService({ loadRide: async () => bare(async () => ({ turns, evidence: SURFACE })), tiles: fakeTiles(), packs: fakePacks() });
      expect(await service.keepRide("gpx")).toMatchObject({ status: "kept", turns: turns !== null });
      expect((await service.keptPackForLine(LINE))?.evidence).toEqual(SURFACE);
    }
  });
});

describe("gas and food kept with a ride", () => {
  const stop = { id: "ri:layer:fuel:1", filter: "food", kind: "fuel", name: "Haneyville Gas", coordinate: LINE[2]!, summary: null, photoUrl: null, detailUrl: null, attribution: "OpenStreetMap" } as const;
  const keep = async (stops: NonNullable<KeepSource["stops"]>) => {
    const service = createRidePackService({ loadRide: async (id) => ({ ...source(id), stops }), tiles: fakeTiles(), packs: fakePacks(), stopsWaitMs: 20 });
    return { outcome: await service.keepRide("ride_a"), service };
  };

  it("are there with no signal, and counted", async () => {
    const { outcome, service } = await keep(async () => [stop]);
    expect(outcome).toMatchObject({ status: "kept", stops: 1 });
    expect((await service.keptPackForLine(LINE))?.stops).toEqual([stop]);
    expect((await service.keptRides())[0]?.stops).toBe(1);
  });

  it("never hold up or spoil a keep: none, slow or failing, the ride is kept without", async () => {
    for (const stops of [async () => [], () => new Promise<never>(() => undefined), async () => { throw new Error("busy"); }]) {
      const { outcome } = await keep(stops);
      expect(outcome.status).toBe("kept");
      expect(outcome).not.toHaveProperty("stops");
    }
  });
});

describe("water crossings kept with a ride", () => {
  const BENDS = { fromYear: 2018, toYear: 2025, spots: [{ fromMeters: 900, toMeters: 950, crashes: 3, severe: 0 }] };
  const keep = async (water: NonNullable<KeepSource["water"]>) => {
    const service = createRidePackService({ loadRide: async (id) => ({ ...source(id), water }), tiles: fakeTiles(), packs: fakePacks(), stopsWaitMs: 20 });
    return { outcome: await service.keepRide("ride_a"), service };
  };

  it("are there with no signal", async () => {
    const { service } = await keep(async () => ({ alongMeters: [1_200, 5_400], grip: { rails: [900], decks: [] }, bends: BENDS }));
    expect((await service.keptPackForLine(LINE))).toMatchObject({ water: [1_200, 5_400], grip: { rails: [900], decks: [] }, bends: BENDS });
  });

  it("never hold up or spoil a keep, and nothing is claimed when nobody answered", async () => {
    for (const water of [async () => ({ alongMeters: [] }), async () => null, () => new Promise<never>(() => undefined), async () => { throw new Error("busy"); }]) {
      const { outcome, service } = await keep(water);
      expect(outcome.status).toBe("kept");
      expect(await service.keptPackForLine(LINE)).not.toHaveProperty("water");
      expect(await service.keptPackForLine(LINE)).not.toHaveProperty("grip");
    }
  });
});
