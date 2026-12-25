import { describe, expect, it } from "vitest";

import { canTurnRound, compareWays, goesAlong, runsAgainst, timeAgainst, turnedRound, worthTurning, type WayOutlook } from "@/application/planner/other-way";
import { createRideDocument } from "@/domain/ride/create";

const HOUR = Date.parse("2026-12-24T20:00:00Z");
const sky = (chances: readonly (number | null)[], words: string | null = "Cloudy"): NonNullable<WayOutlook["samples"]> =>
  chances.map((rainChancePct, at) => ({ eta: new Date(HOUR + at * 20 * 60_000).toISOString(), tempF: 55, rainChancePct, shortForecast: words }));
const sun = (minutes: number): NonNullable<WayOutlook["glare"]> => ({
  ahead: minutes === 0 ? [] : [{ fromMeters: 0, toMeters: 1, startMs: HOUR, endMs: HOUR + minutes * 60_000, vertexIndex: 0, lowestAltitude: 5 }],
  behind: [], aheadSeconds: minutes * 60, behindSeconds: 0,
});

describe("the same loop the other way round", () => {
  it("says when the other way meets less rain, with both numbers", () => {
    expect(compareWays({ samples: sky([10, 60, 20]), glare: null }, { samples: sky([10, 20, 10]), glare: null }))
      .toEqual({ kind: "better", title: "Less rain the other way", detail: "Rain up to 20%, not 60%" });
    expect(compareWays({ samples: sky([10, 20]), glare: null }, { samples: sky([10, 60]), glare: null }).kind).toBe("worse");
  });

  it("calls a few points the same forecast", () => {
    expect(compareWays({ samples: sky([30, 40]), glare: null }, { samples: sky([30, 30]), glare: null }))
      .toEqual({ kind: "same", title: "Much the same sky either way", detail: "Rain up to 30%, not 40%" });
    expect(compareWays({ samples: sky([20, 40]), glare: null }, { samples: sky([40, 20]), glare: null }).detail).toBe("Rain up to 40% either way");
  });

  it("never compares rain when either way is missing a reading", () => {
    for (const [here, there] of [[sky([80, 80]), sky([null, 0])], [sky([80, null]), sky([0, 0])], [null, sky([0, 0])], [sky([80]), null], [[], sky([0])]] as const) {
      expect(compareWays({ samples: here, glare: null }, { samples: there, glare: null })).toEqual({ kind: "unknown", title: "No forecast to compare the two ways", detail: null });
    }
  });

  it("puts a storm one way above a few points of rain", () => {
    const here = { samples: sky([40, 40], "Chance Thunderstorms"), glare: null };
    expect(compareWays(here, { samples: sky([40, 35]), glare: null }).title).toBe("Less storm risk the other way");
    expect(worthTurning(here)).toBe(true);
  });

  it("weighs low sun, and only where the sky lets it show", () => {
    const clear = sky([0, 0], "Sunny");
    expect(compareWays({ samples: clear, glare: sun(12) }, { samples: clear, glare: sun(0) }))
      .toEqual({ kind: "better", title: "Less low sun the other way", detail: "Rain up to 0% either way · No low sun in your eyes, not 12 min of it" });
    expect(compareWays({ samples: clear, glare: sun(0) }, { samples: clear, glare: sun(12) }).detail).toContain("12 min of low sun in your eyes, none this way");
    expect(compareWays({ samples: sky([0, 0], "Overcast"), glare: sun(12) }, { samples: clear, glare: sun(0) }).kind).toBe("same");
    // The sun needs no forecast: it is there whether or not the sky could be read.
    expect(compareWays({ samples: null, glare: sun(12) }, { samples: null, glare: sun(0) })).toMatchObject({ kind: "better", detail: "No low sun in your eyes, not 12 min of it" });
  });

  it("never calls clouds one forecast saw a difference in sun", () => {
    // Only one of the two skies could be read, and it is overcast.
    for (const [here, there] of [[null, sky([0, 0], "Overcast")], [sky([0, 0], "Overcast"), null], [[], sky([0, 0], "Overcast")]] as const) {
      expect(compareWays({ samples: here, glare: sun(20) }, { samples: there, glare: sun(20) }).kind).toBe("unknown");
    }
  });

  it("says both sides when one way trades rain for sun", () => {
    const clear = "Partly Sunny";
    expect(compareWays({ samples: sky([60, 60], clear), glare: sun(0) }, { samples: sky([10, 10], clear), glare: sun(20) }))
      .toMatchObject({ kind: "mixed", title: "Less rain the other way, but more low sun" });
  });

  it("only looks by itself when this way has something to be spared", () => {
    expect(worthTurning({ samples: sky([10, 20]), glare: sun(2) })).toBe(false);
    expect(worthTurning({ samples: sky([10, 30]), glare: null })).toBe(true);
    expect(worthTurning({ samples: null, glare: sun(6) })).toBe(true);
    expect(worthTurning({ samples: sky([null, 90]), glare: null })).toBe(false);
  });

  it("knows the same roads the other way from the same roads this way", () => {
    const corners = [[-75, 40], [-75, 40.1], [-74.9, 40.1], [-74.9, 40], [-75, 40]] as const;
    const ride = corners.slice(1).flatMap(([lon, lat], at) => Array.from({ length: 20 }, (_, step) => ({ lon: corners[at]![0] + (lon - corners[at]![0]) * (step / 20), lat: corners[at]![1] + (lat - corners[at]![1]) * (step / 20) }))).concat({ lon: -75, lat: 40 });
    const back = [...ride].reverse();
    expect(goesAlong(back, back)).toBe(true);
    // The planner could not turn it and answered with the ride as it was.
    expect(goesAlong(ride, back)).toBe(false);
    // Half of it on other roads is another ride.
    expect(goesAlong(back.map((point) => (point.lat > 40.05 ? { ...point, lat: point.lat + 0.02 } : point)), back)).toBe(false);
    // A loop is at its start twice: a first point a few metres short of home is still the start of the ride.
    expect(goesAlong([{ lon: -74.99995, lat: 40.00005 }, ...back.slice(1)], back)).toBe(true);
    // Round a one-way street, the rest of the ride comes a little later.
    expect(goesAlong([...back.slice(0, 5), { lon: -74.985, lat: 39.995 }, ...back.slice(5)], back)).toBe(true);
    expect(goesAlong([], back)).toBe(false);
  });

  it("tells a line ridden before from the ride turned round since", () => {
    const corners = [[-75, 40], [-75, 40.1], [-74.9, 40.1], [-74.9, 40], [-75, 40]] as const;
    const ride = corners.slice(1).flatMap(([lon, lat], at) => Array.from({ length: 20 }, (_, step) => ({ lon: corners[at]![0] + (lon - corners[at]![0]) * (step / 20), lat: corners[at]![1] + (lat - corners[at]![1]) * (step / 20) })));
    expect(runsAgainst(ride, [...ride].reverse())).toBe(true);
    expect(runsAgainst(ride, ride)).toBe(false);
    // A stop since then led it off to one side for a while.
    expect(runsAgainst(ride, [...ride.slice(0, 30), { lon: -74.95, lat: 40.13 }, ...ride.slice(35)].reverse())).toBe(true);
    expect(runsAgainst([], ride)).toBe(false);
  });

  it("says what it costs in time, and calls a much longer way another ride", () => {
    expect(timeAgainst(7_740, 6_720)).toBe("17 min longer");
    expect(timeAgainst(6_300, 7_020)).toBe("12 min shorter");
    expect(timeAgainst(7_620, 7_740)).toBeNull();
    const out = Array.from({ length: 50 }, (_, at) => ({ lon: -75 + at * 0.002, lat: 40 }));
    const detour = [...out.slice(0, 25), { lon: -74.951, lat: 40.012 }, ...out.slice(25)];
    expect(goesAlong(out, out)).toBe(true);
    expect(goesAlong(detour, out)).toBe(false);
  });

  it("turns the order of the stops and nothing else the rider asked for", () => {
    const { intent } = createRideDocument();
    const stop = (id: string) => ({ id, kind: "stop", label: id, coordinate: { lon: -75, lat: 40 }, provenance: { type: "map", selectedAt: "2026-12-24T00:00:00Z" } }) as unknown as (typeof intent.stops)[number];
    const loop = { ...intent, shape: "loop" as const, stops: [stop("a"), stop("b")], loopHeading: "north" as const };
    expect(turnedRound(loop)).toEqual({ ...loop, stops: [loop.stops[1], loop.stops[0]], loopHeading: "any" });
    expect(canTurnRound(loop)).toBe(true);
    expect(canTurnRound({ ...loop, shape: "destination" })).toBe(false);
    expect(canTurnRound({ ...loop, roadSpans: [{}] as unknown as typeof loop.roadSpans })).toBe(false);
  });
});
