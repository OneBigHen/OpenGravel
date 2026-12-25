import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MARKED_ROADS_STORAGE_KEY } from "@/application/persistence/local-data-keys";
import { currentAvoidRings, forgetRoad, markedRoads, markRoad, ringsOffMarkedRoads } from "@/application/persistence/marked-road-repository";
import { heldOff, lineOfRoad, parseMarkedRoads, covers, MOST_STAY_OFF_RINGS, roadAt, roadsOf, stayOffRings, withMark, type MarkedRoad } from "@/application/roads/marked-roads";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import type { RouteInstruction } from "@/domain/route/types";
import { LOCAL_DATA_STORAGE_KEYS } from "@/infrastructure/storage/clear-all-local-data";

const LON_M = 1 / (111_320 * Math.cos((40 * Math.PI) / 180));
const LAT_M = 1 / 111_320;
const at = (x: number, y: number): Coordinate => ({ lon: -75 + x * LON_M, lat: 40 + y * LAT_M });
/** East along y = 0, a point every 50 m. */
const east = (from: number, to: number, y = 0): Coordinate[] => Array.from({ length: Math.round((to - from) / 50) + 1 }, (_, index) => at(from + index * 50, y));
const north = (x: number, from: number, to: number): Coordinate[] => Array.from({ length: Math.round((to - from) / 50) + 1 }, (_, index) => at(x, from + index * 50));
const never = (line: readonly Coordinate[], name: string | null = "River Rd"): MarkedRoad => ({ id: `r${line.length}${name}`, mark: "never", name, line, markedAtMs: 1 });
const turn = (geometryIndex: number, roadName: string): RouteInstruction => ({ text: "", distanceMeters: 0, geometryIndex, roadName }) as unknown as RouteInstruction;
const nowhere = { places: [at(0, 50_000)] };

describe("the road under a finger", () => {
  const ride = [...east(0, 4_000), ...north(4_000, 50, 3_000)];
  const turns = [turn(0, "River Road"), turn(80, "Mill Road")];

  it("is the named piece of the ride it is nearest to, and no more than that", () => {
    const road = roadAt(ride, turns, at(2_000, 30), 60)!;
    expect(road.name).toBe("River Rd");
    expect([road.fromMeters, Math.round(road.toMeters / 100) * 100]).toEqual([0, 4_000]);
    expect(haversine(lineOfRoad(ride, road).at(-1)!, at(4_000, 0))).toBeLessThan(5);
  });
  it("is nothing when the finger is beside no road of the ride", () => expect(roadAt(ride, turns, at(2_000, 400), 60)).toBeNull());
  it("lists each road once, longest first", () => expect(roadsOf(ride, turns, 4).map(({ name }) => name)).toEqual(["River Rd", "Mill Rd"]));
});

describe("staying off a road", () => {
  it("shuts the road along its length and leaves its two ends open", () => {
    const rings = stayOffRings([never(east(0, 4_000))], nowhere);
    expect(rings).toHaveLength(10);
    for (const end of [at(0, 0), at(4_000, 0)]) expect(Math.min(...rings.flat().map((corner) => haversine(corner, end)))).toBeGreaterThan(150);
  });
  it("leaves a way out of a place on the road itself, and shuts the rest of it", () => {
    const home = at(1_000, 20);
    const rings = stayOffRings([never(east(0, 6_000))], { places: [home] });
    expect(rings).toHaveLength(9);
    for (const ring of rings) expect(haversine(ring[0]!, home)).toBeGreaterThan(1_400);
  });
  it("does not shut the line already being ridden", () => {
    const rings = stayOffRings([never(east(0, 4_000))], { ...nowhere, ownLine: east(-500, 2_000) });
    expect(rings.length).toBeGreaterThan(0);
    for (const ring of rings) expect(ring[0]!.lon).toBeGreaterThan(at(1_950, 0).lon);
  });
  it("puts the nearest road first, for a request that cannot carry them all", () => {
    const [first] = stayOffRings([never(east(0, 1_000, 90_000), "Far Rd"), never(east(0, 1_000, 3_000), "Near Rd")], { places: [at(0, 0)] });
    expect(first![0]!.lat).toBeLessThan(at(0, 5_000).lat);
  });
  it("saved roads shut nothing", () => expect(stayOffRings([{ ...never(east(0, 4_000)), mark: "like" }], nowhere)).toEqual([]));
});

describe("what a ride does with them is measured", () => {
  const road = never(east(0, 4_000));
  it("riding part of it is said, with how much", () => {
    const { on, off } = heldOff([road], [...north(1_000, -2_000, -50), ...east(1_000, 2_000), ...north(2_000, 50, 2_000)]);
    expect(off).toEqual([]);
    expect(on[0]!.name).toBe("River Rd");
    expect(on[0]!.meters).toBeGreaterThan(800);
    expect(on[0]!.meters).toBeLessThan(1_300);
  });
  it("crossing it is not riding it", () => expect(heldOff([road], north(2_000, -3_000, 3_000))).toEqual({ off: ["River Rd"], on: [] }));
  it("a ride nowhere near it says nothing", () => expect(heldOff([road], north(2_000, 5_000, 9_000))).toEqual({ off: [], on: [] }));
  it("a spot is ridden only when the ride goes over it", () => {
    const spot = never([at(500, 0)], null);
    expect(heldOff([spot], east(0, 1_000)).on.map(({ name }) => name)).toEqual(["that spot"]);
    expect(heldOff([spot], east(0, 1_000, 300))).toEqual({ off: ["that spot"], on: [] });
  });
});

describe("one road has one mark", () => {
  it("the newest replaces the one before it, even marked the other way round", () => {
    const saved: MarkedRoad = { ...never([...east(200, 4_000)].reverse()), id: "new", mark: "like" };
    expect(covers(saved.line, east(0, 4_000))).toBe(true);
    expect(withMark([never(east(0, 4_000)), never(east(0, 2_000, 900), "Mill Rd")], saved).map(({ id, mark }) => [id, mark])).toEqual([["new", "like"], ["r41Mill Rd", "never"]]);
  });
});

describe("a piece of a long road", () => {
  const whole = never(east(0, 13_000));
  const piece: MarkedRoad = { ...never(east(5_000, 8_000)), id: "piece", mark: "like", markedAtMs: 2 };
  it("saved, leaves the rest of the road never wanted, and is itself open again", () => {
    expect(withMark([whole], piece).map(({ id }) => id)).toEqual(["piece", whole.id]);
    const rings = stayOffRings(withMark([whole], piece), nowhere);
    expect(rings.length).toBeGreaterThan(20);
    expect(rings.filter((ring) => ring[0]!.lon > at(5_100, 0).lon && ring[0]!.lon < at(7_900, 0).lon)).toEqual([]);
  });
  it("does not stand for the whole road, but the whole road's mark stands for it", () => {
    expect(covers(piece.line, whole.line)).toBe(false);
    expect(covers(whole.line, piece.line)).toBe(true);
  });
});

describe("kept on this phone", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => window.localStorage.clear());

  it("a mark is there after a reload, is taken back by Undo, and goes with Delete all data", () => {
    const { undo, road } = markRoad("never", "River Rd", east(0, 4_000))!;
    expect(parseMarkedRoads(window.localStorage.getItem(MARKED_ROADS_STORAGE_KEY))[0]).toMatchObject({ id: road.id, name: "River Rd", mark: "never" });
    expect(ringsOffMarkedRoads(nowhere)).toHaveLength(10);
    undo();
    expect(markedRoads()).toEqual([]);
    expect(LOCAL_DATA_STORAGE_KEYS).toContain(MARKED_ROADS_STORAGE_KEY);
  });
  it("Undo puts back the mark it replaced and leaves one made since", () => {
    markRoad("like", "River Rd", east(0, 4_000));
    const { undo } = markRoad("never", "River Rd", east(0, 4_000))!;
    markRoad("like", "Mill Rd", east(0, 4_000, 900));
    undo();
    expect(markedRoads().map(({ name, mark }) => `${mark} ${name}`).sort()).toEqual(["like Mill Rd", "like River Rd"]);
  });
  it("Undo does not bring back a mark the rider took away in between", () => {
    const other = markRoad("like", "Mill Rd", east(0, 4_000, 900))!;
    const { undo } = markRoad("never", "River Rd", east(0, 4_000))!;
    forgetRoad(other.road.id);
    undo();
    expect(markedRoads()).toEqual([]);
  });
  it("one is forgotten by itself", () => {
    const { road } = markRoad("never", "River Rd", east(0, 4_000))!;
    expect(forgetRoad(road.id)).toBe(true);
    expect(currentAvoidRings(nowhere)).toEqual([]);
  });
  it("what cannot be read is no mark", () => {
    expect(parseMarkedRoads("{oops")).toEqual([]);
    expect(parseMarkedRoads(JSON.stringify([{ id: "a", mark: "maybe", name: null, line: [at(0, 0)], markedAtMs: 1 }, { id: "b", mark: "never", name: null, line: [{ lon: 500, lat: 0 }], markedAtMs: 1 }]))).toEqual([]);
  });
});

describe("what a request carries", () => {
  it("roads far from the way between the ride's places are left out; one halfway along a long trip is not", () => {
    const trip = { places: [at(0, 0), at(600_000, 0)] };
    expect(stayOffRings([never(east(300_000, 301_000, 2_000))], trip).length).toBeGreaterThan(0);
    expect(stayOffRings([never(east(300_000, 301_000, 400_000))], trip)).toEqual([]);
  });
  it("many roads share what there is room for: further apart, and none left out", () => {
    const roads = Array.from({ length: 10 }, (_, index) => never(east(0, 13_000, 2_000 * (index + 1)), `Road ${index}`));
    const rings = stayOffRings(roads, { places: [at(0, 0)] });
    expect(rings.length).toBeLessThanOrEqual(MOST_STAY_OFF_RINGS);
    for (const road of roads) expect(rings.filter((ring) => Math.abs(ring[0]!.lat - road.line[0]!.lat) < 100 * LAT_M).length).toBeGreaterThan(5);
  });
});
