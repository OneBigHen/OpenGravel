/**
 * The heading-up ride camera (DV-10): bearing, zoom and tilt rules, without a
 * renderer.
 */

import { describe, expect, it } from "vitest";

import {
  RIDE_CAMERA_PITCH,
  bearingBetween,
  nearestOnLine,
  rideCameraFor,
  roadAhead,
  routeBearingAt,
  zoomForSpeed,
} from "@/application/map/ride-camera";

/** A straight line heading due east along 40.13° N, about 850 m per 0.01°. */
const EAST = [
  { lon: -75.45, lat: 40.13 },
  { lon: -75.44, lat: 40.13 },
  { lon: -75.43, lat: 40.13 },
];

describe("ride camera (DV-10)", () => {
  it("reads bearings clockwise from north", () => {
    expect(bearingBetween({ lon: 0, lat: 0 }, { lon: 0, lat: 1 })).toBeCloseTo(0, 5);
    expect(bearingBetween({ lon: 0, lat: 0 }, { lon: 1, lat: 0 })).toBeCloseTo(90, 5);
    expect(bearingBetween({ lon: 0, lat: 0 }, { lon: -1, lat: 0 })).toBeCloseTo(270, 5);
  });

  it("finds the nearest point on the line and how far off it the rider is", () => {
    const nearest = nearestOnLine(EAST, { lon: -75.445, lat: 40.131 });
    expect(nearest?.index).toBe(0);
    expect(nearest?.point.lat).toBeCloseTo(40.13, 6);
    expect(nearest?.meters).toBeGreaterThan(100);
    expect(nearest?.meters).toBeLessThan(120);
  });

  it("turns the route ahead up the screen when the rider is on it", () => {
    expect(routeBearingAt(EAST, { lon: -75.445, lat: 40.1301 })).toBeCloseTo(90, 0);
    // Far off the line, its direction says nothing about the rider.
    expect(routeBearingAt(EAST, { lon: -75.445, lat: 40.2 })).toBeNull();
  });

  it("prefers the GPS course while moving, and keeps the last bearing when stopped off-route", () => {
    const moving = rideCameraFor({
      position: { lon: -75.445, lat: 40.13 },
      headingDegrees: 120,
      speedMps: 15,
      routeLine: EAST,
      maneuverMeters: null,
      previousBearing: null,
    });
    expect(moving.bearing).toBe(120);

    const stoppedOnRoute = rideCameraFor({
      position: { lon: -75.445, lat: 40.13 },
      headingDegrees: 300,
      speedMps: 0.4,
      routeLine: EAST,
      maneuverMeters: null,
      previousBearing: 10,
    });
    expect(stoppedOnRoute.bearing).toBeCloseTo(90, 0);

    const stoppedAway = rideCameraFor({
      position: { lon: -75.445, lat: 40.2 },
      headingDegrees: 300,
      speedMps: null,
      routeLine: EAST,
      maneuverMeters: null,
      previousBearing: 10,
    });
    expect(stoppedAway.bearing).toBe(10);
    expect(stoppedAway.pitch).toBe(RIDE_CAMERA_PITCH);
  });

  it("sees further at speed and zooms in for a close turn", () => {
    expect(zoomForSpeed(5)).toBeGreaterThan(zoomForSpeed(30));
    const openRoad = rideCameraFor({
      position: { lon: -75.445, lat: 40.13 },
      headingDegrees: 90,
      speedMps: 27,
      routeLine: EAST,
      maneuverMeters: 2_000,
      previousBearing: null,
    });
    const turning = rideCameraFor({
      position: { lon: -75.445, lat: 40.13 },
      headingDegrees: 90,
      speedMps: 27,
      routeLine: EAST,
      maneuverMeters: 150,
      previousBearing: null,
    });
    expect(turning.zoom).toBeGreaterThan(openRoad.zoom);
  });

  it("stands back on a Free Ride so the good roads around are on the map", () => {
    const riding = { position: EAST[0]!, headingDegrees: 90, speedMps: 15, routeLine: [], maneuverMeters: null, previousBearing: null };
    expect(rideCameraFor({ ...riding, roaming: true }).zoom).toBe(rideCameraFor(riding).zoom - 2);
  });

  /** East, then a sweep to the south: the road ahead leaves the way the rider points. */
  const SWEEP = [{ lon: -75.45, lat: 40.13 }, { lon: -75.449, lat: 40.13 }, { lon: -75.4485, lat: 40.1297 }, { lon: -75.4483, lat: 40.129 }, { lon: -75.4483, lat: 40.12 }];
  const riding = { position: EAST[0]!, headingDegrees: 90, speedMps: 23, routeLine: EAST, alongMeters: 0, maneuverMeters: null, previousBearing: null };

  it("over 3D hills looks far down a straight road, from higher up in town and at a bend, and highest at a turn", () => {
    expect(Math.round(rideCameraFor(riding).hillPitch)).toBe(73);
    expect(rideCameraFor({ ...riding, speedMps: 7 }).hillPitch).toBe(60);
    const bend = rideCameraFor({ ...riding, routeLine: SWEEP });
    expect(bend.hillPitch).toBeGreaterThanOrEqual(63);
    expect(bend.hillPitch).toBeLessThan(68);
    expect(rideCameraFor({ ...riding, routeLine: SWEEP, maneuverMeters: 50 }).hillPitch).toBe(50);
    // A flat map keeps its own tilt whatever the road does.
    expect(bend.pitch).toBe(RIDE_CAMERA_PITCH);
  });

  it("turns a little toward a bend and makes room for its exit, and never past a turn not made yet", () => {
    const bend = rideCameraFor({ ...riding, routeLine: SWEEP });
    expect(bend.bearing).toBeGreaterThan(94);
    expect(bend.bearing).toBeLessThanOrEqual(108);
    expect(bend.shift).toBeLessThan(-8);
    const straight = { bend: 0, lead: 0, shift: 0 };
    expect(roadAhead(SWEEP, 0, 90, 23, 80).bend).toBe(0);
    // No trusted place on the line, no course, or a course that is not the road's: nothing is foretold.
    expect(roadAhead(SWEEP, null, 90, 23, null)).toEqual(straight);
    expect(roadAhead(SWEEP, 0, null, 23, null)).toEqual(straight);
    expect(roadAhead(SWEEP, 0, 270, 23, null)).toEqual(straight);
  });

  it("eases back out of a turn instead of dropping at once", () => {
    const seconds = (gone: number) => rideCameraFor({ ...riding, previousApproach: { approach: 1, seconds: gone } }).hillPitch;
    expect(seconds(1)).toBeCloseTo(56, 0);
    expect(Math.round(seconds(5))).toBe(73);
  });
});

it("holds the incoming heading at a stop before a turn and follows the matched pass of a crossing", () => {
  const origin = { lon: 0, lat: 0 };
  const north = { lon: 0, lat: 0.001 };
  const east = { lon: 0.001, lat: 0.001 };
  const input = { position: { lon: 0, lat: 0.00098 }, headingDegrees: 255, speedMps: 0, routeLine: [origin, north, east], alongMeters: 109, maneuverMeters: 2, previousBearing: 3 };
  expect(rideCameraFor(input).bearing).toBe(3);
  expect(rideCameraFor({ ...input, position: north, alongMeters: 113, maneuverMeters: 25 }).bearing).toBeCloseTo(90, 0);
  expect(rideCameraFor({ ...input, previousBearing: null }).bearing).toBeCloseTo(0, 0);
  expect(rideCameraFor({ ...input, routeLine: [origin, north, east, north, { lon: -0.001, lat: 0.001 }], position: north, alongMeters: 334, maneuverMeters: null }).bearing).toBeCloseTo(270, 0);
});
