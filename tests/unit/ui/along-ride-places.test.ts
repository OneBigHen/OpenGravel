/**
 * The ride's place-search ordering: where an answer sits on the line the rider
 * is following, and what stopping there costs.
 *
 * Pins the rules: on the way first in riding order, the rest by how near it is
 * (what is behind is never dressed up as "ahead"), free-ride answers ordered by distance from
 * the rider, and no number at all when the ride has not measured the line or its
 * own pace.
 */

import { describe, expect, it } from "vitest";

import type { PlaceMatch } from "@/application/geocoding/place-search";
import {
  alongRideDistanceLabel,
  alongRideExtraLabel,
  alongRidePlaces,
  ALONG_RIDE_RESULT_LIMIT,
  detourMinutes,
  mergeOutcomes,
  searchSpots,
  remainingPaceMetersPerSecond,
} from "@/ui/ride/along-ride-places";

/** A straight north-running line: -75.0 lon, 40.0 → 40.5 lat (about 34.5 mi). */
const LINE = [
  { lon: -75.0, lat: 40.0 },
  { lon: -75.0, lat: 40.5 },
];
const RIDER = { lon: -75.0, lat: 40.05 };

function place(id: string, name: string, lat: number, lon = -75.0): PlaceMatch {
  return {
    id,
    label: `${name}, PA`,
    name,
    context: "Carbon County, PA",
    coordinate: { lon, lat },
    provider: "fixture",
  };
}

describe("alongRidePlaces", () => {
  it("orders answers by distance ahead along the line, behind the rider last", () => {
    const rows = alongRidePlaces({
      places: [
        place("far", "Far Diner", 40.4),
        place("behind", "Passed Cafe", 40.01),
        place("near", "Near Coffee", 40.1),
      ],
      line: LINE,
      position: RIDER,
    });
    expect(rows.map((row) => row.place.name)).toEqual(["Near Coffee", "Far Diner", "Passed Cafe"]);
    expect(rows[0]?.aheadMeters).toBeGreaterThan(0);
    expect(rows[0]?.aheadMeters).toBeLessThan(rows[1]?.aheadMeters ?? 0);
    expect(rows[2]?.aheadMeters).toBeLessThan(0);
    expect(alongRideDistanceLabel(rows[0]!)).toMatch(/ mi ahead$/);
    expect(alongRideDistanceLabel(rows[2]!)).toBe("2.8 mi back");
  });

  it("puts what is on the way before a nearer place off the route, and the place asked for by name before both", () => {
    const input = {
      places: [place("off", "Wawa West", 40.06, -75.12), place("on", "Wawa Market", 40.45), place("town", "Wawa", 40.02, -75.3)],
      line: LINE, position: RIDER, remainingMeters: 50_000, remainingSeconds: 3_000,
    };
    expect(alongRidePlaces(input).map((row) => row.place.id)).toEqual(["on", "off", "town"]);
    expect(alongRidePlaces({ ...input, query: "wawa" }).map((row) => row.place.id)).toEqual(["town", "on", "off"]);
  });

  it("asks around the rider and down the road, never past its end", () => {
    expect(searchSpots(LINE, RIDER, null).map((spot) => spot?.lat.toFixed(2))).toEqual(["40.05", "40.27"]);
    expect(searchSpots(LINE, { lon: -75.0, lat: 40.45 }, null)).toHaveLength(1);
    expect(searchSpots([], RIDER, null)).toEqual([RIDER]);
    expect(searchSpots(LINE, null, null)).toEqual([null]);
  });

  it("merges the spots' answers once each, and is unavailable only when every spot is", () => {
    const a = place("a", "Near Coffee", 40.1);
    const down = { status: "unavailable", reason: "down" } as const;
    expect(mergeOutcomes([{ status: "ok", places: [a] }, down, { status: "ok", places: [a, place("b", "Far Diner", 40.4)] }])).toMatchObject({ status: "ok", places: [{ id: "a" }, { id: "b" }] });
    expect(mergeOutcomes([down, down])).toEqual(down);
  });

  it("measures a detour at the ride's own remaining pace, and says nothing without one", () => {
    const withPace = alongRidePlaces({
      places: [place("off", "Off Route Diner", 40.1, -75.012)],
      line: LINE,
      position: RIDER,
      remainingMeters: 40_000,
      remainingSeconds: 2_400, // about 37 mph: a mile off route costs ~2 min out and back
    });
    expect(withPace[0]?.offMeters).toBeGreaterThan(700);
    expect(withPace[0]?.extraMinutes).toBeGreaterThanOrEqual(2);
    expect(alongRideExtraLabel(withPace[0]!.extraMinutes)).toMatch(/^~\+\d+ min$/);

    const withoutPace = alongRidePlaces({
      places: [place("off", "Off Route Diner", 40.1, -75.012)],
      line: LINE,
      position: RIDER,
    });
    expect(withoutPace[0]?.extraMinutes).toBeNull();
    expect(alongRideExtraLabel(withoutPace[0]!.extraMinutes)).toBeNull();
  });

  it("orders a Free Ride's answers by distance from the rider, and says away not ahead", () => {
    const rows = alongRidePlaces({
      places: [place("far", "Far Cafe", 40.3), place("near", "Near Cafe", 40.07)],
      line: [],
      position: RIDER,
    });
    expect(rows.map((row) => row.place.name)).toEqual(["Near Cafe", "Far Cafe"]);
    expect(rows[0]?.aheadMeters).toBeNull();
    expect(rows[0]?.awayMeters).toBeGreaterThan(0);
    expect(alongRideDistanceLabel(rows[0]!)).toMatch(/ mi away$/);
    // No line means no detour to measure: unknown, not zero.
    expect(rows[0]?.extraMinutes).toBeNull();
  });

  it("keeps the geocoder's order and states no distance without a fix or a line", () => {
    const rows = alongRidePlaces({
      places: [place("a", "First Cafe", 40.3), place("b", "Second Cafe", 40.1)],
      line: LINE,
      position: null,
    });
    expect(rows.map((row) => row.place.name)).toEqual(["First Cafe", "Second Cafe"]);
    expect(rows[0]?.aheadMeters).toBeNull();
    expect(rows[0]?.awayMeters).toBeNull();
    expect(alongRideDistanceLabel(rows[0]!)).toBeNull();
  });

  it("shows a short list, not a page", () => {
    const places = Array.from({ length: ALONG_RIDE_RESULT_LIMIT + 3 }, (_, index) =>
      place(`p${index}`, `Place ${index}`, 40.05 + index * 0.01),
    );
    expect(alongRidePlaces({ places, line: LINE, position: RIDER })).toHaveLength(ALONG_RIDE_RESULT_LIMIT);
  });
});

describe("detour minutes", () => {
  it("is zero on the road, a whole minute off it, and unknown without a pace", () => {
    const pace = remainingPaceMetersPerSecond(40_000, 2_400);
    expect(pace).not.toBeNull();
    expect(detourMinutes(40, pace)).toBe(0);
    expect(detourMinutes(800, pace)).toBeGreaterThanOrEqual(1);
    expect(detourMinutes(800, null)).toBeNull();
    expect(alongRideExtraLabel(0)).toBeNull();
  });

  it("refuses a pace the ride did not measure", () => {
    expect(remainingPaceMetersPerSecond(null, 600)).toBeNull();
    expect(remainingPaceMetersPerSecond(4_000, null)).toBeNull();
    expect(remainingPaceMetersPerSecond(0, 600)).toBeNull();
    expect(remainingPaceMetersPerSecond(4_000, 0)).toBeNull();
  });
});
