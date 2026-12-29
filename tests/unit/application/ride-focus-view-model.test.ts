/**
 * The Ride Focus view model
 * (08-RIDE-NAVIGATION-AND-FREE-RIDE §2–§8, §18, §24; 12 §4, §16, §17;
 * 17-IMPLEMENTATION-PLAN Task 8.5).
 *
 * The surface renders this projection, so the rules a rider depends on are
 * asserted here rather than through a browser:
 *
 * - a stale fix loses speed and heading and keeps its coordinate;
 * - a road name is never fabricated, and a blank one is not a name;
 * - suspended ahead guidance produces no ahead content at all;
 * - unknown progress, remaining distance and ETA stay unknown;
 * - every control's refusal states its reason;
 * - each device failure (permission, wake lock, speech) is a visible,
 *   non-blocking state.
 */

import { EMPTY_RECORDING_TELEMETRY } from "@/domain/recording/telemetry";
import { describe, expect, it } from "vitest";

import {
  buildRideFocusViewModel,
  formatAge,
  formatHeading,
  formatManeuverDistance,
  formatSpeed,
  permissionLabel,
  rideDoneText,
  spokenManeuver,
  type RideFocusTelemetryInput,
} from "@/application/ride-session/ride-focus-view-model";
import type { RideFocusEnvironmentSnapshot } from "@/application/ride-session/ports/ride-focus-environment";
import type {
  NavigationPosition,
  SessionNavigationState,
} from "@/domain/ride-session/navigation";
import { deriveSessionNavigation } from "@/domain/ride-session/navigation";
import { reduce } from "@/domain/ride-session/reducer";
import type { SessionInstruction } from "@/domain/ride-session/types";
import type { RecordingSummary } from "@/domain/recording/types";
import { asRecordingId } from "@/domain/recording/ids";
import { asSessionInstructionId, newRideSessionId } from "@/domain/ride-session/ids";
import { newRideId } from "@/domain/ride/ids";
import { asRouteCandidateId } from "@/domain/route/ids";

const NOW = "2026-09-21T14:00:00.000Z";

const ROUTE = { planningGeneration: 3, routeId: asRouteCandidateId("route_best") };

const HEALTHY_POSITION: NavigationPosition = {
  coordinate: { lon: -75.4385, lat: 40.1385 },
  observedAt: NOW,
  ageMs: 3_000,
  accuracyMeters: 6,
  headingDegrees: 212,
  speedMps: 14.2,
  quality: "fresh-good",
};

function navigation(overrides: Partial<SessionNavigationState> = {}): SessionNavigationState {
  return {
    sessionId: newRideSessionId(),
    activity: "guided",
    resumeActivity: null,
    startedAt: NOW,
    endedAt: null,
    endReason: null,
    plan: { rideId: newRideId(), rideRevision: 4, route: ROUTE },
    recordingId: null,
    position: HEALTHY_POSITION,
    aheadGuidanceSuspended: false,
    instruction: null,
    offRouteState: null,
    nextStopId: null,
    completedStopIds: [],
    remainingStopIds: [],
    ...overrides,
  };
}

function environment(
  overrides: Partial<RideFocusEnvironmentSnapshot> = {},
): RideFocusEnvironmentSnapshot {
  return { locationPermission: "granted", wakeLock: "active", speech: "ready", ...overrides };
}

function instruction(overrides: Partial<SessionInstruction> = {}): SessionInstruction {
  return {
    instructionId: asSessionInstructionId("ins_1"),
    kind: "turn",
    maneuver: "left",
    roadName: "Gravel Pike",
    distanceMeters: 120,
    targetStopId: null,
    ...overrides,
  };
}

function view(input: {
  readonly navigation?: SessionNavigationState;
  readonly environment?: RideFocusEnvironmentSnapshot;
  readonly telemetry?: Parameters<typeof buildRideFocusViewModel>[0]["telemetry"];
  readonly recordingSummary?: RecordingSummary | null;
  readonly recordingTelemetry?: Parameters<typeof buildRideFocusViewModel>[0]["recordingTelemetry"];
  readonly recordingStatus?: Parameters<typeof buildRideFocusViewModel>[0]["recordingStatus"];
  readonly bufferedRecordingPointCount?: number;
  readonly recordingLibraryCommitted?: Parameters<typeof buildRideFocusViewModel>[0]["recordingLibraryCommitted"];
  readonly recordingSourceDeleted?: Parameters<typeof buildRideFocusViewModel>[0]["recordingSourceDeleted"];
  readonly now?: string;
  readonly mapReady?: boolean;
  readonly routeWarnings?: Parameters<typeof buildRideFocusViewModel>[0]["routeWarnings"];
  readonly suggestions?: "on" | "off";
  readonly heldRouteTelemetry?: Parameters<typeof buildRideFocusViewModel>[0]["heldRouteTelemetry"];
  readonly surfaceRuns?: Parameters<typeof buildRideFocusViewModel>[0]["surfaceRuns"];
} = {}) {
  return buildRideFocusViewModel({
    ...(input.heldRouteTelemetry === undefined ? {} : { heldRouteTelemetry: input.heldRouteTelemetry }),
    ...(input.suggestions === undefined ? {} : { suggestions: input.suggestions }),
    navigation: input.navigation ?? navigation(),
    environment: input.environment ?? environment(),
    telemetry: input.telemetry ?? null,
    recordingSummary: input.recordingSummary,
    recordingTelemetry: input.recordingTelemetry,
    recordingStatus: input.recordingStatus,
    bufferedRecordingPointCount: input.bufferedRecordingPointCount,
    recordingLibraryCommitted: input.recordingLibraryCommitted,
    recordingSourceDeleted: input.recordingSourceDeleted,
    now: input.now ?? NOW,
    mapReady: input.mapReady,
    routeWarnings: input.routeWarnings,
    ...(input.surfaceRuns === undefined ? {} : { surfaceRuns: input.surfaceRuns }),
  });
}

describe("recording activity label", () => {
  it("shows pause state while a recording is associated with the session", () => {
    const result = view({
      navigation: navigation({
        activity: "paused",
        resumeActivity: "free",
        plan: { rideId: newRideId(), rideRevision: 0, route: null },
        recordingId: asRecordingId("rec_paused_label"),
      }),
    });

    expect(result.activityLabel).toBe("Paused");
  });

  it("labels a moving route-free recording as Recording", () => {
    const result = view({
      navigation: navigation({
        activity: "free",
        plan: { rideId: newRideId(), rideRevision: 0, route: null },
        recordingId: asRecordingId("rec_active_label"),
      }),
    });

    expect(result.activityLabel).toBe("Recording");
  });

  it("names the mode, not the recording, when a recorded ride has suggestions or a route", () => {
    const recordingId = asRecordingId("rec_mode_label");
    const free = view({
      navigation: navigation({ activity: "free", plan: { rideId: newRideId(), rideRevision: 0, route: null }, recordingId }),
      suggestions: "on",
    });
    expect(free.activityLabel).toBe("Free ride");
    const guided = view({ navigation: navigation({ activity: "guided", recordingId }), suggestions: "on" });
    expect(guided.activityLabel).toBe("Guided ride");
  });

  it("keeps the recording context in the terminal message after discard clears its reference", () => {
    const result = view({
      navigation: navigation({
        activity: "completed",
        endReason: "abandoned",
        endedAt: NOW,
        recordingId: null,
      }),
      recordingStatus: "discarded",
    });

    expect(result.terminal).toMatchObject({
      reason: "abandoned",
      title: "Recording discarded",
    });
  });
});

describe("position freshness (08 §4)", () => {
  it("labels a fresh, precise fix and shows speed and heading with it", () => {
    const { position } = view();

    expect(position.quality).toBe("fresh-good");
    expect(position.qualityLabel).toBe("Good GPS fix");
    expect(position.tone).toBe("good");
    expect(position.ageText).toBe("updated 3 s ago");
    expect(position.accuracyText).toBe("±6 m");
    expect(position.speedText).toBe("32 mph");
    expect(position.headingText).toBe("SW");
  });

  it("calls a fix with an unreported accuracy weak rather than good", () => {
    // Driven through the real reducer and the real derivation, so what this
    // asserts is the whole path: the port treats an unreported accuracy as
    // *not* good, and the surface renders that verdict as a weak fix rather than
    // a good one (8 §4).
    const started = reduce(null, {
      type: "session.started",
      at: NOW,
      sessionId: newRideSessionId(),
      activity: "guided",
      suggestions: "off",
      plan: { rideId: newRideId(), rideRevision: 1, route: ROUTE },
      itinerary: [],
      recordingId: null,
    });
    if (started.outcome !== "applied") throw new Error(started.message);
    const fixed = reduce(started.state, {
      type: "position.updated",
      at: NOW,
      position: {
        coordinate: { lon: -75.4385, lat: 40.1385 },
        observedAt: NOW,
        accuracyMeters: null,
        headingDegrees: 212,
        speedMps: 14.2,
      },
    });
    if (fixed.outcome !== "applied") throw new Error(fixed.message);

    const { position } = view({
      navigation: deriveSessionNavigation(fixed.state, { now: NOW }),
    });

    expect(position.quality).toBe("fresh-poor");
    expect(position.qualityLabel).toBe("Weak GPS fix");
    expect(position.accuracyText).toBeNull();
    // The fix is usable, so its speed and heading stay current (8 §4 only
    // withholds them for a stale fix).
    expect(position.speedText).toBe("32 mph");
  });

  it("hides speed and heading once the fix is stale, and keeps the coordinate and the age", () => {
    const { position, mapPosition } = view({
      navigation: navigation({
        position: {
          ...HEALTHY_POSITION,
          ageMs: 42_000,
          speedMps: null,
          headingDegrees: null,
          quality: "stale",
        },
      }),
    });

    expect(position.qualityLabel).toBe("Stale GPS");
    expect(position.tone).toBe("bad");
    expect(position.ageText).toBe("last fix 42 s ago");
    expect(position.speedText).toBeNull();
    expect(position.headingText).toBeNull();
    expect(mapPosition?.coordinate).toEqual({ lon: -75.4385, lat: 40.1385 });
  });

  it("states an unavailable position as no fix, with nothing to draw", () => {
    const { position, mapPosition } = view({
      navigation: navigation({
        position: {
          coordinate: null,
          observedAt: null,
          ageMs: null,
          accuracyMeters: null,
          headingDegrees: null,
          speedMps: null,
          quality: "unavailable",
        },
      }),
    });

    expect(position.qualityLabel).toBe("Finding GPS");
    expect(position.hasCoordinate).toBe(false);
    expect(position.speedText).toBeNull();
    expect(mapPosition).toBeNull();
  });

  it("does not call GPS stale before its first fix", () => {
    const result = view({ navigation: navigation({ position: {
      ...HEALTHY_POSITION, coordinate: null, observedAt: null, ageMs: null,
      speedMps: null, headingDegrees: null, quality: "stale",
    } }) });
    expect(result.position.qualityLabel).toBe("Finding GPS");
    expect(result.warnings.some((warning) => warning.id === "gps-stale")).toBe(false);
  });

  it("formats ages, speeds and headings without inventing values", () => {
    expect(formatAge(8_300)).toBe("8 s");
    expect(formatAge(212_000)).toBe("4 min");
    expect(formatAge(7_200_000)).toBe("2 h");
    expect(formatAge(null)).toBeNull();
    // An unknown speed is not 0 mph, and an unreported heading is not north.
    expect(formatSpeed(null)).toBeNull();
    expect(formatSpeed(0)).toBe("0 mph");
    expect(formatHeading(null)).toBeNull();
    expect(formatHeading(0)).toBe("N");
    expect(formatHeading(359)).toBe("N");
    expect(formatHeading(-45)).toBe("NW");
  });
});

describe("maneuver copy (08 §2, §6)", () => {
  it("says the distance, the action and the road as one sentence", () => {
    const { guidance } = view({ navigation: navigation({ instruction: instruction() }) });

    expect(guidance.kind).toBe("maneuver");
    if (guidance.kind !== "maneuver") throw new Error("expected a maneuver");
    expect(guidance.maneuver.distanceText).toBe("400 ft");
    expect(guidance.maneuver.actionText).toBe("Turn left");
    expect(guidance.maneuver.roadName).toBe("Gravel Pike");
    expect(guidance.maneuver.label).toBe("Turn left onto Gravel Pike in 400 ft");
    expect(guidance.maneuver.glyph).toBe("left");
  });

  it("names a stop on the way, and only the finish is the destination", () => {
    const arrive = (over: Partial<SessionInstruction>) => {
      const { guidance } = view({ navigation: navigation({ instruction: instruction({ kind: "arrive", maneuver: null, roadName: null, ...over }) }) });
      if (guidance.kind !== "maneuver") throw new Error("expected a maneuver");
      return guidance.maneuver;
    };
    const stop = arrive({ targetStopId: "stop_added" as SessionInstruction["targetStopId"], roadName: "Wawa" });
    expect(stop).toMatchObject({ actionText: "Arrive at Wawa", roadName: null, label: "Arrive at Wawa in 400 ft", atStop: true });
    expect(arrive({}).actionText).toBe("Arrive at your destination");
    expect(arrive({}).atStop).toBeUndefined();
    expect(spokenManeuver(instruction({ kind: "arrive", maneuver: null, roadName: "Wawa", targetStopId: "stop_added" as SessionInstruction["targetStopId"] }), 5))
      .toBe("Arrive at Wawa now.");
  });

  it("maps every normalized maneuver to its HUD glyph", () => {
    const maneuvers: Array<[SessionInstruction, string]> = [
      [instruction({ maneuver: "right" }), "right"],
      [instruction({ maneuver: "slight-left" }), "slight-left"],
      [instruction({ maneuver: "slight-right" }), "slight-right"],
      [instruction({ maneuver: "straight" }), "straight"],
      [instruction({ maneuver: "uturn" }), "uturn"],
      [instruction({ kind: "continue", maneuver: null }), "continue"],
      [instruction({ kind: "arrive", maneuver: null }), "arrive"],
    ];
    for (const [value, glyph] of maneuvers) {
      const result = view({ navigation: navigation({ instruction: value }) });
      if (result.guidance.kind !== "maneuver") throw new Error("expected a maneuver");
      expect(result.guidance.maneuver.glyph).toBe(glyph);
    }
  });

  it("projects a recording HUD with moving time and average speed from the session summary", () => {
    const recordingId = asRecordingId("rec_hud");
    const { recording } = view({
      navigation: navigation({
        activity: "free",
        plan: { rideId: newRideId(), rideRevision: 0, route: null },
        recordingId,
      }),
      recordingSummary: {
        distanceMeters: 1_609,
        elapsedSeconds: 125,
        movingSeconds: 102,
        pointCount: 3,
      },
      now: NOW,
    });

    expect(recording).toEqual({
      distanceText: "1 mi",
      movingTimeText: "1:42",
      movingSeconds: 102,
      elapsedTimeText: "2:05",
      // The map screen's recording dot is read aloud, so the timer has words.
      elapsedTimeSpoken: "2 minutes 5 seconds",
      currentSpeedText: "32 mph",
      averageSpeedText: "35 mph",
      waitingForFix: false,
      saveWarningText: null,
      canRetrySave: false,
    });
  });

  it("reports the filtered average, not a GPS jump, in the ride menu (QA-17)", () => {
    const recordingId = asRecordingId("rec_jump_hud");
    const { recording } = view({
      navigation: navigation({
        activity: "free",
        plan: { rideId: newRideId(), rideRevision: 0, route: null },
        recordingId,
      }),
      // The raw trace says 41 km in 2 minutes (249 mph) because a simulated
      // 51-mile jump is in it. The filtered telemetry dropped the jump.
      recordingSummary: {
        distanceMeters: 41_000,
        elapsedSeconds: 240,
        movingSeconds: 120,
        pointCount: 30,
      },
      recordingTelemetry: {
        acceptedDistanceMeters: 900,
        movingMs: 90_000,
        maxSpeedMps: null,
        movement: "moving",
        movingSinceMs: null,
        lastSampleAtMs: null,
        elevation: { currentMeters: null, sampledAtMs: null, gainMeters: 0, lossMeters: 0, sampleCount: 0 },
        rejected: { poorAccuracy: 0, jumps: 1, speedSpikes: 0, verticalJumps: 0 },
      },
      now: NOW,
    });

    expect(recording?.averageSpeedText).toBe("22 mph");
    expect(recording?.averageSpeedText).not.toBe("249 mph");
    // Distance and moving time are the same filtered facts, so the three
    // numbers in the menu agree with each other.
    expect(recording?.distanceText).toBe("0.6 mi");
    expect(recording?.movingTimeText).toBe("1:30");
  });

  it("speaks the recording's elapsed time in hours, minutes and seconds", () => {
    const recordingId = asRecordingId("rec_spoken_hours");
    const { recording } = view({
      navigation: navigation({
        activity: "free",
        plan: { rideId: newRideId(), rideRevision: 0, route: null },
        recordingId,
      }),
      recordingSummary: {
        distanceMeters: 42_000,
        elapsedSeconds: 4_512,
        movingSeconds: 3_900,
        pointCount: 900,
      },
      now: NOW,
    });

    expect(recording?.elapsedTimeText).toBe("1:15:12");
    expect(recording?.elapsedTimeSpoken).toBe("1 hour 15 minutes 12 seconds");
  });

  it("keeps recorded durations and average speed at the last accepted fix when GPS is stale", () => {
    const recordingId = asRecordingId("rec_stale_hud");
    const { recording } = view({
      navigation: navigation({
        activity: "free",
        plan: { rideId: newRideId(), rideRevision: 0, route: null },
        recordingId,
        position: {
          ...HEALTHY_POSITION,
          ageMs: 60_000,
          quality: "stale",
          speedMps: null,
          headingDegrees: null,
        },
      }),
      recordingSummary: {
        distanceMeters: 1_609,
        elapsedSeconds: 125,
        movingSeconds: 102,
        pointCount: 3,
      },
      now: "2026-09-21T14:01:00.000Z",
    });

    expect(recording).toMatchObject({
      movingTimeText: "1:42",
      elapsedTimeText: "2:05",
      averageSpeedText: "35 mph",
    });
  });

  it("offers a bounded save retry when device storage fills", () => {
    const result = view({
      navigation: navigation({
        activity: "free",
        plan: { rideId: newRideId(), rideRevision: 0, route: null },
        recordingId: asRecordingId("rec_storage_full"),
      }),
      recordingSummary: {
        distanceMeters: 0,
        elapsedSeconds: 0,
        movingSeconds: 0,
        pointCount: 16,
      },
      recordingStatus: "storage-full",
      bufferedRecordingPointCount: 16,
    });

    expect(result.recording?.canRetrySave).toBe(true);
    expect(result.recording?.saveWarningText).toContain("16 GPS points are waiting to be saved");
  });

  it("keeps a corrupt recovered trace paused, unsavable and discardable", () => {
    const result = view({
      navigation: navigation({
        activity: "paused",
        resumeActivity: "free",
        plan: { rideId: newRideId(), rideRevision: 0, route: null },
        recordingId: asRecordingId("rec_partial_recovery"),
      }),
      recordingSummary: {
        distanceMeters: 800,
        elapsedSeconds: 30,
        movingSeconds: 30,
        pointCount: 8,
      },
      recordingStatus: "corrupt",
    });

    expect(result.controls.resume).toMatchObject({ enabled: false });
    expect(result.controls.finish).toMatchObject({ enabled: false });
    expect(result.controls.discard.enabled).toBe(true);
    expect(result.recording?.saveWarningText).toContain("unreadable section");
  });

  it("protects an already saved ride while source cleanup is pending", () => {
    const result = view({
      navigation: navigation({
        activity: "paused",
        resumeActivity: "free",
        plan: { rideId: newRideId(), rideRevision: 0, route: null },
        recordingId: asRecordingId("rec_saved_pending_cleanup"),
      }),
      recordingSummary: {
        distanceMeters: 1_000,
        elapsedSeconds: 60,
        movingSeconds: 60,
        pointCount: 3,
      },
      recordingStatus: "sealed",
      recordingLibraryCommitted: true,
    });

    expect(result.controls.resume.enabled).toBe(false);
    expect(result.controls.finish.enabled).toBe(true);
    expect(result.controls.discard).toMatchObject({ enabled: false });
    expect(result.recording?.saveWarningText).toContain("source trace still needs cleanup");
  });

  it("never fabricates a road name, and treats a blank one as absent", () => {
    const { guidance } = view({
      navigation: navigation({
        instruction: instruction({ roadName: "   " }),
      }),
    });

    if (guidance.kind !== "maneuver") throw new Error("expected a maneuver");
    expect(guidance.maneuver.roadName).toBeNull();
    expect(guidance.maneuver.roadPreposition).toBeNull();
    expect(guidance.maneuver.label).toBe("Turn left in 400 ft");
  });

  it("names the direction of a turn, and says straight where the road goes on", () => {
    const bearing = view({
      navigation: navigation({ instruction: instruction({ maneuver: "slight-right" }) }),
    });
    if (bearing.guidance.kind !== "maneuver") throw new Error("expected a maneuver");
    expect(bearing.guidance.maneuver.actionText).toBe("Bear right");

    const straight = view({
      navigation: navigation({
        instruction: instruction({ kind: "continue", maneuver: null, roadName: "Ridge Road" }),
      }),
    });
    if (straight.guidance.kind !== "maneuver") throw new Error("expected a maneuver");
    expect(straight.guidance.maneuver.actionText).toBe("Go straight");
    expect(straight.guidance.maneuver.label).toBe("Go straight onto Ridge Road in 400 ft");
  });

  it("reads an immediate arrival as now, not as a distance of zero", () => {
    const { guidance } = view({
      navigation: navigation({
        instruction: instruction({ kind: "arrive", maneuver: null, roadName: null, distanceMeters: 8 }),
      }),
    });

    if (guidance.kind !== "maneuver") throw new Error("expected a maneuver");
    expect(guidance.maneuver.distanceText).toBe("Now");
    expect(guidance.maneuver.label).toBe("Arrive at your destination now");
  });

  it("renders the engine's live distance to the maneuver, not the distance at issue time", () => {
    const issued = instruction();
    const { guidance } = view({
      navigation: navigation({ instruction: issued }),
      telemetry: {
        routeProgress: 0.4,
        remainingDistanceMeters: 8_000,
        remainingDurationSeconds: 900,
        etaIso: null,
        liveManeuver: { instructionId: issued.instructionId, distanceMeters: 60 },
      },
    });

    if (guidance.kind !== "maneuver") throw new Error("expected a maneuver");
    expect(guidance.maneuver.distanceMeters).toBe(60);
    expect(guidance.maneuver.distanceText).toBe("200 ft");
    expect(guidance.maneuver.label).toBe("Turn left onto Gravel Pike in 200 ft");
  });

  it("ignores a live distance that measures a different maneuver", () => {
    const { guidance } = view({
      navigation: navigation({ instruction: instruction() }),
      telemetry: {
        routeProgress: 0.4,
        remainingDistanceMeters: 8_000,
        remainingDurationSeconds: 900,
        etaIso: null,
        liveManeuver: { instructionId: asSessionInstructionId("ins_other"), distanceMeters: 60 },
      },
    });

    if (guidance.kind !== "maneuver") throw new Error("expected a maneuver");
    // The matcher has already moved on; this instruction's own distance stands.
    expect(guidance.maneuver.distanceMeters).toBe(120);
    expect(guidance.maneuver.distanceText).toBe("400 ft");
  });

  it("speaks the live distance when the engine measured one", () => {
    expect(spokenManeuver(instruction(), 60)).toBe("In 200 feet, turn left onto Gravel Pike.");
    // With no live measurement the sentence keeps the issued distance.
    expect(spokenManeuver(instruction())).toBe("In 400 feet, turn left onto Gravel Pike.");
  });

  it("keeps feet under a fifth of a mile and miles above it", () => {
    expect(formatManeuverDistance(20)).toBe("now");
    expect(formatManeuverDistance(30)).toBe("100 ft");
    expect(formatManeuverDistance(200)).toBe("650 ft");
    expect(formatManeuverDistance(500)).toBe("0.3 mi");
    expect(formatManeuverDistance(4_800)).toBe("3 mi");
  });
});

describe("then row and junction guidance (08 §2, §6)", () => {
  type Telemetry = RideFocusTelemetryInput | null | undefined;
  const HEAD = instruction();

  function telemetryWithFollowing(
    gapMeters: number | null,
    following: Partial<NonNullable<RideFocusTelemetryInput["followingManeuver"]>> = {},
  ): RideFocusTelemetryInput {
    return {
      routeProgress: 0.4,
      remainingDistanceMeters: 8_000,
      remainingDurationSeconds: 900,
      etaIso: null,
      followingManeuver:
        gapMeters === null
          ? null
          : {
              afterInstructionId: HEAD.instructionId,
              kind: "roundabout",
              maneuver: null,
              roadName: "PA-23",
              exitNumber: 2,
              distanceFromCurrentMeters: gapMeters,
              ...following,
            },
    };
  }

  function card(telemetry: Telemetry, head: SessionInstruction = HEAD) {
    const { guidance } = view({
      navigation: navigation({ instruction: head }),
      telemetry,
    });
    if (guidance.kind !== "maneuver") throw new Error("expected a maneuver");
    return guidance.maneuver;
  }

  it("shows the following maneuver when it belongs to this card and is within a mile", () => {
    expect(card(telemetryWithFollowing(900)).then).toEqual({
      glyph: "roundabout",
      actionText: "Take the 2nd exit",
      roadName: "PA-23",
      roadPreposition: "onto",
    });
  });

  it("hides the then row beyond a mile, without a following maneuver, or without a gap", () => {
    expect(card(telemetryWithFollowing(1_610)).then).toBeNull();
    expect(card(telemetryWithFollowing(null)).then).toBeNull();
    // A following maneuver the matcher could not place is not a placement.
    expect(
      card({ ...telemetryWithFollowing(400), followingManeuver: undefined }).then,
    ).toBeNull();
  });

  it("does not say to go straight on along the road the turn already names", () => {
    const on = (roadName: string) => card(telemetryWithFollowing(300, { kind: "continue", maneuver: "straight", roadName, exitNumber: null }), { ...HEAD, roadName: "F.T. Valley Rd" });
    expect(on("F.T. Valley Rd").then).toBeNull();
    expect(on("PA-23").then?.roadName).toBe("PA-23");
  });

  it("never pairs the then row with an instruction the frame already left", () => {
    const stale = telemetryWithFollowing(400, {
      afterInstructionId: asSessionInstructionId("ins_other"),
    });
    expect(card(stale).then).toBeNull();
  });

  it("produces no then row at all while ahead guidance is suspended", () => {
    const { guidance } = view({
      navigation: navigation({
        activity: "paused",
        resumeActivity: "guided",
        aheadGuidanceSuspended: true,
        instruction: HEAD,
      }),
      telemetry: telemetryWithFollowing(300),
    });

    expect(guidance.kind).toBe("suspended");
  });

  it("names a roundabout exit only when the provider stated the number", () => {
    const known = card(null, instruction({ kind: "roundabout", maneuver: null, roadName: "PA-23", exitNumber: 2 }));
    expect(known.actionText).toBe("Take the 2nd exit");
    expect(known.exitNumber).toBe(2);
    expect(known.glyph).toBe("roundabout");
    expect(known.label).toBe("Take the 2nd exit onto PA-23 in 400 ft");

    const eleventh = card(
      null,
      instruction({ kind: "roundabout", maneuver: null, roadName: null, exitNumber: 11 }),
    );
    expect(eleventh.actionText).toBe("Take the 11th exit");
    expect(eleventh.label).toBe("Take the 11th exit in 400 ft");

    const unknown = card(null, instruction({ kind: "roundabout", maneuver: null, roadName: null }));
    expect(unknown.actionText).toBe("Enter the roundabout");
    expect(unknown.exitNumber).toBeNull();
    expect(unknown.label).toBe("Enter the roundabout in 400 ft");
  });

  it("keeps left and right forks as guidance, with the road the rider takes", () => {
    const left = card(null, instruction({ kind: "keep-left", maneuver: null, roadName: "PA-23" }));
    expect(left.actionText).toBe("Keep left");
    expect(left.glyph).toBe("keep-left");
    expect(left.label).toBe("Keep left onto PA-23 in 400 ft");

    const right = card(null, instruction({ kind: "keep-right", maneuver: null, roadName: null }));
    expect(right.actionText).toBe("Keep right");
    expect(right.glyph).toBe("keep-right");
    expect(right.roadName).toBeNull();
  });

  it("speaks a roundabout and a fork in the same words the card shows", () => {
    expect(
      spokenManeuver(
        instruction({ kind: "roundabout", maneuver: null, roadName: "PA-23", exitNumber: 2 }),
        200,
      ),
    ).toBe("In 700 feet, take the 2nd exit onto Route 23.");
    expect(
      spokenManeuver(
        instruction({ kind: "roundabout", maneuver: null, roadName: null }),
        200,
      ),
    ).toBe("In 700 feet, enter the roundabout.");
    expect(
      spokenManeuver(
        instruction({ kind: "keep-left", maneuver: null, roadName: "PA-23" }),
        200,
      ),
    ).toBe("In 700 feet, keep left onto Route 23.");
    expect(
      spokenManeuver(
        instruction({ kind: "keep-right", maneuver: null, roadName: null }),
        200,
      ),
    ).toBe("In 700 feet, keep right.");
  });
});

describe("suspended ahead guidance (OGV-RID-005, 8 §15)", () => {
  it("produces no maneuver content while the ride is not moving", () => {
    const { guidance } = view({
      navigation: navigation({
        activity: "paused",
        resumeActivity: "guided",
        aheadGuidanceSuspended: true,
        instruction: instruction(),
      }),
    });

    expect(guidance.kind).toBe("suspended");
    if (guidance.kind !== "suspended") throw new Error("expected suspension");
    expect(guidance.reason).toBe("not-moving");
    expect(guidance.text).toContain("paused");
  });

  it("says off route, not stopped, when a moving guided ride leaves the line", () => {
    const { guidance } = view({
      navigation: navigation({
        activity: "guided",
        aheadGuidanceSuspended: true,
        offRouteState: "off-route",
        instruction: instruction(),
      }),
    });

    expect(guidance.kind).toBe("suspended");
    if (guidance.kind !== "suspended") throw new Error("expected suspension");
    expect(guidance.reason).toBe("off-route");
    expect(guidance.text).toContain("Off the route");
  });

  it("puts the engine's own off-route distance on the card, in the maneuver card's units", () => {
    const { guidance } = view({
      navigation: navigation({
        activity: "guided",
        aheadGuidanceSuspended: true,
        offRouteState: "off-route",
      }),
      telemetry: {
        routeProgress: null,
        remainingDistanceMeters: null,
        remainingDurationSeconds: null,
        etaIso: null,
        distanceFromRouteMeters: 67,
      },
    });

    if (guidance.kind !== "suspended") throw new Error("expected suspension");
    // 67 m ≈ 220 ft: the same feet/mile rule the maneuver card uses.
    expect(guidance.offRouteDistanceText).toBe("200 ft off route");
  });

  it("says miles, not feet, once the rider is a mile off the line", () => {
    const { guidance } = view({
      navigation: navigation({
        activity: "guided",
        aheadGuidanceSuspended: true,
        offRouteState: "off-route",
      }),
      telemetry: {
        routeProgress: null,
        remainingDistanceMeters: null,
        remainingDurationSeconds: null,
        etaIso: null,
        distanceFromRouteMeters: 2_800,
      },
    });

    if (guidance.kind !== "suspended") throw new Error("expected suspension");
    expect(guidance.offRouteDistanceText).toBe("1.7 mi off route");
  });

  it("shows no off-route distance the matcher did not measure, and none for other suspensions", () => {
    const offRoute = view({
      navigation: navigation({
        activity: "guided",
        aheadGuidanceSuspended: true,
        offRouteState: "off-route",
      }),
      telemetry: {
        routeProgress: null,
        remainingDistanceMeters: null,
        remainingDurationSeconds: null,
        etaIso: null,
        distanceFromRouteMeters: null,
      },
    });
    if (offRoute.guidance.kind !== "suspended") throw new Error("expected suspension");
    expect(offRoute.guidance.offRouteDistanceText).toBeNull();

    const stale = view({
      navigation: navigation({
        aheadGuidanceSuspended: true,
        position: { ...HEALTHY_POSITION, speedMps: null, headingDegrees: null, quality: "stale" },
      }),
      telemetry: {
        routeProgress: null,
        remainingDistanceMeters: null,
        remainingDurationSeconds: null,
        etaIso: null,
        distanceFromRouteMeters: 67,
      },
    });
    if (stale.guidance.kind !== "suspended") throw new Error("expected suspension");
    // A stale fix is a different suspension: no distance claim rides along.
    expect(stale.guidance.offRouteDistanceText).toBeNull();
  });

  it("suspends for a stale fix, with the reason the rider can act on", () => {
    const { guidance } = view({
      navigation: navigation({
        aheadGuidanceSuspended: true,
        position: { ...HEALTHY_POSITION, speedMps: null, headingDegrees: null, quality: "stale" },
        instruction: instruction(),
      }),
    });

    if (guidance.kind !== "suspended") throw new Error("expected suspension");
    expect(guidance.reason).toBe("gps-stale");
  });

  it("suspends for an unavailable fix", () => {
    const { guidance } = view({
      navigation: navigation({
        aheadGuidanceSuspended: true,
        position: { ...HEALTHY_POSITION, coordinate: null, quality: "unavailable" },
      }),
    });

    if (guidance.kind !== "suspended") throw new Error("expected suspension");
    expect(guidance.reason).toBe("gps-unavailable");
  });

  it("waits, rather than inventing a maneuver, when the engine has issued none", () => {
    const { guidance } = view({ navigation: navigation({ instruction: null }) });

    expect(guidance.kind).toBe("waiting");
  });

  it("names a Free Ride instead of telling its rider to follow a route", () => {
    const { guidance } = view({ navigation: navigation({ instruction: null, activity: "free" }) });

    if (guidance.kind !== "waiting") throw new Error("expected waiting");
    expect(guidance.text).not.toContain("route");
  });
});

describe("progress and telemetry (08 §2, §5)", () => {
  it("states unknown progress as unknown and draws no fraction", () => {
    const { progress, secondary } = view({ telemetry: null });

    expect(progress.fraction).toBeNull();
    expect(progress.fractionText).toBe("Route progress unavailable");
    expect(secondary.etaText).toBe("Unknown");
    expect(secondary.remainingText).toBe("Unknown");
  });

  it("uses the session's own stop objective as progress when there is one", () => {
    const { progress } = view({
      navigation: navigation({
        completedStopIds: ["stop_a" as never],
        remainingStopIds: ["stop_b" as never, "stop_c" as never],
      }),
    });

    expect(progress.fraction).toBeNull();
    expect(progress.stopsText).toBe("Stop 1 of 3");
    expect(progress.fractionText).toBe("Stop 1 of 3");
  });

  it("reports the matcher's fraction when the engine has answered", () => {
    const { progress, secondary } = view({
      telemetry: {
        routeProgress: 0.42,
        remainingDistanceMeters: 24_140,
        remainingDurationSeconds: 2_880,
        etaIso: "2026-09-21T15:00:00.000Z",
      },
    });

    expect(progress.fraction).toBeCloseTo(0.42);
    expect(progress.fractionText).toBe("42% along the route");
    expect(secondary.remainingText).toBe("15 mi · 48 min");
    expect(secondary.etaText).toMatch(/^\d{1,2}:\d{2}/);
  });

  it("withholds retained route estimates when the GPS fix is stale", () => {
    const result = view({
      navigation: navigation({
        position: {
          ...HEALTHY_POSITION,
          ageMs: 42_000,
          speedMps: null,
          headingDegrees: null,
          quality: "stale",
        },
      }),
      telemetry: {
        routeProgress: 0.42,
        remainingDistanceMeters: 24_140,
        remainingDurationSeconds: 2_880,
        etaIso: "2026-09-21T15:00:00.000Z",
      },
    });

    expect(result.progress.fraction).toBeNull();
    expect(result.progress.fractionText).toBe("Route progress unavailable");
    expect(result.secondary.remainingText).toBe("Unknown");
    expect(result.secondary.etaText).toBe("Unknown");
    expect(result.warnings.find((warning) => warning.id === "gps-stale")?.text).toContain("route estimates are paused");
  });

  it("withholds miles and time left off the line instead of printing 0 left", () => {
    // Off the route, the matcher answers from the nearest point on the line, and
    // on a loop that point can be the closing miles: a projection that reads
    // "0.0 mi left" is not the rider's remaining ride, so it is not printed.
    const result = view({
      navigation: navigation({
        aheadGuidanceSuspended: true,
        offRouteState: "off-route",
      }),
      telemetry: {
        routeProgress: 1,
        remainingDistanceMeters: 0,
        remainingDurationSeconds: 0,
        etaIso: NOW,
        distanceFromRouteMeters: 275,
      },
    });

    expect(result.secondary.remainingText).toBe("Unknown");
    expect(result.secondary.distanceLeftText).toBeNull();
    expect(result.secondary.timeLeftText).toBeNull();
    expect(result.progress.fraction).toBeNull();
    const [, distanceSlot, timeSlot] = result.metrics.slots;
    expect(distanceSlot?.reading.id).toBe("route.distanceRemaining");
    expect(distanceSlot?.reading.displayValue).toBe("—");
    expect(timeSlot?.reading.id).toBe("route.eta");
    expect(timeSlot?.reading.displayValue).toBe("—");
    // What the engine did measure — how far off the line — is still said.
    expect(result.guidance.kind).toBe("suspended");
    if (result.guidance.kind !== "suspended") throw new Error("expected suspension");
    expect(result.guidance.offRouteDistanceText).toBe("900 ft off route");
  });

  it("keeps the last known distance left and arrival while off the line, never a dash", () => {
    const held = {
      routeProgress: 0.5,
      remainingDistanceMeters: 4_800,
      remainingDurationSeconds: 600,
      etaIso: "2026-09-21T14:10:00.000Z",
    };
    const result = view({
      navigation: navigation({ aheadGuidanceSuspended: true, offRouteState: "off-route" }),
      telemetry: { ...held, routeProgress: 1, remainingDistanceMeters: 0, remainingDurationSeconds: 0, etaIso: NOW, distanceFromRouteMeters: 275 },
      heldRouteTelemetry: held,
    });

    expect(result.metrics.slots[1]?.reading.displayValue).toBe("3.0");
    expect(result.metrics.slots[2]?.reading.id).toBe("route.eta");
    expect(result.metrics.slots[2]?.reading.displayValue).not.toBe("—");
    expect(result.secondary.distanceLeftText).toBe("3 mi");
    // Progress is still not claimed: the rider is not on the line.
    expect(result.progress.fraction).toBeNull();
  });

  it("holds the last numbers through a stale fix too, but not for a ride with no route", () => {
    const held = {
      routeProgress: 0.5,
      remainingDistanceMeters: 4_800,
      remainingDurationSeconds: 600,
      etaIso: "2026-09-21T14:10:00.000Z",
    };
    const routeless = view({
      navigation: navigation({ activity: "free", plan: { ...navigation().plan, route: null } }),
      telemetry: null,
      heldRouteTelemetry: held,
    });
    expect(routeless.secondary.distanceLeftText).toBeNull();
  });

  it("shows the numbers again once the matcher holds the rider on the line", () => {
    const result = view({
      navigation: navigation({ offRouteState: "on-route" }),
      telemetry: {
        routeProgress: 0.5,
        remainingDistanceMeters: 4_800,
        remainingDurationSeconds: 600,
        etaIso: "2026-09-21T14:10:00.000Z",
      },
    });

    expect(result.secondary.distanceLeftText).toBe("3 mi");
    expect(result.secondary.timeLeftText).toBe("10 min");
    expect(result.metrics.slots[1]?.reading.displayValue).toBe("3.0");
    // The same two measurements as numbers, for a surface that judges a detour
    // by the pace left rather than printing it.
    expect(result.secondary.remainingDistanceMeters).toBe(4_800);
    expect(result.secondary.remainingDurationSeconds).toBe(600);
  });

  it("carries no numeric distance or time when the ride measured none", () => {
    const result = view({
      navigation: navigation({ activity: "free", plan: { ...navigation().plan, route: null } }),
      telemetry: null,
    });
    expect(result.secondary.remainingDistanceMeters).toBeNull();
    expect(result.secondary.remainingDurationSeconds).toBeNull();
  });
});

describe("critical conditions (08 §3, §7, §8, §24)", () => {
  it("raises an unavailable fix as a critical warning", () => {
    const { warnings } = view({
      navigation: navigation({
        position: { ...HEALTHY_POSITION, coordinate: null, quality: "unavailable" },
      }),
    });

    expect(warnings.map((warning) => warning.id)).toContain("gps-unavailable");
    expect(warnings.find((warning) => warning.id === "gps-unavailable")?.severity).toBe("critical");
  });

  it("keeps a blocked permission critical and leaves the session controllable", () => {
    const { warnings, controls } = view({
      environment: environment({ locationPermission: "denied" }),
    });

    expect(warnings.find((warning) => warning.id === "location-denied")?.severity).toBe("critical");
    // 8 §3: Retry / Finish / Discard all remain available.
    expect(controls.retryLocation.enabled).toBe(true);
    expect(controls.finish.enabled).toBe(true);
    expect(controls.discard.enabled).toBe(true);
  });

  it("surfaces a wake-lock failure and an unsupported browser as cautions, not blockers", () => {
    const failed = view({ environment: environment({ wakeLock: "failed" }) });
    expect(failed.warnings.find((warning) => warning.id === "wake-lock")?.severity).toBe("caution");
    expect(failed.controls.pause.enabled).toBe(true);

    const unsupported = view({ environment: environment({ wakeLock: "unsupported" }) });
    expect(unsupported.warnings.find((warning) => warning.id === "wake-lock")?.text).toContain(
      "can't keep the screen awake",
    );
  });

  it("surfaces a speech failure without ending the ride", () => {
    const { warnings, terminal } = view({ environment: environment({ speech: "failed" }) });

    expect(warnings.find((warning) => warning.id === "speech")?.severity).toBe("caution");
    expect(terminal).toBeNull();
  });

  it("carries route conditions through and drops the informational ones", () => {
    const { warnings } = view({
      routeWarnings: [
        { id: "w1", code: "closure", severity: "blocking", message: "Bridge closed." },
        { id: "w2", code: "surface", severity: "warning", message: "Loose gravel ahead." },
        { id: "w3", code: "note", severity: "info", message: "Scenic." },
      ],
    });

    expect(warnings.filter((warning) => warning.id.startsWith("route:"))).toHaveLength(2);
    expect(warnings.find((warning) => warning.id === "route:w1")?.severity).toBe("critical");
    expect(warnings.find((warning) => warning.id === "route:w3")).toBeUndefined();
  });

  it("names the location state in words", () => {
    expect(permissionLabel("denied")).toBe("Location blocked");
    expect(permissionLabel("unsupported")).toBe("Location unsupported");
  });
});

describe("controls (08 §2, §13)", () => {
  it("offers pause while moving and resume while paused, each with a reason when refused", () => {
    const moving = view();
    expect(moving.controls.pause.enabled).toBe(true);
    expect(moving.controls.resume.enabled).toBe(false);
    expect(moving.controls.resume.reason).toBe("The ride is already moving.");

    const paused = view({
      navigation: navigation({ activity: "paused", resumeActivity: "guided" }),
    });
    expect(paused.controls.pause.enabled).toBe(false);
    expect(paused.controls.resume.enabled).toBe(true);
  });

  it("refuses recenter and follow without a position, and says why", () => {
    const { controls } = view({
      navigation: navigation({
        position: { ...HEALTHY_POSITION, coordinate: null, quality: "unavailable" },
      }),
    });

    expect(controls.recenter.enabled).toBe(false);
    expect(controls.follow.enabled).toBe(false);
    expect(controls.recenter.reason).toBe("There is no position to center on yet.");
  });

  it("refuses recenter while the map is not up, naming the map", () => {
    const { controls } = view({ mapReady: false });

    expect(controls.recenter.enabled).toBe(false);
    expect(controls.recenter.reason).toBe("The map isn't loaded yet.");
  });

  it("refuses stop once the ride has ended", () => {
    const { controls, terminal } = view({
      navigation: navigation({ activity: "completed", endReason: "completed", endedAt: NOW }),
    });

    expect(controls.finish.enabled).toBe(false);
    expect(controls.discard.enabled).toBe(false);
    expect(controls.finish.reason).toBe("The ride has already ended.");
    expect(terminal?.reason).toBe("completed");
    expect(terminal?.title).toBe("Ride finished");
  });

  it("tells a finished ride apart from a discarded one", () => {
    const { terminal } = view({
      navigation: navigation({ activity: "completed", endReason: "abandoned", endedAt: NOW }),
    });

    expect(terminal?.reason).toBe("abandoned");
    expect(terminal?.title).toBe("Ride discarded");
  });
});

describe("the finish summary", () => {
  const RIDE = {
    ...EMPTY_RECORDING_TELEMETRY,
    acceptedDistanceMeters: 16_093,
    movingMs: 30 * 60_000,
    maxSpeedMps: 22.352,
  };

  it("puts a finished ride's numbers on the terminal, and none on a discarded one", () => {
    const finished = buildRideFocusViewModel({
      navigation: navigation({ activity: "completed", endReason: "completed", endedAt: NOW }),
      environment: environment(),
      telemetry: null,
      liveTelemetry: RIDE,
      now: NOW,
    }).terminal;
    expect(finished?.reason).toBe("completed");
    const stats = finished?.reason === "completed" ? finished.stats ?? [] : [];
    expect(stats.map((stat) => [stat.id, stat.value])).toEqual([["distance", "10"], ["moving", "30"], ["average", "20"], ["max", "50"]]);

    const discarded = buildRideFocusViewModel({
      navigation: navigation({ activity: "completed", endReason: "abandoned", endedAt: NOW }),
      environment: environment(),
      telemetry: null,
      liveTelemetry: RIDE,
      now: NOW,
    }).terminal;
    expect(discarded).not.toHaveProperty("stats");
  });

  it("says the ride just done in one line, and nothing before anything was measured", () => {
    const hud = { distanceText: "64 mi", movingTimeText: "2:05:00", movingSeconds: 7500, elapsedTimeText: "", elapsedTimeSpoken: "", currentSpeedText: "", averageSpeedText: "", waitingForFix: false, saveWarningText: null, canRetrySave: false };
    expect(rideDoneText(hud)).toBe("64 mi · 2 h 5 min moving");
    expect(rideDoneText({ ...hud, waitingForFix: true })).toBeNull();
    expect(rideDoneText({ ...hud, movingSeconds: 20 })).toBeNull();
    expect(rideDoneText(null)).toBeNull();
  });

  it("adds stopped time only when the recording knows both clocks", () => {
    const recorded = (recordingSummary: RecordingSummary | null) => {
      const terminal = buildRideFocusViewModel({
        navigation: navigation({ activity: "completed", endReason: "completed", endedAt: NOW }),
        environment: environment(),
        telemetry: null,
        recordingTelemetry: RIDE,
        recordingSummary,
        now: NOW,
      }).terminal;
      return terminal?.reason === "completed" ? terminal.stats ?? [] : [];
    };

    // 45 minutes on the move out of an hour: a quarter of the ride stood still.
    const withRecording = recorded({
      distanceMeters: 16_093,
      elapsedSeconds: 60 * 60,
      movingSeconds: 45 * 60,
      pointCount: 640,
    });
    expect(withRecording.map((stat) => [stat.id, stat.label, stat.value, stat.unit])).toContainEqual([
      "stopped",
      "Stopped",
      "15",
      "min",
    ]);
    // No recording, no elapsed clock: the stat is absent rather than assumed.
    expect(recorded(null).map((stat) => stat.id)).not.toContain("stopped");
  });
});

describe("the posted speed limit (NV-04)", () => {
  const TELEMETRY = {
    routeProgress: 0.2,
    remainingDistanceMeters: 10_000,
    remainingDurationSeconds: 900,
    etaIso: "2026-09-21T14:15:00.000Z",
  };

  it("reads the OSM limit in US sign steps, and warns only past 5 mph over", () => {
    // 14.2 m/s ≈ 32 mph against a 35 mph (56 km/h) sign: not over.
    expect(view({ telemetry: { ...TELEMETRY, speedLimitKmh: 56 } }).speedLimit).toEqual({ mph: 35, over: false });
    // Against 25 mph (40 km/h): 7 over.
    expect(view({ telemetry: { ...TELEMETRY, speedLimitKmh: 40 } }).speedLimit).toEqual({ mph: 25, over: true });
  });

  it("shows no sign where none is mapped, off a guided ride, or on a stale fix", () => {
    expect(view({ telemetry: TELEMETRY }).speedLimit).toBeNull();
    expect(view({ telemetry: { ...TELEMETRY, speedLimitKmh: null } }).speedLimit).toBeNull();
    expect(
      view({ navigation: navigation({ activity: "free" }), telemetry: { ...TELEMETRY, speedLimitKmh: 56 } }).speedLimit,
    ).toBeNull();
    const stale = navigation({
      position: { ...HEALTHY_POSITION, ageMs: 42_000, speedMps: null, headingDegrees: null, quality: "stale" },
    });
    expect(view({ navigation: stale, telemetry: { ...TELEMETRY, speedLimitKmh: 56 } }).speedLimit).toBeNull();
  });
});

describe("the surface coming up (N2)", () => {
  const RUNS = [
    { from: 0, to: 2_000, kind: "paved" as const },
    { from: 2_000, to: 4_000, kind: "gravel" as const },
  ];
  const TELEMETRY = {
    // 34 % of 4 km is 1360 m: 640 m before the gravel starts.
    routeProgress: 0.34,
    remainingDistanceMeters: 2_640,
    remainingDurationSeconds: 300,
    etaIso: "2026-09-21T14:15:00.000Z",
  };

  it("prints the next change with its distance and its kind", () => {
    expect(view({ telemetry: TELEMETRY, surfaceRuns: RUNS }).surfaceAhead).toMatchObject({
      kind: "gravel",
      text: "Gravel in 0.4 mi",
    });
  });

  it("names pavement for a paved run", () => {
    const runs = [
      { from: 0, to: 4_380, kind: "gravel" as const },
      { from: 4_380, to: 6_000, kind: "paved" as const },
    ];
    const result = view({
      surfaceRuns: runs,
      telemetry: { ...TELEMETRY, routeProgress: 1_000 / 6_000 },
    });
    expect(result.surfaceAhead?.text).toBe("Pavement in 2.1 mi");
  });

  it("states how long an unmeasured stretch lasts, never as paved", () => {
    const runs = [
      { from: 0, to: 1_000, kind: "paved" as const },
      { from: 1_000, to: 3_000, kind: "unknown" as const },
    ];
    // Still ahead, it says how far off it is, not a length that reads as "now".
    expect(view({ telemetry: { ...TELEMETRY, routeProgress: 0 }, surfaceRuns: runs }).surfaceAhead?.text).toBe("Unknown surface in 0.6 mi");
    expect(view({ telemetry: { ...TELEMETRY, routeProgress: 950 / 3_000 }, surfaceRuns: runs }).surfaceAhead).toMatchObject({
      kind: "unknown",
      text: "Surface not known for 1.2 mi",
    });
  });

  it("shows nothing without runs, without progress, on a stale fix, or past the last change", () => {
    expect(view({ telemetry: TELEMETRY }).surfaceAhead).toBeNull();
    expect(view({ telemetry: TELEMETRY, surfaceRuns: [] }).surfaceAhead).toBeNull();
    expect(view({ telemetry: null, surfaceRuns: RUNS }).surfaceAhead).toBeNull();
    const stale = navigation({
      position: { ...HEALTHY_POSITION, ageMs: 42_000, speedMps: null, headingDegrees: null, quality: "stale" },
    });
    expect(view({ navigation: stale, telemetry: TELEMETRY, surfaceRuns: RUNS }).surfaceAhead).toBeNull();
    // 90 % along is inside the last run: there is no change left to announce.
    expect(
      view({ telemetry: { ...TELEMETRY, routeProgress: 0.9 }, surfaceRuns: RUNS }).surfaceAhead,
    ).toBeNull();
  });
});
