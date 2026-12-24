import { describe, expect, it } from "vitest";

import { headBackDirection, toRouteText, trackGuidance } from "@/application/ride-session/head-back";

/** A road running due north along lon -75.0; the rider sits 150 m east of it. */
const LINE = [
  { lon: -75.0, lat: 40.0 },
  { lon: -75.0, lat: 40.1 },
];
const EAST_OF_ROAD = { lon: -75.0 + 150 / (111_320 * Math.cos((40.05 * Math.PI) / 180)), lat: 40.05 };

describe("headBackDirection", () => {
  it("says turn around when the route is behind the rider", () => {
    // Riding east, away from the road to the west.
    expect(headBackDirection(LINE, EAST_OF_ROAD, 90)?.glyph).toBe("uturn");
  });

  it("says left or right from the direction of travel", () => {
    // Riding north with the road to the west: the road is on the left.
    expect(headBackDirection(LINE, EAST_OF_ROAD, 0)?.glyph).toBe("left");
    // Riding south with the road to the west: on the right.
    expect(headBackDirection(LINE, EAST_OF_ROAD, 180)?.glyph).toBe("right");
  });

  it("says straight when the route is ahead", () => {
    expect(headBackDirection(LINE, EAST_OF_ROAD, 270)?.glyph).toBe("straight");
  });

  it("measures the way to the nearest point and never guesses a side without a heading", () => {
    const result = headBackDirection(LINE, EAST_OF_ROAD, null);
    expect(result?.glyph).toBe("straight");
    expect(result?.meters).toBeGreaterThan(145);
    expect(result?.meters).toBeLessThan(155);
  });

  it("has nothing to say without a line", () => {
    expect(headBackDirection([], EAST_OF_ROAD, 0)).toBeNull();
  });
});

describe("toRouteText: starting a little way off the line", () => {
  const line = [{ lon: -75.0, lat: 40.0 }, { lon: -75.0, lat: 40.01 }];
  // About 85 m east of the line.
  const lot = { lon: -74.999, lat: 40.005 };
  const base = { locating: true, matchedOnce: false, fixGood: true, secondsSinceStart: 20, line, position: lot, formatDistance: (m: number) => `${Math.round(m * 3.28084)} ft` };

  it("says how far the route is before the first match", () => {
    expect(toRouteText(base)).toMatch(/^Head to the route · \d+ ft$/);
  });

  it("stays quiet once the rider has been on the route, on a poor fix, near the line, or when not locating", () => {
    expect(toRouteText({ ...base, matchedOnce: true })).toBeNull();
    expect(toRouteText({ ...base, fixGood: false })).toBeNull();
    expect(toRouteText({ ...base, position: { lon: -75.0001, lat: 40.005 } })).toBeNull();
    expect(toRouteText({ ...base, locating: false })).toBeNull();
    expect(toRouteText({ ...base, formatDistance: () => "now" })).toBeNull();
    // A restored ride, or one well under way, is never "starting".
    expect(toRouteText({ ...base, secondsSinceStart: 900 })).toBeNull();
    expect(toRouteText({ ...base, secondsSinceStart: null })).toBeNull();
  });

  it("keeps saying it while the rider sits off the line, however long they take", () => {
    expect(toRouteText({ ...base, locating: false, offRoute: true, secondsSinceStart: 900 })).toMatch(/^Head to the route/);
    expect(toRouteText({ ...base, locating: false, offRoute: true, matchedOnce: true })).toBeNull();
    // Just reached the road: never a flash of "Head back" with a new-route button.
    expect(toRouteText({ ...base, locating: false, offRoute: true, formatDistance: () => "now" })).toBe("Finding you on the route…");
    // Off the line is judged from 35 m, so 38 m must not fall back to "Head back".
    expect(toRouteText({ ...base, locating: false, offRoute: true, position: { lon: -74.99955, lat: 40.005 } })).toMatch(/^Head to the route/);
  });
});

describe("trackGuidance: riding a track that has no turns of its own", () => {
  // South down one road, then west.
  const line = [{ lon: -75.0, lat: 40.01 }, { lon: -75.0, lat: 40.0 }, { lon: -75.02, lat: 40.0 }];
  const base = { line, headingDegrees: 180, alongMeters: 0, nextAlongMeters: 2_800, nextName: "Start", offLine: false };

  it("points along the track and counts down the track itself, never a compass bearing", () => {
    expect(trackGuidance({ ...base, position: line[0]! })).toEqual({ glyph: "straight", meters: 2_800, text: "Follow the track to Start" });
    const corner = trackGuidance({ ...base, position: { lon: -75.0, lat: 40.0009 }, alongMeters: 1_012 })!;
    expect(corner).toMatchObject({ glyph: "right", text: "Track turns right" });
    expect(corner.meters).toBeGreaterThan(60);
    expect(corner.meters).toBeLessThan(105);
    expect(trackGuidance({ ...base, position: line[0]!, headingDegrees: 0 })?.text).toBe("Turn around to Start");
  });

  it("says where the track is to a rider who has left it", () => {
    const east = { lon: -74.998, lat: 40.005 };
    expect(trackGuidance({ ...base, position: east, offLine: true })?.text).toBe("The track is on your right");
    expect(trackGuidance({ ...base, position: east, headingDegrees: 90, offLine: true })?.text).toBe("Turn around, the track is behind you");
    expect(trackGuidance({ ...base, position: east, headingDegrees: null, offLine: true })?.text).toBe("Head back to the track");
  });
});
