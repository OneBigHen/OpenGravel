import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { detailsAlongLine, TRACK_TURNS_BACK, turnsAlongLine, UNROUTED_ROAD } from "@/application/planner/line-turns";
import { askOncePerLine, createStartWithTurns, fetchLineFacts } from "@/application/planner/start-with-turns";
import { surfaceMixLabel } from "@/application/roads/engine-road-evidence";
import type { PlanningSessionSnapshot } from "@/application/planner/planning-session";
import type { RideHandoffRequest } from "@/application/ride-session/ride-focus-handoff";
import { haversine } from "@/domain/geometry/analysis";
import { analyzeBends } from "@/domain/geometry/bends";
import type { Coordinate } from "@/domain/ride/types";
import type { RouteEvidence, RouteInstruction } from "@/domain/route/types";
import { ValhallaRoutingError } from "@/infrastructure/routing/valhalla/router";
import { lineFacts, parseLine } from "@/server/line-turns/line-turns";

const METER = 1 / 111_195;
/** Metres east and north of a corner in Pennsylvania. */
const at = (east: number, north: number): Coordinate => ({
  lon: -75.8 + (east * METER) / Math.cos((40.7 * Math.PI) / 180), lat: 40.7 + north * METER,
});
const turn = (geometryIndex: number, text: string, extra: Partial<RouteInstruction> = {}): RouteInstruction => ({
  geometryIndex, text, distanceMeters: 100, durationSeconds: 10, type: "turn", ...extra,
});
const start = turn(0, "Continue onto Pine Hill Road", { type: "continue", roadName: "Pine Hill Road" });
const finish = (geometryIndex: number): RouteInstruction => turn(geometryIndex, "Arrive", { type: "finish", distanceMeters: 0 });

// 2 km north, then 2 km east: a thin GPX with no point at the junction halfway up.
const LINE = [at(0, 0), at(0, 2000), at(2000, 2000)];

describe("turns along a line that came without any", () => {
  it("puts the router's turns on the rider's own line, each on a point of it", () => {
    const got = turnsAlongLine(LINE, {
      geometry: [at(3, 0), at(3, 1000), at(3, 2003), at(2000, 2003)],
      instructions: [start, turn(1, "Keep left", { type: "keep-left" }), turn(2, "Turn right onto West Penn Pike", { maneuver: "right", roadName: "West Penn Pike" }), finish(3)],
    })!;
    expect(got.instructions.map((step) => step.text)).toEqual(["Continue onto Pine Hill Road", "Keep left", "Turn right onto West Penn Pike", "Arrive at destination"]);
    // The line gained one point, at the junction it did not have; its own points are untouched.
    expect(got.line).toHaveLength(4);
    expect(LINE.every((point) => got.line.includes(point))).toBe(true);
    expect(got.instructions.map((step) => step.geometryIndex)).toEqual([0, 1, 2, 3]);
    expect(got.instructions[0]!.distanceMeters).toBeCloseTo(1000, -1);
    expect(got.instructions.reduce((sum, step) => sum + step.distanceMeters, 0)).toBeCloseTo(4000, -1);
  });

  it("drops the turns of a side road the router dipped into and back", () => {
    const got = turnsAlongLine(LINE, {
      geometry: [at(0, 0), at(0, 900), at(-120, 900), at(0, 900), at(0, 2000), at(2000, 2000)],
      instructions: [
        start, turn(1, "Turn left onto Spur Lane", { maneuver: "left" }), turn(2, "Make a U-turn onto Spur Lane"),
        turn(3, "Turn left onto Pine Hill Road", { maneuver: "left" }), turn(4, "Turn right onto West Penn Pike", { maneuver: "right" }), finish(5),
      ],
    })!;
    expect(got.instructions.map((step) => step.text)).toEqual(["Continue onto Pine Hill Road", "Turn right onto West Penn Pike", "Arrive at destination"]);
  });

  it("says to follow the line where the router left it, and picks the turns up again after", () => {
    const long = [at(0, 0), at(0, 10_000), at(6000, 10_000)];
    const got = turnsAlongLine(long, {
      // Around a closed road, a kilometre long and 300 m to the west.
      geometry: [at(0, 0), at(0, 4000), at(-300, 4000), at(-300, 5000), at(0, 5000), at(0, 10_000), at(6000, 10_000)],
      instructions: [start, turn(1, "Turn left onto Detour", { maneuver: "left" }), turn(5, "Turn right onto West Penn Pike", { maneuver: "right" }), finish(6)],
    })!;
    expect(got.instructions.map((step) => step.text)).toEqual([
      "Continue onto Pine Hill Road", `Continue on ${UNROUTED_ROAD}`, "Turn right onto West Penn Pike", "Arrive at destination",
    ]);
    expect(got.instructions[0]!.distanceMeters).toBeGreaterThan(4900);
  });

  it("gives no turns when the router mostly went another way", () => {
    expect(turnsAlongLine(LINE, { geometry: [at(0, 0), at(2000, 0), at(2000, 2000)], instructions: [start, turn(1, "Turn left"), finish(2)] })).toBeNull();
  });

  it("keeps riding order on a road ridden twice", () => {
    // Out 2 km, back the same way, then on: the right turn belongs to the way back.
    const outAndBack = [at(0, 0), at(0, 2000), at(0, 1000), at(1500, 1000)];
    const got = turnsAlongLine(outAndBack, {
      geometry: outAndBack, instructions: [start, turn(2, "Turn left onto Zions Road", { maneuver: "left" }), finish(3)],
    })!;
    expect(got.instructions.map((step) => step.text)).toEqual(["Continue onto Pine Hill Road", TRACK_TURNS_BACK, "Turn left onto Zions Road", "Arrive at destination"]);
    expect(got.instructions.map((step) => step.geometryIndex)).toEqual([0, 1, 2, 3]);
    expect(got.instructions[0]!.distanceMeters).toBeCloseTo(2000, -1);
    expect(got.instructions[1]!.distanceMeters).toBeCloseTo(1000, -1);
  });

  it("keeps the ride's own turnaround when the router names it, once, and when a recording wanders", () => {
    const right = turn(3, "Turn left onto Zions Road", { maneuver: "left" });
    const texts = (line: readonly Coordinate[]) => turnsAlongLine(line, {
      geometry: [at(0, 0), at(0, 1500), at(0, 2000), at(0, 1000), at(1500, 1000)],
      instructions: [start, turn(2, "Make a U-turn onto Pine Hill Road", { maneuver: "uturn" }), right, finish(4)],
    })!.instructions.map((step) => step.text);
    expect(texts([at(0, 0), at(0, 2000), at(0, 1000), at(1500, 1000)]).filter((text) => text === TRACK_TURNS_BACK)).toHaveLength(1);
    // The way back was recorded 18 m to the side: only the router's word makes it a turnaround.
    const wide = [at(0, 0), at(0, 1000), at(0, 1900), at(9, 2000), at(18, 1900), at(18, 1000), at(1500, 1000)];
    expect(texts(wide)).toContain(TRACK_TURNS_BACK);
  });

  const says = (line: readonly Coordinate[], geometry = line, instructions = [start, finish(geometry.length - 1)]) =>
    turnsAlongLine(line, { geometry, instructions })?.instructions.map((step) => step.text) ?? [];

  it("does not call a small block, a bad fix or a wobble a turnaround", () => {
    // Round a 20 m square and on: the legs touch at the corner, never along the road.
    const square = [at(0, 0), at(0, 1000), at(20, 1000), at(20, 1020), at(0, 1020), at(0, 1000), at(-1000, 1000)];
    expect(says(square)).not.toContain(TRACK_TURNS_BACK);
    // One fix 70 m back down the road, then on as before.
    const outlier = [at(0, 0), at(0, 1000), at(0, 930), at(0, 1010), at(0, 2000)];
    expect(says(outlier)).not.toContain(TRACK_TURNS_BACK);
  });

  it("keeps a ride that is only out and back, and a short one the router confirms", () => {
    const uturn = (index: number) => turn(index, "Make a U-turn onto Pine Hill Road", { maneuver: "uturn" });
    const outAndBack = [at(0, 0), at(0, 2000), at(0, 0)];
    expect(says(outAndBack, outAndBack, [uturn(1), finish(2)])).toEqual([expect.any(String), TRACK_TURNS_BACK, "Arrive at destination"]);
    // 35 m up a lane to a viewpoint and back out of it.
    const short = [at(0, 0), at(0, 1000), at(35, 1000), at(0, 1000), at(0, 2000)];
    expect(says(short, short, [
      start, turn(1, "Turn right onto Overlook Lane", { maneuver: "right" }), uturn(2), turn(3, "Turn right onto Pine Hill Road", { maneuver: "right" }), finish(4),
    ])).toContain(TRACK_TURNS_BACK);
  });

  it("keeps the ride's own turn where the router overshot the corner", () => {
    // It ran 80 m past the corner, turned round and came back to take it.
    const got = turnsAlongLine(LINE, {
      geometry: [at(0, 0), at(0, 2000), at(0, 2080), at(0, 2000), at(2000, 2000)],
      instructions: [start, turn(2, "Make a U-turn onto Pine Hill Road", { maneuver: "uturn" }), turn(3, "Turn left onto West Penn Pike", { maneuver: "left", roadName: "West Penn Pike" }), finish(4)],
    })!;
    expect(got.instructions.map((step) => [step.text, step.maneuver])).toEqual([
      ["Continue onto Pine Hill Road", undefined], ["Turn right onto West Penn Pike", "right"], ["Arrive at destination", undefined],
    ]);
  });

  it("does not call a hairpin a turnaround", () => {
    // Two legs of a switchback, 40 m apart after 150 m.
    const hairpin = [at(0, 0), at(0, 2000), at(300, 1000), at(1500, 1000)];
    const got = turnsAlongLine(hairpin, { geometry: hairpin, instructions: [start, turn(2, "Turn left onto Zions Road", { maneuver: "left" }), finish(3)] })!;
    expect(got.instructions.map((step) => step.text)).not.toContain(TRACK_TURNS_BACK);
  });
});

describe("road facts along a line that came without any", () => {
  const metres = (moved: NonNullable<ReturnType<typeof detailsAlongLine>>): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const [from, to, value] of moved.details["surface"]!) {
      for (let step = from; step < to; step += 1) {
        out[String(value)] = (out[String(value)] ?? 0) + haversine(moved.geometry[step]!, moved.geometry[step + 1]!);
      }
    }
    return out;
  };

  it("puts each surface where the rider's own line has it", () => {
    const moved = detailsAlongLine(LINE, {
      geometry: [at(3, 0), at(3, 1000), at(3, 2003), at(2000, 2003)],
      details: { surface: [[0, 1, "asphalt"], [1, 2, "gravel"], [2, 3, "asphalt"]] },
    })!;
    expect(moved.details["surface"]!.map(([, , value]) => value)).toEqual(["asphalt", "gravel", "asphalt"]);
    const found = metres(moved);
    expect(Math.abs(found["gravel"]! - 1000)).toBeLessThan(60);
    expect(found["asphalt"]! + found["gravel"]!).toBeCloseTo(4000, -1);
  });

  it("leaves a stretch the router went around unknown, never the detour's surface", () => {
    const long = [at(0, 0), at(0, 10_000)];
    const found = metres(detailsAlongLine(long, {
      geometry: [at(0, 0), at(0, 4000), at(-300, 4000), at(-300, 5000), at(0, 5000), at(0, 10_000)],
      details: { surface: [[0, 1, "gravel"], [1, 4, "asphalt"], [4, 5, "gravel"]] },
    })!);
    expect(Math.abs(found["null"]! - 1000)).toBeLessThan(120);
    expect(found["asphalt"] ?? 0).toBeLessThan(60);
  });

  it("measures bends on the road, not on a thin GPX that cuts the corners", () => {
    const winding = Array.from({ length: 201 }, (_, index) => at(22 * Math.sin((index * Math.PI) / 10), index * 10));
    // One point between bends: the same road drawn straight, within reach of every bend.
    const thin = winding.filter((_, index) => index % 10 === 0);
    const { road } = detailsAlongLine(thin, { geometry: winding, details: { surface: [[0, 200, "gravel"]] } })!;
    expect(analyzeBends(road).bendMeters).toBeGreaterThan(analyzeBends(thin).bendMeters + 500);
  });

  it("says nothing about a ride the router mostly did not follow", () => {
    expect(detailsAlongLine(LINE, { geometry: [at(0, 0), at(2000, 0), at(2000, 2000)], details: { surface: [[0, 2, "asphalt"]] } })).toBeNull();
  });
});

describe("asking the router", () => {
  const path = {
    distance: 4000, time: 200_000, details: { surface: [[0, 1, "gravel"], [1, 2, "asphalt"]], road_class: [[0, 2, "tertiary"]] },
    points: { coordinates: LINE.map(({ lon, lat }) => [lon, lat]) },
    instructions: [
      { sign: 0, text: "Continue onto Pine Hill Road", street_name: "Pine Hill Road", distance: 2000, time: 1000, interval: [0, 1] },
      { sign: 2, text: "Turn right onto West Penn Pike", street_name: "West Penn Pike", distance: 2000, time: 1000, interval: [1, 2] },
      { sign: 4, text: "Arrive at destination", distance: 0, time: 0, interval: [2, 2] },
    ],
  };

  it("matches a line once, however many riders open it, and says so for a line it cannot follow", async () => {
    const fetcher = vi.fn(async () => Response.json({ paths: [path] }));
    const first = await lineFacts(LINE, { fetcher, url: "http://router" });
    expect(first?.turns?.instructions[1]).toMatchObject({ maneuver: "right", roadName: "West Penn Pike", geometryIndex: 1 });
    expect(surfaceMixLabel(first?.evidence?.["surfaceMix"])).toMatch(/^Mixed · 1\.2 mi unpaved$/);
    expect(await lineFacts(LINE, { fetcher, url: "http://router" })).toBe(first);
    expect(fetcher).toHaveBeenCalledTimes(1);

    const refused = vi.fn(async () => Response.json({ message: "Sequence is broken" }, { status: 400 }));
    const trail = [at(5000, 0), at(5000, 900)];
    expect(await lineFacts(trail, { fetcher: refused, url: "http://router" })).toEqual({ turns: null, evidence: null });
    expect(await lineFacts(trail, { fetcher: refused, url: "http://router" })).toEqual({ turns: null, evidence: null });
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it("asks the basic router about a line that leaves our map, and only then", async () => {
    const box = async () => [-76, 40, -75, 41] as const;
    const isPublic = (): boolean => true;
    const colorado = LINE.map(({ lon, lat }) => ({ lon: lon - 30, lat }));
    const match = vi.fn(async (line: readonly Coordinate[]) => ({
      geometry: line, distanceMeters: 4000, durationSeconds: 300,
      instructions: [start, turn(1, "Turn right onto Clear Creek Road", { maneuver: "right", roadName: "Clear Creek Road" }), finish(2)],
    }));
    const ours = vi.fn(async () => Response.json({ paths: [path] }));
    const options = { fetcher: ours, url: "http://router", elsewhere: { isPublic, coverage: box, router: { match } } };
    const far = await lineFacts(colorado, options);
    expect(far?.turns?.instructions.map((step) => step.text)).toEqual(["Continue onto Pine Hill Road", "Turn right onto Clear Creek Road", "Arrive at destination"]);
    // Turns only: nobody measured these roads.
    expect(far?.evidence).toBeNull();
    expect(ours).not.toHaveBeenCalled();
    await lineFacts([at(100, 0), at(100, 2000), at(2100, 2000)], options);
    expect(match).toHaveBeenCalledTimes(1);
    expect(ours).toHaveBeenCalledTimes(1);

    // Another road than the rider's is no turns; a busy server is asked again.
    const astray = { isPublic, coverage: box, router: { match: vi.fn(async () => ({ geometry: [at(-3_000_000, 5000), at(-3_000_000, 9000)], distanceMeters: 1, durationSeconds: 1, instructions: [start, finish(1)] })) } };
    const other = [at(-3_000_000, 0), at(-3_000_000, 2000)];
    expect((await lineFacts(other, { ...options, elsewhere: astray }))?.turns).toBeNull();
    const busy = { isPublic, coverage: box, router: { match: vi.fn(async () => { throw new ValhallaRoutingError("provider-unavailable", "busy", true); }) } };
    const third = [at(-3_000_000, 0), at(-3_000_000, 2500)];
    expect(await lineFacts(third, { ...options, elsewhere: busy })).toBeNull();
    expect(await lineFacts(third, { ...options, elsewhere: busy })).toBeNull();
    expect(busy.router.match).toHaveBeenCalledTimes(2);
  });

  it("never shows another server a rider's own line", async () => {
    const match = vi.fn();
    const ours = vi.fn(async () => Response.json({ message: "out of bounds" }, { status: 400 }));
    const mine = LINE.map(({ lon, lat }) => ({ lon: lon - 31, lat }));
    const elsewhere = { isPublic: () => false, coverage: async () => [-76, 40, -75, 41] as const, router: { match } };
    expect(await lineFacts(mine, { fetcher: ours, url: "http://router", elsewhere })).toEqual({ turns: null, evidence: null });
    expect(match).not.toHaveBeenCalled();
  });

  it("asks again about a Library ride when nobody could say where our map ends", async () => {
    const ours = vi.fn(async () => Response.json({ message: "out of bounds" }, { status: 400 }));
    const elsewhere = { isPublic: () => true, coverage: async () => null, router: { match: vi.fn() } };
    const ride = LINE.map(({ lon, lat }) => ({ lon: lon - 32, lat }));
    await lineFacts(ride, { fetcher: ours, url: "http://router", elsewhere });
    await lineFacts(ride, { fetcher: ours, url: "http://router", elsewhere });
    expect(ours).toHaveBeenCalledTimes(2);
  });

  it("does not take a jump between two matched pieces for a road", () => {
    // A straight ride whose middle nobody matched: 2 km of 5.
    const ride = [at(0, 0), at(0, 5000)];
    const matched = { geometry: [at(0, 0), at(0, 1500), at(0, 3500), at(0, 5000)], instructions: [start, finish(3)] };
    expect(turnsAlongLine(ride, matched)).not.toBeNull();
    expect(turnsAlongLine(ride, { ...matched, breaks: [1] })).toBeNull();
  });

  it("asks again after the router was down", async () => {
    const down = vi.fn(async () => { throw new Error("down"); });
    const other = [at(9000, 0), at(9000, 900)];
    expect(await lineFacts(other, { fetcher: down, url: "http://router" })).toBeNull();
    expect(await lineFacts(other, { fetcher: down, url: "http://router" })).toBeNull();
    expect(down).toHaveBeenCalledTimes(2);
  });

  it("refuses a body that is not a line", () => {
    expect(parseLine({ line: [[-75, 40], [-75.1, 40.1]] })).toEqual([{ lon: -75, lat: 40 }, { lon: -75.1, lat: 40.1 }]);
    for (const line of [undefined, [], [[-75, 40]], [[-75, 40], [-75, 95]], [[-75, 40], ["<x>", 40]], [[-75, 40], null]]) {
      expect(parseLine({ line })).toBeNull();
    }
  });
});

describe("Start with turns", () => {
  const request = { rideId: "ride_1", rideRevision: 1, routeGeometryRef: "geo_1", itinerary: [], route: {} } as unknown as RideHandoffRequest;
  const turns = { line: LINE, instructions: [start, finish(2)] };
  const evidence = { surfaceMix: { value: 1 } } as unknown as RouteEvidence;
  const geometry = () => ({
    get: vi.fn(async () => ({ geometryRef: "geo_1", payload: { kind: "line", coordinates: LINE } }) as never),
    put: vi.fn(async () => ({ geometryRef: "geo_2" }) as never),
  });
  const onScreen = (candidate: object): PlanningSessionSnapshot => ({
    committedBundle: { selectedRouteId: "route_1", candidates: [{ id: "route_1", geometryRef: "geo_1", ...candidate }] },
  }) as unknown as PlanningSessionSnapshot;

  it("asks once while the ride is on screen and joins the turns at Start", async () => {
    const fetchFacts = vi.fn(async () => ({ turns, evidence }));
    const start1 = createStartWithTurns({ geometry: geometry(), fetchFacts });
    start1.look(onScreen({}));
    start1.look(onScreen({}));
    expect(await start1.join(request)).toMatchObject({ routeGeometryRef: "geo_2", instructions: turns.instructions });
    expect(fetchFacts).toHaveBeenCalledTimes(1);
  });

  it("measures the ride with the same question", async () => {
    const fetchFacts = vi.fn(async () => ({ turns: null, evidence }));
    const asked = createStartWithTurns({ geometry: geometry(), fetchFacts });
    asked.look(onScreen({}));
    expect(await asked.measure("geo_1" as never)).toBe(evidence);
    // A line without turns has answered; asking again would say the same.
    expect(await asked.join(request)).toBe(request);
    expect(fetchFacts).toHaveBeenCalledTimes(1);
  });

  it("leaves a planned ride's own turns alone", async () => {
    const fetchFacts = vi.fn(async () => ({ turns, evidence }));
    const own = createStartWithTurns({ geometry: geometry(), fetchFacts });
    own.look(onScreen({ instructions: [start] }));
    const planned = { ...request, instructions: [start] };
    expect(await own.join(planned)).toBe(planned);
    expect(fetchFacts).not.toHaveBeenCalled();
  });

  it("starts the ride as it was with no signal, no match or a slow router", async () => {
    for (const fetchFacts of [
      async () => { throw new TypeError("offline"); }, async () => null, async () => ({ turns: null, evidence: null }), () => new Promise<null>(() => undefined),
    ]) {
      expect(await createStartWithTurns({ geometry: geometry(), fetchFacts, waitMs: 20 }).join(request)).toBe(request);
    }
  });

  it("uses the turns kept on the phone when there is no signal, and keeps the ones it finds", async () => {
    const kept = { keptPackForLine: vi.fn(async () => ({ turns, evidence }) as never), keepFacts: vi.fn(async () => undefined) };
    const offline = createStartWithTurns({ geometry: geometry(), kept, fetchFacts: async () => { throw new TypeError("offline"); } });
    expect(await offline.join(request)).toMatchObject({ routeGeometryRef: "geo_2", instructions: turns.instructions });
    expect(kept.keepFacts).not.toHaveBeenCalled();
    await createStartWithTurns({ geometry: geometry(), kept, fetchFacts: async () => ({ turns, evidence: null }) }).join(request);
    expect(kept.keepFacts).toHaveBeenCalledWith(LINE, { turns, evidence: null });
  });

  it("says the surface it was kept with when there is no signal, or one bar that never answers", async () => {
    const kept = { keptPackForLine: vi.fn(async () => ({ evidence }) as never), keepFacts: vi.fn(async () => undefined) };
    for (const fetchFacts of [vi.fn(async () => { throw new TypeError("offline"); }), vi.fn(() => new Promise<null>(() => undefined))]) {
      expect(await createStartWithTurns({ geometry: geometry(), kept, fetchFacts, waitMs: 20 }).measure("geo_1" as never)).toBe(evidence);
      expect(fetchFacts).toHaveBeenCalledTimes(1);
    }
    // Nothing kept, nothing known: still unknown.
    const bare = { ...kept, keptPackForLine: vi.fn(async () => null) };
    expect(await createStartWithTurns({ geometry: geometry(), kept: bare, fetchFacts: async () => null }).measure("geo_1" as never)).toBeNull();
  });

  it("reads only a full answer", async () => {
    const answer = (body: unknown, status = 200) => fetchLineFacts(LINE, async () => Response.json(body, { status }));
    expect(await answer({ instructions: null })).toEqual({ turns: null, evidence: null });
    expect(await answer({ instructions: null, evidence })).toEqual({ turns: null, evidence });
    expect(await answer({ error: {} }, 429)).toBeNull();
    expect((await answer({ instructions: [start], line: [[-75, 40], ["x", 40]] }))?.turns).toBeNull();
    expect((await answer({ instructions: [start], line: LINE.map(({ lon, lat }) => [lon, lat]) }))?.turns?.line).toEqual(LINE);
  });
});

describe("one question per line", () => {
  const line = (lat: number): Coordinate[] => [{ lon: -75, lat }, { lon: -75.1, lat }];

  it("shares the answer between two planners built for the same ride", async () => {
    const facts = { turns: null, evidence: null };
    const ask = vi.fn(async () => facts);
    const once = askOncePerLine(ask);
    expect(await Promise.all([once(line(40)), once(line(40))])).toEqual([facts, facts]);
    await once(line(40));
    expect(ask).toHaveBeenCalledOnce();
    await once(line(41));
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("asks again after no answer or an error", async () => {
    const ask = vi.fn(async (): Promise<null> => null).mockRejectedValueOnce(new Error("no signal"));
    const once = askOncePerLine(ask);
    await expect(once(line(40))).rejects.toThrow("no signal");
    expect(await once(line(40))).toBeNull();
    await once(line(40));
    expect(ask).toHaveBeenCalledTimes(3);
  });
});
