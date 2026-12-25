import { describe, expect, it, vi } from "vitest";

import { freshWayHome, knownOnTheWayHome, newnessOf, outAndBack, placesHome, wayHomeIntent, worthAnotherWayHome } from "@/application/planner/fresh-home";
import type { QuietAnswer, QuietRide } from "@/application/planner/quiet-plan";
import { defaultRideIntent } from "@/domain/ride/create";
import type { Coordinate, RideIntent } from "@/domain/ride/types";
import { cumulativeMeters } from "@/domain/sketch/snap";

/** Places in tenths of a degree from home. */
const at = (x: number, y: number): Coordinate => ({ lon: -75 + x / 10, lat: 40 + y / 10 });
const through = (...places: readonly Coordinate[]): Coordinate[] => places.slice(1).flatMap((to, leg) => {
  const from = places[leg]!;
  return Array.from({ length: 40 }, (_, step) => ({ lon: from.lon + ((to.lon - from.lon) * step) / 40, lat: from.lat + ((to.lat - from.lat) * step) / 40 }));
}).concat(places.at(-1)!);
const lengthOf = (line: readonly Coordinate[]): number => cumulativeMeters(line).at(-1)!;

const HOME = at(0, 0);
const FAR = at(0, 2);
const OUT = through(HOME, at(1, 0), at(1, 2), FAR);
const WEST = through(FAR, at(-1, 2), at(-1, 0), HOME);
const WIDE_WEST = through(FAR, at(-1.4, 2), at(-1.4, 0), HOME);
const LOOP = [...OUT, ...WEST.slice(1)];
const intent: RideIntent = defaultRideIntent();
const loop: RideIntent = { ...intent, shape: "loop", loopHeading: "west" };
const ride = (line: readonly Coordinate[], more: Partial<QuietRide> = {}): QuietRide => ({ line, distanceMeters: lengthOf(line), durationSeconds: lengthOf(line) / 16, surface: null, bendMeters: 0, deadEnd: false, ...more });
const recorded = [{ geometry: LOOP, riddenAt: "2026-06-01T12:00:00Z" }];
/** The planner's ways home, and the whole ride followed as it is asked for. */
const planner = (waysHome: readonly QuietAnswer[], whole: (line: readonly Coordinate[]) => QuietAnswer = (line) => ride(line)) => {
  let turn = 0;
  return vi.fn(async (asked: RideIntent, keepLine?: readonly Coordinate[]): Promise<QuietAnswer> => (keepLine === undefined ? waysHome[turn++ % waysHome.length]! : whole(keepLine)));
};
const look = (ask: ReturnType<typeof planner>, traces = recorded) => freshWayHome({ intent: loop, line: LOOP, durationSeconds: lengthOf(LOOP) / 16, traces, ask });

describe("new to you", () => {
  it("says nothing without a recording, and never that everything is new", () => {
    expect(newnessOf(LOOP, [])).toBeNull();
  });

  it("counts the miles that are in no recorded ride", () => {
    const { newMeters, totalMeters } = newnessOf(LOOP, [{ geometry: OUT }])!;
    expect(newMeters / totalMeters).toBeCloseTo(0.5, 1);
    expect(newnessOf(LOOP, recorded)!.newMeters).toBe(0);
  });

  it("a recording far from here leaves all of it new", () => {
    const { newMeters, totalMeters } = newnessOf(LOOP, [{ geometry: through(at(80, 0), at(81, 0)) }])!;
    expect(newMeters).toBeCloseTo(totalMeters, 0);
  });
});

describe("the way home", () => {
  it("starts at the farthest place of the ride", () => {
    const { out, back } = outAndBack(LOOP)!;
    expect(lengthOf(out) + lengthOf(back)).toBeCloseTo(lengthOf(LOOP), 0);
    expect(lengthOf(out) / lengthOf(LOOP)).toBeGreaterThanOrEqual(0.35);
    expect(lengthOf(out) / lengthOf(LOOP)).toBeLessThanOrEqual(0.65);
  });

  it("is only worth looking into when enough of it was ridden before", () => {
    expect(worthAnotherWayHome(knownOnTheWayHome(LOOP, recorded))).toBe(true);
    expect(worthAnotherWayHome(knownOnTheWayHome(LOOP, [{ geometry: OUT.slice(0, 60) }]))).toBe(false);
    expect(worthAnotherWayHome(knownOnTheWayHome(LOOP, []))).toBe(false);
  });

  it("is asked for to both sides, and straight", () => {
    const [first] = placesHome(FAR, HOME, lengthOf(WEST));
    expect(first![0]).toBeNull();
    expect(Math.sign(first![1]!.lon - HOME.lon)).toBe(-Math.sign(first![2]!.lon - HOME.lon));
  });

  it("asks for a one-way ride with nothing of the rider's recordings in it", () => {
    const asked = wayHomeIntent(loop, FAR, HOME, at(1, 1));
    expect(asked).toMatchObject({ shape: "destination", time: { kind: "none" }, stops: [], roadCharacter: loop.roadCharacter, surface: loop.surface, start: { coordinate: FAR }, finish: { coordinate: HOME } });
  });
});

describe("another way home", () => {
  it("keeps the way out and takes the way home with the most new miles", async () => {
    const ask = planner([ride(WEST), ride(WIDE_WEST), "blocked"]);
    const answer = await look(ask);
    expect(answer.status).toBe("found");
    if (answer.status !== "found") return;
    expect(answer.ride.line.slice(0, 40)).toEqual(LOOP.slice(0, 40));
    expect(answer.newMeters).toBeGreaterThan(20_000);
    // The whole ride was planned as one, along its own line, with no say in its direction.
    expect(ask.mock.calls.at(-1)![1]).toBeDefined();
    expect(ask.mock.calls.at(-1)![0].loopHeading).toBe("any");
  });

  it("does not call riding back over the way out new", async () => {
    expect((await look(planner([ride([...OUT].reverse())]), [{ geometry: WEST, riddenAt: "2026-06-01T12:00:00Z" }])).status).toBe("none");
  });

  it("offers nothing when every way home is as familiar", async () => {
    const ask = planner([ride(WEST)]);
    expect((await look(ask)).status).toBe("none");
    expect(ask.mock.calls.every(([, line]) => line === undefined)).toBe(true);
  });

  it("offers nothing that makes another ride of it", async () => {
    const far = through(FAR, at(-4, 2), at(-4, 0), HOME);
    expect((await look(planner([ride(far)]))).status).toBe("none");
    expect((await look(planner([ride(WIDE_WEST)], (line) => ride(line, { durationSeconds: 90_000 })))).status).toBe("none");
  });

  it("offers nothing the router would not ride as asked", async () => {
    expect((await look(planner([ride(WIDE_WEST)], () => ride(LOOP)))).status).toBe("none");
    expect((await look(planner([ride(WIDE_WEST)], (line) => ride(line, { deadEnd: true })))).status).toBe("none");
  });

  it("says so when nobody answered", async () => {
    expect((await look(planner(["failed"]))).status).toBe("failed");
    expect((await look(planner([ride(WIDE_WEST)], () => "failed"))).status).toBe("failed");
  });

  it("prefers good new miles to plain ones", async () => {
    const wider = through(FAR, at(-1.5, 2), at(-1.5, 0), HOME);
    const good = ride(WIDE_WEST, { bendMeters: 12_000 });
    const answer = await look(planner([ride(wider), good, "blocked"]));
    expect(answer.status === "found" && Math.min(...answer.ride.line.map(({ lon }) => lon))).toBeCloseTo(at(-1.4, 0).lon, 3);
  });
});
