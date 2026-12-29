/**
 * RideSession-facing navigation coordinator (08 §3–§9).
 *
 * The engine owns no physical-activity state. It reads the existing controller,
 * dispatches ordinary position/instruction events through it, and keeps only
 * replaceable projections and resource status. Tracking and guidance are
 * separate: a resolved route must match the session's revision-fenced binding
 * before the engine issues any maneuver, but the position pipeline that moves
 * and records the ride starts even when the route is missing or unusable, and
 * the engine then says guidance is off rather than failing the ride.
 */

import {
  buildProgressModel,
  matchRouteProgress,
  RIDING_BACK_IS_OFF_ROUTE_METERS,
  TURN_AROUND_METERS,
  type ProgressFrame,
  type ProgressRoute,
} from "@/domain/ride-session/progress";
import {
  instructionIssuedEvent,
  offRouteChangedEvent,
  positionUpdatedEvent,
} from "@/domain/ride-session/create";
import type { SessionRouteBinding } from "@/domain/ride-session/types";
import type { PositionFix, RideSessionState } from "@/domain/ride-session/types";
import type { RideSessionController } from "./ride-session-controller";
import {
  createPositionPipeline,
  type PositionPipeline,
  type PositionPipelineState,
  type PositionSource,
} from "./position-pipeline";
import {
  createSpeechCoordinator,
  type SpeechCoordinator,
  type SpeechCue,
  type SpeechPort,
  type SpeechState,
  HALF_MILE_SAID_METERS,
  lastCallMeters,
} from "./speech";
import type { SpokenNext } from "./ride-focus-view-model";
import { distanceWords, roadWords } from "./spoken-words";
import type { SurfaceVoice } from "./surface-ahead";
import { laneWords, lanesForTurn, type LaneApproach } from "@/application/water/lanes";
import { glyphOf } from "./ride-focus-view-model";
import {
  createWakeLockCoordinator,
  type WakeLockCoordinator,
  type WakeLockPort,
  type WakeLockState,
} from "./wake-lock";

export interface ResolvedNavigationRoute extends ProgressRoute {
  /** Required for guided routes; absent for a track-only imported line. */
  readonly binding?: SessionRouteBinding | null;
}

/** Where on its route an open ride was last seen, kept while the app is closed. */
export interface RideProgressMemory {
  read(sessionId: string, routeId: string): number | null;
  write(sessionId: string, routeId: string, alongMeters: number): void;
}

/** Remembered again once this much further along (or back). */
const REMEMBER_EVERY_METERS = 100;

/** The lane is said with the half-mile call, and no longer when it is too late to change. */
const LANES_UNTIL_METERS = 120;
/** A turn this close behind another is told with it: there is no time to say it in between. */
const NEXT_SOON_METERS = 200;
/** A leg this long is worth a word: how long the rider can stop listening. */
const LONG_LEG_METERS = 4_000;

export interface RideNavigationEngineOptions {
  readonly session: RideSessionController;
  /** `null` is valid for Free Ride: GPS continues without route progress. */
  readonly route: ResolvedNavigationRoute | null;
  readonly positionSource: PositionSource;
  readonly speech?: SpeechPort;
  readonly surfaceVoice?: SurfaceVoice;
  /** The lanes marked along the route with this id; nothing while they are not known. */
  readonly lanesOf?: (routeId: string) => readonly LaneApproach[] | undefined;
  readonly wakeLock?: WakeLockPort | null;
  /** Accepted positions are sent to the recording authority after session journaling. */
  readonly onAcceptedFix?: (fix: PositionFix, state: RideSessionState) => Promise<void> | void;
  /**
   * Every fix the session applied, recording or not, before the recording
   * hand-off (Free Ride live telemetry folds these). Synchronous and must not throw.
   */
  readonly onSessionFix?: (fix: PositionFix, state: RideSessionState) => void;
  /** The route was just planned from where the rider is (a reroute, a way home), not reopened. */
  readonly routeStartsHere?: boolean;
  /** So a ride that is reopened, or resumed after a pause, picks up at its own place on the route. */
  readonly progressMemory?: RideProgressMemory;
  /** Receipt clock for journal events; GPS observation time stays on the fix. */
  readonly now?: () => string;
}

export interface RideNavigationEngineState {
  readonly status: "idle" | "active" | "paused" | "stopped" | "failed";
  readonly message: string | null;
  /**
   * True when this engine can match the session's route. `false` means the ride
   * still tracks (position, recording, map, progress) but turn-by-turn guidance
   * is off, and {@link guidanceMessage} says why in rider words. A missing or
   * unusable route is not a failed ride (8 §3, §13).
   */
  readonly guidanceAvailable: boolean;
  readonly guidanceMessage: string | null;
  readonly position: PositionPipelineState;
  readonly frame: ProgressFrame | null;
  readonly speech: SpeechState;
  readonly wakeLock: WakeLockState;
  readonly aheadGuidanceSuspended: boolean;
}

export interface RideNavigationEngine {
  snapshot(): RideNavigationEngineState;
  /** Starts resources for the controller's current activity. */
  start(): Promise<boolean>;
  /** Reconciles GPS/wake resources after pause, resume, completion or recovery. */
  syncLifecycle(): Promise<void>;
  /**
   * Restarts the position source the ride already uses, when it is running
   * (DV-05, DV-10): a stalled native watcher is replaced, never supplemented.
   */
  retryPosition?(): Promise<void>;
  /** Stops engine resources without ending or mutating the RideSession. */
  stop(): Promise<void>;
  flush(): Promise<void>;
  /** Hold new recording fixes and wait for hand-offs accepted before Finish. */
  drainRecording?(): Promise<void>;
  /** Resume forwards held fixes in order, or discards them after sealing. */
  endRecordingDrain?(resume: boolean): void;
}

function sameBinding(
  first: SessionRouteBinding | null,
  second: SessionRouteBinding | null | undefined,
): boolean {
  return (
    first !== null &&
    second !== null &&
    second !== undefined &&
    first.routeId === second.routeId &&
    first.planningGeneration === second.planningGeneration
  );
}

/** Said once each time the rider turns round on their own ride. */
export const TURN_AROUND_WORDS = "You're riding back the way you came. Turn around when it's safe.";

/** How long after Start a ride's first matched fix may lean toward the route's start. */
const JUST_STARTED_MS = 10 * 60_000;

export function createRideNavigationEngine(
  options: RideNavigationEngineOptions,
): RideNavigationEngine {
  let model: ReturnType<typeof buildProgressModel> | null = null;
  let routeFailure: string | null = null;
  if (options.route !== null) {
    try {
      model = buildProgressModel(options.route);
    } catch {
      routeFailure = "The resolved route has no usable geometry.";
    }
  }
  const speech: SpeechCoordinator = createSpeechCoordinator(
    options.speech ?? null,
  );
  const wakeLock: WakeLockCoordinator = createWakeLockCoordinator(
    options.wakeLock ?? null,
  );
  const issuedInstructions = new Set<string>();
  /** Where the rider was when the turn ahead became the next one: marks before that belong to the junction before. */
  /** The turn being ridden to, and the road it leaves the rider on. */
  let leg: { readonly instructionId: string; readonly roadAfter: string | null } | null = null;
  let turnSince: { readonly instructionId: string; readonly fromMeters: number } | null = null;
  /** Whether this stretch of riding back has been spoken of; one sentence each time the rider turns round. */
  let toldToTurnAround = false;
  const now = options.now ?? ((): string => new Date().toISOString());
  let frame: ProgressFrame | null = null;
  /** How far along the route the rider was last seen on it; `null` before that is known. */
  let remembered: number | null = null;
  let status: RideNavigationEngineState["status"] = "idle";
  let message: string | null = null;
  /** Why turn guidance is off while the ride keeps tracking; `null` when usable. */
  let guidanceMessage: string | null = null;
  /** The recording's own queue: it alone needs every fix, in order. */
  let chain: Promise<unknown> = Promise.resolve();
  /** Fixes accepted during Finish, held until the recording can take them again. */
  let heldRecordingFixes: Array<() => Promise<void>> | null = null;
  // null means this source is plain GPS and the web matcher owns deviation.
  // Once a native navigator reports deviation, its verdict is authoritative
  // for that engine lifetime so native UI and automatic rerouting agree.
  let sourceOffRoute: boolean | null = null;

  /**
   * Whether the session still rides the route this engine was built for. A
   * reroute rebinds the session at once (only its journal write is awaited), so
   * an engine that has not been replaced yet must not guide, speak or take a
   * deviation verdict for the old route. Positions are still accepted.
   */
  function routeStillBound(): boolean {
    const state = options.session.snapshot();
    if (state === null || options.route === null) return false;
    if (options.route.mode === "guided") {
      return state.activity === "guided" && sameBinding(state.plan.route, options.route.binding);
    }
    return state.activity === "track";
  }

  function handleSourceRouteDeviation(offRoute: boolean): void {
    if (!routeStillBound()) return;
    sourceOffRoute = offRoute;
    const navigation = options.session.navigationState();
    if (navigation === null || navigation.activity !== "guided") return;
    const state = offRoute ? "off-route" : "on-route";
    if (navigation.offRouteState === state) return;
    send(offRouteChangedEvent(state, now()));
    if (offRoute) trackSpeech(speech.reset());
  }

  /**
   * Speech in flight. A spoken cue can take seconds (a browser whose speech
   * engine never says it finished holds it for 10 s), so it is tracked here and
   * never waited on by guidance: the next fix must not wait for a sentence.
   */
  const speaking = new Set<Promise<void>>();
  function trackSpeech(run: Promise<unknown>): void {
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    speaking.add(settled);
    void settled.then(() => {
      speaking.delete(settled);
    });
  }

  /**
   * Applies one event to the session now. The controller reduces synchronously
   * (only its journal write is awaited), so the session reads as changed on the
   * very next line and guidance never waits for storage.
   */
  function send(event: Parameters<RideSessionController["dispatch"]>[0]): ReturnType<RideSessionController["dispatch"]> {
    const done = options.session.dispatch(event);
    done.catch(() => undefined);
    return done;
  }

  function handOffRecording(work: () => Promise<void>): Promise<void> {
    const handedOff = chain.then(work, work).catch(() => undefined);
    chain = handedOff;
    return handedOff;
  }

  /**
   * A fix is worked on the moment it arrives, never queued behind an earlier
   * one. Position, matching, off-route, the next turn and the spoken cue all
   * run for the newest fix in this one synchronous step, so the card and the
   * stored fix can never trail the rider by a backlog (freshness is derived
   * from the stored fix's age, 8 §4: a queue of slow per-fix work once made a
   * rider with a fresh fix every second read "Waiting for a GPS fix", and then
   * a turn card that ran behind the road). Only the recording needs every fix,
   * so it alone has a queue, and nothing on the guidance path waits for it, for
   * storage, or for a spoken sentence.
   */
  function acceptFix(received: PositionPipelineState["lastFix"]): Promise<void> {
    if (received === null) return Promise.resolve();
    const navigationBefore = options.session.navigationState();
    if (
      navigationBefore === null ||
      navigationBefore.activity === "paused" ||
      navigationBefore.activity === "completed"
    ) {
      return Promise.resolve();
    }
    const eventAt = now();
    // The phone set its clock back: this fix is new, though it reads as older than the last one.
    const before = options.session.snapshot();
    const last = before?.position?.observedAt;
    const setBack = before !== null && last !== undefined && Date.parse(eventAt) < Date.parse(before.updatedAt) &&
      Date.parse(received.observedAt) < Date.parse(last);
    const fix = setBack ? { ...received, observedAt: last } : received;
    const dispatched = send(positionUpdatedEvent(fix, eventAt));
    // The state this very fix produced; a refused fix leaves the old fix in place.
    const appliedState = options.session.snapshot();
    if (appliedState === null || appliedState.position !== fix) return dispatched.then(() => undefined);
    try {
      options.onSessionFix?.(fix, appliedState);
    } catch {
      // A telemetry observer never stops navigation.
    }
    // The recording gets every fix, in order, after the session journaled it.
    let recorded: Promise<void> = Promise.resolve();
    if (appliedState.recordingId !== null && options.onAcceptedFix !== undefined) {
      const hand = options.onAcceptedFix;
      const work = async (): Promise<void> => {
        await dispatched;
        await hand(fix, appliedState);
      };
      if (heldRecordingFixes === null) recorded = handOffRecording(work);
      else heldRecordingFixes.push(work);
    }
    guide(fix, eventAt);
    return recorded;
  }

  /** Matches the newest fix and moves the card, the off-route state and the voice. */
  function guide(fix: NonNullable<PositionPipelineState["lastFix"]>, eventAt: string): void {
    const navigation = options.session.navigationState();
    if (
      navigation === null ||
      navigation.position.quality === "stale" ||
      navigation.position.quality === "unavailable"
    ) {
      return;
    }
    // A route this engine may not guide by is not matched at all: matching it
    // would let a foreign line decide the ride's off-route state.
    if (model === null || guidanceMessage !== null || !routeStillBound()) return;

    // Only a ride in its first minutes leans its first fix toward the start: a
    // ride restored deep into a loop must not snap back to the opening leg.
    const sinceStartMs = Date.parse(fix.observedAt) - Date.parse(navigation.startedAt);
    const justStarted = options.routeStartsHere === true || !Number.isFinite(sinceStartMs) || sinceStartMs < JUST_STARTED_MS;
    const route = navigation.plan.route;
    if (frame === null && route !== null) remembered = options.progressMemory?.read(navigation.sessionId, route.routeId) ?? null;
    // Never seen on this route yet, however long ago Start was: still on the way to its start.
    const unseen = options.progressMemory !== undefined && route !== null && remembered === null;
    const matchedFrame = matchRouteProgress(model, fix, frame ?? undefined, { justStarted: justStarted || unseen, lastAlongMeters: remembered });
    if (route !== null && matchedFrame.offRouteState === "on-route" && (remembered === null || Math.abs(matchedFrame.distanceAlongMeters - remembered) >= REMEMBER_EVERY_METERS)) {
      remembered = matchedFrame.distanceAlongMeters;
      options.progressMemory?.write(navigation.sessionId, route.routeId, remembered);
    }
    frame = sourceOffRoute === null
      ? matchedFrame
      : {
          ...matchedFrame,
          offRouteState: sourceOffRoute || matchedFrame.ridingBackMeters >= RIDING_BACK_IS_OFF_ROUTE_METERS ? "off-route" : "on-route",
        };
    // Browser/plain GPS uses the web continuity matcher. A native navigator
    // that reports deviation owns this verdict instead: Ferrostar\'s
    // "Return to the Route" state must be the same state that wakes rerouting.
    // It measures distance from the line, though, so only the matcher sees a
    // rider on the line and riding it backwards.
    if (navigation.offRouteState !== frame.offRouteState) {
      send(offRouteChangedEvent(frame.offRouteState, eventAt));
      // A turn still being spoken belongs to a road the rider is no longer on.
      if (frame.offRouteState === "off-route") trackSpeech(speech.reset());
    }
    if (
      options.route?.mode !== "guided" ||
      navigation.activity !== "guided" ||
      frame.offRouteState !== "on-route"
    ) return;

    if (frame.ridingBackMeters === 0) toldToTurnAround = false;
    if (frame.ridingBackMeters >= TURN_AROUND_METERS) {
      if (!toldToTurnAround && status === "active") {
        toldToTurnAround = true;
        trackSpeech(speech.announceText(TURN_AROUND_WORDS, () => status === "active" && (frame?.ridingBackMeters ?? 0) >= TURN_AROUND_METERS));
      }
      return;
    }

    announceManeuver(frame, eventAt, fix.speedMps);
    if (status !== "active" || options.surfaceVoice === undefined || options.speech?.speakText === undefined) return;
    void options.surfaceVoice(frame.routeProgress, {
      speakText: (text, stillAhead) => {
        const spoken = speech.announceText(text, () =>
          canSpeak() && frame !== null && (stillAhead?.(frame.routeProgress) ?? true),
        );
        trackSpeech(spoken);
        return spoken;
      },
    });
  }

  function canSpeak(): boolean {
    if (status !== "active" || !routeStillBound() || frame?.offRouteState !== "on-route" || frame.ridingBackMeters >= TURN_AROUND_METERS) return false;
    const navigation = options.session.navigationState();
    return navigation?.offRouteState === "on-route" &&
      navigation.position.quality !== "stale" && navigation.position.quality !== "unavailable";
  }

  function lanesFor({ nextManeuver, distanceAlongMeters }: ProgressFrame, distanceMeters: number): string | null {
    const routeId = options.route?.binding?.routeId;
    if (nextManeuver === null || routeId === undefined) return null;
    if (turnSince?.instructionId !== nextManeuver.instructionId) turnSince = { instructionId: nextManeuver.instructionId, fromMeters: distanceAlongMeters };
    if (distanceMeters > HALF_MILE_SAID_METERS || distanceMeters < LANES_UNTIL_METERS) return null;
    const approaches = options.lanesOf?.(routeId);
    if (approaches === undefined) return null;
    const lanes = lanesForTurn(approaches, distanceAlongMeters + distanceMeters, turnSince.fromMeters, glyphOf(nextManeuver));
    return lanes === null ? null : laneWords(lanes);
  }

  /** The turn right behind this one. Straight on is not one. */
  function soonAfter({ followingManeuver, distanceToFollowingManeuverMeters: gap }: ProgressFrame): SpokenNext | null {
    if (followingManeuver == null || gap == null || gap > NEXT_SOON_METERS) return null;
    if (followingManeuver.kind === "continue" || followingManeuver.maneuver === "straight") return null;
    return followingManeuver;
  }

  /** "Stay on Ridge Road for 12 miles", once, when a turn is done and the next is a long way off. */
  function announceLeg(maneuver: NonNullable<ProgressFrame["nextManeuver"]>, distanceMeters: number): void {
    const before = leg;
    if (before?.instructionId === maneuver.instructionId) return;
    leg = { instructionId: maneuver.instructionId, roadAfter: maneuver.kind === "arrive" ? null : maneuver.roadName };
    if (before === null || before.roadAfter === null || distanceMeters < LONG_LEG_METERS) return;
    trackSpeech(speech.announceText(`Stay on ${roadWords(before.roadAfter)} for ${distanceWords(distanceMeters)}.`, () =>
      canSpeak() && frame?.nextManeuver?.instructionId === maneuver.instructionId,
    ));
  }

  function announceManeuver(matched: ProgressFrame, eventAt: string, speedMps: number | null): void {
    const maneuver = matched.nextManeuver;
    if (maneuver === null) return;

    // The matcher's own measurement of this frame, never a stored snapshot: a
    // card or a sentence built from the distance at issue time freezes at the
    // leg's first length (8 §6, DV-06).
    const distanceMeters = matched.distanceToManeuverMeters;
    if (distanceMeters === null) return;
    const cue: SpeechCue = {
      instructionId: maneuver.instructionId,
      kind: maneuver.kind,
      maneuver: maneuver.maneuver,
      roadName: maneuver.roadName,
      ...(maneuver.exitNumber === undefined || maneuver.exitNumber === null
        ? {}
        : { exitNumber: maneuver.exitNumber }),
      distanceMeters,
      targetStopId: maneuver.targetStopId,
    };
    if (!issuedInstructions.has(maneuver.instructionId)) {
      send(instructionIssuedEvent(cue, eventAt));
      // Applied now or refused now: the session says which, without a wait.
      if (options.session.snapshot()?.activeInstruction?.instructionId !== maneuver.instructionId) return;
      issuedInstructions.add(maneuver.instructionId);
    }
    // Offered on every fix; the coordinator speaks one maneuver once per
    // distance band (2 mi, 0.5 mi, 100 m) and nothing after it is passed.
    const lanes = lanesFor(matched, distanceMeters);
    const next = soonAfter(matched);
    announceLeg(maneuver, distanceMeters);
    trackSpeech(speech.announce({ ...cue, lastCallMeters: lastCallMeters(speedMps), ...(lanes === null ? {} : { lanes }), ...(next === null ? {} : { next }) }, () =>
      canSpeak() && frame?.nextManeuver?.instructionId === cue.instructionId,
    ));
  }

  const position: PositionPipeline = createPositionPipeline({
    source: options.positionSource,
    onRouteDeviation: handleSourceRouteDeviation,
    onFix: acceptFix,
  });

  /**
   * Whether this engine may produce turn-by-turn guidance for the session. A
   * route that is missing, unusable, or bound to another answer turns guidance
   * off; it never stops the position pipeline that moves and records the ride.
   */
  function guidanceFailure(): string | null {
    const navigation = options.session.navigationState();
    if (navigation === null) return "There is no active RideSession to navigate.";
    const activity =
      navigation.activity === "paused" ? navigation.resumeActivity : navigation.activity;
    if (activity === "guided") {
      if (options.route === null) {
        return "The route line isn't available, so turn-by-turn guidance is off. Your ride is still tracking.";
      }
      if (
        options.route.mode !== "guided" ||
        !sameBinding(navigation.plan.route, options.route.binding)
      ) {
        return "The resolved route does not match the RideSession binding, so turn-by-turn guidance is off. Your ride is still tracking.";
      }
    }
    if (activity === "track" && options.route?.mode !== "track") {
      return "The resolved track does not match the RideSession activity, so track guidance is off. Your ride is still tracking.";
    }
    if (activity === "free" && options.route !== null) {
      return "Free Ride cannot be driven by a bound navigation route, so turn-by-turn guidance is off. Your ride is still tracking.";
    }
    return routeFailure;
  }

  /** Stops GPS and the screen lock, and silences speech (a pause, a stop, a replaced route). */
  async function stopResources(): Promise<void> {
    await Promise.all([position.stop(), wakeLock.release(), speech.reset()]);
  }

  async function activate(): Promise<void> {
    status = "active";
    message = null;
    await Promise.all([position.start(), wakeLock.acquire()]);
  }

  return {
    snapshot(): RideNavigationEngineState {
      const positionState = position.snapshot();
      const navigation = options.session.navigationState();
      const sourceUsable =
        positionState.status === "tracking" || positionState.status === "recovered";
      return {
        status,
        message,
        guidanceAvailable: guidanceMessage === null,
        guidanceMessage,
        position: positionState,
        frame,
        speech: speech.snapshot(),
        wakeLock: wakeLock.snapshot(),
        aheadGuidanceSuspended:
          !sourceUsable || navigation === null || navigation.aheadGuidanceSuspended,
      };
    },

    async start(): Promise<boolean> {
      if (options.session.navigationState() === null) {
        status = "failed";
        message = "There is no active RideSession to navigate.";
        return false;
      }
      // Tracking and guidance are separate promises: a guided ride whose line
      // did not resolve still records, moves and draws, with turn guidance off.
      await this.syncLifecycle();
      return true;
    },

    async syncLifecycle(): Promise<void> {
      const navigation = options.session.navigationState();
      if (navigation === null) {
        status = "failed";
        message = "There is no active RideSession to navigate.";
        guidanceMessage = message;
        await stopResources();
        return;
      }
      guidanceMessage = guidanceFailure();
      if (navigation.activity === "paused") {
        status = "paused";
        await stopResources();
        return;
      }
      if (navigation.activity === "completed") {
        status = "stopped";
        await stopResources();
        return;
      }
      await activate();
    },

    async retryPosition(): Promise<void> {
      if (status !== "active") return;
      await position.retry();
    },

    async stop(): Promise<void> {
      status = "stopped";
      await stopResources();
      await chain;
    },

    async drainRecording(): Promise<void> {
      heldRecordingFixes ??= [];
      await chain;
    },

    endRecordingDrain(resume: boolean): void {
      const held = heldRecordingFixes;
      heldRecordingFixes = null;
      if (resume && held !== null) {
        for (const work of held) void handOffRecording(work);
      }
    },

    async flush(): Promise<void> {
      await position.flush();
      await chain;
      await Promise.all([...speaking]);
      await options.session.flush();
    },
  };
}
