import { describe, expect, it } from "vitest";

import { prizeLoopHeadings, angleBetween, roundTripOpenness, roundTripReaches, spreadHeadings } from "@/application/planner/prize-loop-headings";
import { DETOUR_LENGTHS, prizeTripDetours } from "@/application/planner/prize-trip-detours";
import {
  PRIZE_INDEX_COLUMNS,
  parsePrizeIndex,
  prizeCellKey,
  prizeCellOf,
  prizeIndexFromCells,
  type PrizeCell,
} from "@/application/roads/prize-index";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

const HEADER = PRIZE_INDEX_COLUMNS.join("\t");

describe("prize index file", () => {
  it("reads cells, anchors and notes, and keeps an unknown surface out of dirt", () => {
    const text = [
      "# cellLat=0.01 cellLon=0.013",
      HEADER,
      "4026\t-6193\t2791\t519\t0\t145\t0\t1662\t1662\t\t\t\t\t40.260467\t-80.504500\t7\t0.839\t1",
      "4100\t-5900\t5000\t1200\t300\t0\t0\t4000\t0\t41.005\t-76.69\t90\t800\t\t\t\t\t",
      "",
    ].join("\n");
    const parsed = parsePrizeIndex(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const index = prizeIndexFromCells(parsed.cells, "test.tsv");
    expect(index.availability()).toEqual({ available: true, path: "test.tsv", cellCount: 2 });
    expect(index.cellAt(4026, -6193)).toEqual({
      roadMeters: 2791, dirtMeters: 519, bendMeters: 145, busyMeters: 0, throughMeters: 1662,
      curvyAnchor: { lat: 40.260467, lon: -80.5045 },
    });
    // Rough dirt (grade 3-4 tracks) is a column of its own, never part of dirt metres.
    expect(index.cellAt(4100, -5900)?.dirtMeters).toBe(1200);
    expect(index.cellAt(4100, -5900)?.dirtAnchor).toEqual({ lat: 41.005, lon: -76.69 });
    expect(index.cellAt(1, 1)).toBeUndefined();
  });

  it("refuses a file whose columns it does not know", () => {
    expect(parsePrizeIndex("i\tj\troadM\n1\t2\t3\n")).toEqual({ ok: false, reason: "unknown-columns" });
    expect(parsePrizeIndex("# only notes\n")).toEqual({ ok: false, reason: "no-header" });
  });

  it("files a point under the cell that contains it", () => {
    expect(prizeCellOf({ lat: 40.2605, lon: -80.5045 })).toEqual([4026, -6193]);
    expect(prizeCellKey(4026, -6193)).not.toBe(prizeCellKey(4026, -6194));
  });
});

/**
 * A grid of plain road with a band of mapped dirt to one side of the start.
 * `roadAt` false leaves a cell out (no roads: off the map).
 */
function syntheticIndex(prizeAt: (centre: Coordinate) => number, roadAt: (centre: Coordinate) => boolean = () => true): ReturnType<typeof prizeIndexFromCells> {
  const cells = new Map<number, PrizeCell>();
  for (let i = 3950; i <= 4150; i += 1) {
    for (let j = -6000; j <= -5800; j += 1) {
      const centre = { lat: (i + 0.5) * 0.01, lon: (j + 0.5) * 0.013 };
      if (!roadAt(centre)) continue;
      const dirt = prizeAt(centre);
      cells.set(prizeCellKey(i, j), {
        roadMeters: 3_000,
        dirtMeters: dirt,
        bendMeters: dirt / 4,
        busyMeters: 0,
        throughMeters: 3_000,
        ...(dirt > 0 ? { dirtAnchor: centre, curvyAnchor: centre } : {}),
      });
    }
  }
  return prizeIndexFromCells(cells);
}

const START: Coordinate = { lat: 40.505, lon: -76.7065 };

describe("prize loop headings", () => {
  it("heads toward the side of the start where the dirt lies, best first and spread apart", () => {
    // Dirt only east of the start; more of it to the north-east.
    const index = syntheticIndex((centre) => (centre.lon > START.lon + 0.05 ? (centre.lat > START.lat ? 1_500 : 600) : 0));
    const headings = prizeLoopHeadings({ index, origin: START, targetMinutes: 180, kind: "dirt", count: 3 });
    expect(headings.length).toBeGreaterThan(0);
    expect(angleBetween(headings[0]!, 45)).toBeLessThan(60);
    for (const heading of headings) expect(angleBetween(heading, 90)).toBeLessThan(100);
    for (let a = 0; a < headings.length; a += 1) {
      for (let b = a + 1; b < headings.length; b += 1) expect(angleBetween(headings[a]!, headings[b]!)).toBeGreaterThanOrEqual(60);
    }
  });

  it("looks other ways each time the same loop is asked for again, until none is left", () => {
    const index = syntheticIndex(() => 400);
    const ask = (repeat: number) => prizeLoopHeadings({ index, origin: START, targetMinutes: 120, kind: "dirt", count: 3, repeat });
    const first = ask(0);
    const again = ask(1);
    expect(first).toHaveLength(3);
    expect(again.length).toBeGreaterThan(0);
    for (const way of again) for (const taken of first) expect(angleBetween(way, taken)).toBeGreaterThanOrEqual(25);
    expect(ask(50)).toEqual([]);
  });

  it("gives nothing when there is nothing to collect", () => {
    expect(prizeLoopHeadings({ index: syntheticIndex(() => 0), origin: START, targetMinutes: 180, kind: "dirt", count: 3 })).toEqual([]);
    expect(prizeLoopHeadings({ index: prizeIndexFromCells(new Map()), origin: START, targetMinutes: 180, kind: "curvy", count: 3 })).toEqual([]);
  });

  it("skips a way whose engine loop points would land off the map", () => {
    // The map ends 0.06° (about 7 km) south of the start, like Green Buch at the
    // Maryland line; the best dirt lies just inside it, south-east.
    const edge = START.lat - 0.06;
    const index = syntheticIndex(
      (centre) => (centre.lat < START.lat - 0.02 && centre.lon > START.lon ? 1_500 : centre.lat > START.lat + 0.05 ? 300 : 0),
      (centre) => centre.lat > edge,
    );
    // A 45 km round trip puts one point 15 km out: south runs off the map, north and east do not.
    const short = (bearing: number): boolean => roundTripReaches(index, START, bearing, 45);
    expect(short(180)).toBe(false);
    expect(short(150)).toBe(false);
    expect(short(0)).toBe(true);
    expect(short(90)).toBe(true);
    // Past 50 km the engine places more points, each turned on from the last:
    // a loop starting east then turns south, into the edge.
    expect(roundTripReaches(index, START, 90, 60)).toBe(false);
    expect(roundTripReaches(index, START, 90, 120)).toBe(false);
    expect(roundTripReaches(index, START, 0, 120)).toBe(true);
    const reaches = (bearing: number): boolean => roundTripReaches(index, START, bearing, 60);
    const unchecked = prizeLoopHeadings({ index, origin: START, targetMinutes: 120, kind: "dirt", count: 3 });
    expect(unchecked.some((heading) => !reaches(heading))).toBe(true);
    const headings = prizeLoopHeadings({ index, origin: START, targetMinutes: 120, kind: "dirt", count: 3, reaches });
    expect(headings.length).toBeGreaterThan(0);
    for (const heading of spreadHeadings(headings, 3, reaches)) expect(reaches(heading)).toBe(true);
    // No way left: fewer seeds come back, never a way off the map.
    expect(spreadHeadings([0], 3, (bearing) => bearing === 0)).toEqual([0]);
  });

  it("spreads extra seeds into the widest gaps left between the good directions", () => {
    expect(spreadHeadings([10, 130, 250], 3)).toEqual([10, 130, 250]);
    const one = spreadHeadings([90], 3);
    expect(one).toHaveLength(3);
    expect(one[0]).toBe(90);
    expect(angleBetween(one[1]!, 90)).toBe(180);
    for (const heading of one.slice(1)) expect(angleBetween(heading, 90)).toBeGreaterThanOrEqual(90);
    const two = spreadHeadings([344, 48], 3);
    expect(Math.min(angleBetween(two[2]!, 344), angleBetween(two[2]!, 48))).toBeGreaterThanOrEqual(140);
    expect(spreadHeadings([], 3)).toEqual([]);
  });

  it("does not fill the gap with the city", () => {
    const city = (bearing: number): number => (angleBetween(bearing, 180) < 60 ? 0.1 : 1);
    for (const heading of spreadHeadings([0], 3, undefined, city)) expect(angleBetween(heading, 180)).toBeGreaterThanOrEqual(60);
  });

  it("leaves the streets of a town for the country, where the bends count the same", () => {
    const start: Coordinate = { lat: 40.2, lon: -75.1 };
    const [row, column] = prizeCellOf(start);
    const cells = new Map<number, PrizeCell>();
    for (let i = row - 60; i <= row + 60; i += 1) {
      for (let j = column - 60; j <= column + 60; j += 1) {
        const centre = { lat: (i + 0.5) * 0.01, lon: (j + 0.5) * 0.013 };
        cells.set(prizeCellKey(i, j), { roadMeters: centre.lat < start.lat ? 20_000 : 4_000, dirtMeters: 0, bendMeters: 200, busyMeters: 0, throughMeters: 4_000, curvyAnchor: centre });
      }
    }
    const index = prizeIndexFromCells(cells);
    expect(roundTripOpenness(index, start, 0, 60)).toBeGreaterThan(roundTripOpenness(index, start, 180, 60) * 3);
    const [best] = prizeLoopHeadings({ index, origin: start, targetMinutes: 120, kind: "mixed", avoidTowns: true, count: 1 });
    expect(angleBetween(best!, 0)).toBeLessThan(60);
  });
});

describe("prize trip detours", () => {
  const destination: Coordinate = { lat: 40.505, lon: -76.2065 };
  const lengthOf = (points: readonly Coordinate[]): number => [START, ...points, destination].reduce((sum, point, at, all) => at === 0 ? 0 : sum + haversine(all[at - 1]!, point), 0);

  it("swings a trip through the good roads beside it, never longer than asked", () => {
    // Dirt in a band north of the straight line, none on it or south of it.
    const index = syntheticIndex((centre) => (centre.lat > 40.55 && centre.lat < 40.62 ? 1_500 : 0));
    const ways = prizeTripDetours({ index, origin: START, destination, kind: "dirt" });
    expect(ways.length).toBeGreaterThan(0);
    expect(ways.length).toBeLessThanOrEqual(DETOUR_LENGTHS.length);
    for (const way of ways) {
      expect(lengthOf(way)).toBeLessThanOrEqual(haversine(START, destination) * DETOUR_LENGTHS[0] * 1.001);
      for (const point of way) expect(point.lat).toBeGreaterThan(40.55);
      // Passed in riding order, never back and forth.
      expect([...way].sort((a, b) => a.lon - b.lon)).toEqual(way);
    }
  });

  it("asks for nothing when nothing good is near, the trip is very short or long, or there is no index", () => {
    const index = syntheticIndex((centre) => (centre.lat > 41.2 ? 1_500 : 0));
    expect(prizeTripDetours({ index, origin: START, destination, kind: "dirt" })).toEqual([]);
    const everywhere = syntheticIndex(() => 1_500);
    expect(prizeTripDetours({ index: everywhere, origin: START, destination: { lat: 40.53, lon: -76.68 }, kind: "dirt" })).toEqual([]);
    expect(prizeTripDetours({ index: everywhere, origin: START, destination: { lat: 40.5, lon: -74.9 }, kind: "dirt" })).toEqual([]);
    expect(prizeTripDetours({ index: prizeIndexFromCells(new Map()), origin: START, destination, kind: "curvy" })).toEqual([]);
  });
});
