import { describe, expect, it } from "vitest";

import {
  buildProgressModel,
  InvalidProgressRouteError,
  matchRouteProgress,
  RIDING_BACK_IS_OFF_ROUTE_METERS,
  TURN_AROUND_METERS,
  type ProgressFrame,
  type ProgressRoute,
} from "@/domain/ride-session/progress";
import { asSessionInstructionId } from "@/domain/ride-session/ids";
import type { Coordinate } from "@/domain/ride/types";
import type { PositionFix } from "@/domain/ride-session/types";

const BASE: Coordinate = { lon: -75.44, lat: 40.14 };
const ONE_METER_LAT = 1 / 111_320;
const ONE_METER_LON = 1 / (111_320 * Math.cos((BASE.lat * Math.PI) / 180));

function metres(east: number, north: number): Coordinate {
  return {
    lon: BASE.lon + east * ONE_METER_LON,
    lat: BASE.lat + north * ONE_METER_LAT,
  };
}

function fix(
  east: number,
  north: number,
  seconds: number,
  headingDegrees: number | null = 90,
): PositionFix {
  return {
    coordinate: metres(east, north),
    observedAt: new Date(Date.UTC(2026, 8, 21, 12, 0, seconds)).toISOString(),
    accuracyMeters: 8,
    headingDegrees,
    speedMps: 10,
  };
}

function match(
  route: ProgressRoute,
  position: PositionFix,
  previous?: ProgressFrame,
): ProgressFrame {
  return matchRouteProgress(buildProgressModel(route), position, previous);
}

describe("route progress continuity", () => {
  it("refuses malformed geometry instead of matching the fix to itself", () => {
    expect(() =>
      buildProgressModel({
        mode: "guided",
        geometry: [metres(0, 0), { lon: Number.NaN, lat: BASE.lat }],
      }),
    ).toThrow(InvalidProgressRouteError);
  });

  it("puts a rider who just pressed Start on a loop at its start, not its finish", () => {
    // QA 2026-12-15: a 1 h loop said "Now · Arrive at your destination, 0.0 mi
    // left" at the start, because the closing street passes the start too.
    const loop: ProgressRoute = {
      mode: "guided",
      geometry: [metres(0, 0), metres(1_000, 0), metres(1_000, 1_000), metres(0, 1_000), metres(0, 8)],
      maneuvers: [],
    };
    const first = match(loop, fix(0, 6, 0, null));
    expect(first.distanceAlongMeters).toBeLessThan(50);
    expect(first.distanceRemainingMeters).toBeGreaterThan(3_900);
  });

  it("does not call a rider 80 m past a new way back's start home, on the road the loop comes home by", () => {
    // Live QA 2026-12-24: missed a turn, the way back was "left in 46 m", and by
    // the first fix the rider was past it, on the loop's last road, going out.
    const back: ProgressRoute = {
      mode: "guided",
      geometry: [metres(0, 0), metres(46, 0), metres(46, 73), metres(-300, 73), metres(-300, -6_000), metres(6_000, -6_000), metres(6_000, 2), metres(-400, 2)],
      maneuvers: [],
    };
    const model = buildProgressModel(back);
    const first = matchRouteProgress(model, fix(120, 1, 0, null), undefined, { justStarted: true });
    expect(first.distanceAlongMeters).toBeLessThan(200);
    // And riding on, still the wrong way for the road home, never makes it the way home.
    let frame = first;
    for (let second = 1; second <= 180; second += 1) frame = matchRouteProgress(model, fix(120 + second * 15, 1, second, 90), frame);
    expect(frame.distanceRemainingMeters).toBeGreaterThan(18_000);
    expect(frame.offRouteState).toBe("off-route");
    // Turned round, the same road is the way home after all once that is where they are.
    for (let second = 181; second <= 183; second += 1) frame = matchRouteProgress(model, fix(2_820 - (second - 180) * 15, 1, second, 270), frame);
    expect(frame.distanceRemainingMeters).toBeLessThan(4_000);
  });

  it("does not lean to the start for a ride restored deep into its loop", () => {
    const loop: ProgressRoute = {
      mode: "guided",
      geometry: [metres(0, 0), metres(1_000, 0), metres(1_000, 1_000), metres(0, 1_000), metres(0, 8)],
      maneuvers: [],
    };
    const restored = matchRouteProgress(buildProgressModel(loop), fix(0, 6, 0, null), undefined, { justStarted: false });
    expect(restored.distanceAlongMeters).toBeGreaterThan(3_900);
  });

  it("puts a reopened ride back at its own place where the loop leaves and comes home by the same street", () => {
    // Live 2026-12-26: a 65 mi loop reopened near its start read as nearly home, and adding gas left 2.3 mi of it.
    const loop: ProgressRoute = {
      mode: "guided",
      geometry: [metres(0, 0), metres(3_000, 0), metres(3_000, 3_000), metres(-500, 3_000), metres(-500, 8), metres(400, 8)],
      maneuvers: [],
    };
    const model = buildProgressModel(loop);
    const total = model.totalDistanceMeters;
    const reopened = (lastAlongMeters: number): number =>
      matchRouteProgress(model, fix(300, 60, 0, null), undefined, { justStarted: false, lastAlongMeters }).distanceAlongMeters;
    expect(reopened(200)).toBeLessThan(400);
    expect(reopened(total - 200)).toBeGreaterThan(total - 400);
    // Ridden on with the app closed: where the rider is now counts, not where they were.
    expect(matchRouteProgress(model, fix(3_000, 1_500, 0, null), undefined, { justStarted: false, lastAlongMeters: 200 }).distanceAlongMeters).toBeCloseTo(4_500, -2);
  });

  it("still finds a rider who starts mid-route, away from the start", () => {
    const loop: ProgressRoute = {
      mode: "guided",
      geometry: [metres(0, 0), metres(1_000, 0), metres(1_000, 1_000), metres(0, 1_000), metres(0, 8)],
      maneuvers: [],
    };
    const first = match(loop, fix(1_000, 500, 0, null));
    expect(first.distanceAlongMeters).toBeGreaterThan(1_400);
    expect(first.distanceAlongMeters).toBeLessThan(1_600);
  });

  it("does not jump to the nearer later parallel road", () => {
    const route: ProgressRoute = {
      mode: "guided",
      geometry: [
        metres(0, 0),
        metres(1_000, 0),
        metres(1_000, 20),
        metres(0, 20),
        metres(0, 40),
        metres(1_000, 40),
      ],
      maneuvers: [],
    };
    const first = match(route, fix(200, 0, 0));
    const second = match(route, fix(220, 35, 1), first);

    expect(first.segmentIndex).toBe(0);
    expect(second.segmentIndex).toBe(0);
    expect(second.distanceAlongMeters).toBeLessThan(300);
  });

  it("uses heading and prior progress instead of jumping across a hairpin", () => {
    const route: ProgressRoute = {
      mode: "guided",
      geometry: [metres(0, 0), metres(1_000, 0), metres(1_000, 10), metres(0, 10)],
      maneuvers: [],
    };
    const first = match(route, fix(850, 0, 0));
    const second = match(route, fix(880, 8, 1, 90), first);

    expect(second.segmentIndex).toBe(0);
    expect(second.distanceAlongMeters).toBeGreaterThan(first.distanceAlongMeters);
    expect(second.distanceAlongMeters).toBeLessThan(1_000);
  });

  it("uses a displacement-derived heading when speed is unreported", () => {
    const route: ProgressRoute = {
      mode: "guided",
      geometry: [metres(0, 0), metres(1_000, 0), metres(1_000, 10), metres(0, 10)],
      maneuvers: [],
    };
    const first = match(route, { ...fix(850, 0, 0), speedMps: null });
    const second = match(
      route,
      { ...fix(880, 8, 1, 90), speedMps: null },
      first,
    );

    expect(second.segmentIndex).toBe(0);
  });
});

describe("resume after a long pause", () => {
  // A hairpin: 2 km north, 300 m east, 2 km back south.
  const route: ProgressRoute = {
    mode: "guided",
    geometry: [metres(0, 0), metres(0, 1_000), metres(0, 2_000), metres(300, 2_000), metres(300, 1_000), metres(300, 0)],
  };

  it("matches where the rider is now, not where the ride was paused", () => {
    const paused = match(route, fix(0, 100, 0, 0));
    expect(paused.distanceAlongMeters).toBeCloseTo(100, -1);
    // Resumed 20 minutes later near the end of the return leg, heading south.
    const resumed = match(route, fix(300, 150, 1_200, 180), paused);
    expect(resumed.distanceAlongMeters).toBeGreaterThan(4_000);
    expect(resumed.distanceFromRouteMeters).toBeLessThan(5);
  });

  it("still holds continuity across a short gap", () => {
    const riding = match(route, fix(0, 100, 0, 0));
    const next = match(route, fix(0, 110, 1, 0), riding);
    expect(next.distanceAlongMeters).toBeCloseTo(110, -1);
  });
});

describe("off-route continuity", () => {
  it("requires sustained deviation, then reports rejoining before on-route", () => {
    const route: ProgressRoute = {
      mode: "guided",
      geometry: [metres(0, 0), metres(1_000, 0)],
      maneuvers: [],
    };
    const first = match(route, fix(100, 80, 0));
    const second = match(route, fix(110, 80, 1), first);
    const third = match(route, fix(120, 80, 2), second);
    const fourth = match(route, fix(130, 2, 3), third);
    const fifth = match(route, fix(140, 2, 4), fourth);

    expect([first.offRouteState, second.offRouteState, third.offRouteState]).toEqual([
      "uncertain",
      "uncertain",
      "off-route",
    ]);
    expect(fourth.offRouteState).toBe("rejoining");
    expect(fifth.offRouteState).toBe("on-route");
  });
});

describe("route guidance source", () => {
  it("uses routed maneuvers in guided mode and emits none for a track", () => {
    const maneuver = {
      instructionId: asSessionInstructionId("instr_route_1_0"),
      kind: "turn" as const,
      maneuver: "right" as const,
      roadName: "Ridge Road",
      targetStopId: null,
      atDistanceMeters: 500,
    };
    const geometry = [metres(0, 0), metres(1_000, 0)];
    const guided = match(
      { mode: "guided", geometry, maneuvers: [maneuver] },
      fix(100, 0, 0),
    );
    const track = match(
      { mode: "track", geometry, maneuvers: [maneuver] },
      fix(100, 0, 0),
    );

    expect(guided.nextManeuver?.instructionId).toBe(maneuver.instructionId);
    expect(guided.distanceToManeuverMeters).toBeGreaterThan(350);
    expect(track.nextManeuver).toBeNull();
    expect(track.distanceToManeuverMeters).toBeNull();
    expect(track.trackFollowing).toBe(true);
  });

  it("says the first real turn when it is close, not the road the line starts on", () => {
    const route = (firstTurn: number): ProgressRoute => ({
      mode: "guided",
      geometry: [metres(0, 0), metres(firstTurn, 0), metres(firstTurn, 2_000)],
      maneuvers: [
        { instructionId: asSessionInstructionId("instruction_start"), kind: "continue", maneuver: null, roadName: "East County Line Rd", atDistanceMeters: 0, targetStopId: null },
        { instructionId: asSessionInstructionId("instruction_turn"), kind: "turn", maneuver: "right", roadName: "Lincoln Ave", atDistanceMeters: firstTurn, targetStopId: null },
      ],
    });
    expect(match(route(90), fix(2, 0, 0)).nextManeuver?.roadName).toBe("Lincoln Ave");
    expect(match(route(900), fix(2, 0, 0)).nextManeuver?.roadName).toBe("East County Line Rd");
  });

  it("reports the following maneuver and the gap between the two", () => {
    const first = {
      instructionId: asSessionInstructionId("instr_pair_0"),
      kind: "turn" as const,
      maneuver: "left" as const,
      roadName: "Ridge Road",
      targetStopId: null,
      atDistanceMeters: 400,
    };
    const second = {
      instructionId: asSessionInstructionId("instr_pair_1"),
      kind: "roundabout" as const,
      maneuver: null,
      roadName: null,
      targetStopId: null,
      atDistanceMeters: 900,
      exitNumber: 2,
    };
    const geometry = [metres(0, 0), metres(1_000, 0)];
    const frame = match(
      { mode: "guided", geometry, maneuvers: [first, second] },
      fix(100, 0, 0),
    );

    expect(frame.nextManeuver?.instructionId).toBe(first.instructionId);
    expect(frame.followingManeuver?.instructionId).toBe(second.instructionId);
    expect(frame.followingManeuver?.exitNumber).toBe(2);
    // The gap is measured between the two maneuvers, not from the rider.
    expect(frame.distanceToFollowingManeuverMeters).toBe(500);
  });

  it("keeps the following maneuver unknown when the route has no second one", () => {
    const only = {
      instructionId: asSessionInstructionId("instr_pair_single"),
      kind: "turn" as const,
      maneuver: "right" as const,
      roadName: "Mill Road",
      targetStopId: null,
      atDistanceMeters: 300,
    };
    const geometry = [metres(0, 0), metres(1_000, 0)];
    const frame = match({ mode: "guided", geometry, maneuvers: [only] }, fix(50, 0, 0));

    expect(frame.nextManeuver?.instructionId).toBe(only.instructionId);
    expect(frame.followingManeuver).toBeNull();
    expect(frame.distanceToFollowingManeuverMeters).toBeNull();
  });

  it("never pairs maneuvers for a track", () => {
    const first = {
      instructionId: asSessionInstructionId("instr_track_0"),
      kind: "turn" as const,
      maneuver: "left" as const,
      roadName: null,
      targetStopId: null,
      atDistanceMeters: 300,
    };
    const second = { ...first, instructionId: asSessionInstructionId("instr_track_1"), atDistanceMeters: 600 };
    const geometry = [metres(0, 0), metres(1_000, 0)];
    const frame = match(
      { mode: "track", geometry, maneuvers: [first, second] },
      fix(50, 0, 0),
    );

    expect(frame.followingManeuver).toBeNull();
    expect(frame.distanceToFollowingManeuverMeters).toBeNull();
  });
});

describe("riding back along the ride (ten-ride replay 2026-12-25)", () => {
  const straight: ProgressRoute = { mode: "guided", geometry: [metres(0, 0), metres(3_000, 0)], maneuvers: [] };
  /** One fix a second at 10 m/s from `from` to `to`, on the frame before it. */
  const ride = (route: ProgressRoute, from: number, to: number, previous?: ProgressFrame, heading: number | null = to > from ? 90 : 270, startSecond = 0): ProgressFrame => {
    let frame = previous;
    const step = to > from ? 10 : -10;
    for (let east = from, second = startSecond; step > 0 ? east <= to : east >= to; east += step, second += 1) {
      frame = match(route, fix(east, second % 2 === 0 ? 3 : -3, second, heading), frame);
    }
    return frame!;
  };

  it("counts what a rider who turned round has ridden back, and forgets it when they turn again", () => {
    const out = ride(straight, 0, 1_500);
    expect(out.ridingBackMeters).toBe(0);
    const back = ride(straight, 1_490, 1_370, out, 270, 151);
    expect(back.ridingBackMeters).toBeGreaterThanOrEqual(TURN_AROUND_METERS);
    expect(back.offRouteState).toBe("on-route");
    expect(ride(straight, 1_380, 1_400, back, 90, 170).ridingBackMeters).toBe(0);
  });

  it("sees it by the ground covered when the phone gives no direction", () => {
    const out = ride(straight, 0, 1_500, undefined, null);
    expect(ride(straight, 1_490, 1_370, out, null, 151).ridingBackMeters).toBeGreaterThanOrEqual(TURN_AROUND_METERS);
  });

  it("looks for another way once the rider clearly means it", () => {
    const back = ride(straight, 1_490, 1_490 - RIDING_BACK_IS_OFF_ROUTE_METERS - 20, ride(straight, 0, 1_500), 270, 151);
    expect(back.offRouteState).toBe("off-route");
  });

  it("is not fooled by a phone wandering at a stop", () => {
    let frame = ride(straight, 0, 1_500, undefined, null);
    for (let second = 0; second < 120; second += 1) {
      frame = match(straight, { ...fix(1_500 + (second % 5) * 8 - 16, (second % 3) * 6 - 6, 151 + second, null), speedMps: 0 }, frame);
      expect(frame.ridingBackMeters).toBeLessThan(TURN_AROUND_METERS);
    }
  });

  it("knows a rider who turned for home before the far end of an out-and-back road", () => {
    const outAndBack: ProgressRoute = { mode: "guided", geometry: [metres(0, 0), metres(3_000, 0), metres(3_000, 10), metres(0, 10)], maneuvers: [] };
    const back = ride(outAndBack, 1_990, 1_700, ride(outAndBack, 0, 2_000), 270, 201);
    expect(back.ridingBackMeters).toBe(0);
    expect(back.offRouteState).toBe("on-route");
    expect(back.distanceRemainingMeters).toBeLessThan(1_800);
  });

  it("does not call a rider who went back for their gloves nearly home on a long loop", () => {
    const loop: ProgressRoute = {
      mode: "guided",
      geometry: [metres(0, 0), metres(2_000, 0), metres(2_000, 4_000), metres(6_000, 4_000), metres(6_000, 10), metres(2_000, 10), metres(0, 10)],
      maneuvers: [],
    };
    const back = ride(loop, 790, 500, ride(loop, 0, 800), 270, 81);
    expect(back.distanceAlongMeters).toBeLessThan(900);
    expect(back.ridingBackMeters).toBeGreaterThanOrEqual(TURN_AROUND_METERS);
  });

  it("leaves a recording followed either way alone", () => {
    const track: ProgressRoute = { ...straight, mode: "track" };
    expect(ride(track, 1_490, 1_200, ride(track, 0, 1_500), 270, 151).ridingBackMeters).toBe(0);
  });
});
