/**
 * The Ride Focus view model
 * (08-RIDE-NAVIGATION-AND-FREE-RIDE §2–§8, §13, §18, §24;
 * 12-DESIGN-SYSTEM-RESPONSIVE-ACCESSIBILITY §4, §15–§17;
 * 17-IMPLEMENTATION-PLAN Task 8.5).
 *
 * The surface renders this and nothing else, so every honesty rule the ride
 * surface owes the rider is decided **here**, once, where it can be tested
 * without a browser:
 *
 * - **A road name is never fabricated** (8 §2, §6). `roadName` is the session's
 *   own `instruction.roadName`, trimmed, or `null`. A blank string is `null`,
 *   because an empty road name is not a road called "".
 * - **Stale speed and heading are not shown as current** (8 §4). Both come from
 *   the navigation port, which withholds them for a stale fix; this module
 *   prints the withheld state as absent, never as the last known number and
 *   never as `0`. The stale coordinate *is* still shown — it is the best answer
 *   available and the map needs it — with the age that says what it is.
 * - **Unknown stays unknown** (§2: progress, ETA and remaining distance come
 *   from the 8.2 matching engine). With no answer the surface says so; it does
 *   not print `0 mi`, and it does not draw a progress bar it cannot justify.
 *   Off the line the matcher's projection is not the rider's place on the
 *   route, so miles and minutes left are withheld there too rather than
 *   answered "0 left" from a loop's closing miles.
 * - **The turn's distance is a measurement, not a memory.** The stored
 *   `instruction.distanceMeters` is the distance at issue time; the card shows
 *   the engine's live distance for the same instruction identity when the
 *   matcher measured one, and falls back to the issued value only when it did
 *   not (DV-06). A live measurement of the *next* maneuver is never printed
 *   against the previous instruction.
 * - **The second maneuver is the matcher's, never a guess.** `then` exists only
 *   when the engine's own ordered maneuver list has a next entry for the same
 *   instruction the card is showing, and only within a mile — a provider's
 *   prose is never parsed into a second instruction.
 * - **Suspended ahead guidance is respected** (OGV-RID-005): while the session
 *   is not moving, or the fix is stale/unavailable, no ahead content is
 *   produced at all — not dimmed, not greyed, absent — and the reason is stated.
 * - **One sentence for the screen reader and the screen** (12 §17): `label` on a
 *   maneuver is the same words the card shows, so assistive output cannot drift
 *   from what a rider reads.
 *
 * It is deliberately a pure function of its inputs. The only thing it cannot be
 * told is *when* it is being asked — and it does not need to be: freshness
 * arrives already derived by the port's injected clock
 * (`deriveSessionNavigation`), which is why a stored `ageMs` never appears here.
 */

import { distanceWords, roadWords } from "./spoken-words";
import { rideSummaryStats, type RideSummaryStat } from "@/application/ride-metrics/ride-summary";
import {
  UNKNOWN_VALUE,
  formatDistance,
  formatDuration,
  isKnownMeasurement,
} from "@/application/planner/measurements";
import type { Coordinate } from "@/domain/ride/types";
import { speedLimitMph, type RouteWarning } from "@/domain/route/types";
import type { SessionInstructionId } from "@/domain/ride-session/ids";
import { TURN_AROUND_METERS, type ProgressFrame } from "@/domain/ride-session/progress";
import type {
  PositionQuality,
  SessionInstruction,
} from "@/domain/ride-session/types";
import type { RecordingSummary } from "@/domain/recording/types";
import { movingAverageSpeedMps, type RecordingTelemetry } from "@/domain/recording/telemetry";
import type { LeanMetricSnapshot } from "@/domain/motion/lean";
import type { RecordingControllerSnapshot } from "./recording-controller";
import { chainage, ringSpanAlong } from "./rejoin-splice";
import type {
  NavigationPosition,
  SessionNavigationState,
} from "@/domain/ride-session/navigation";
import { buildRideMetricStrip, type RideMetricStripModel } from "@/application/ride-metrics/strip";
import { createRiderSettings, type RiderSettings } from "@/application/ride-metrics/rider-settings";
import {
  surfaceAheadAtProgress,
  surfaceWord,
  type SurfaceKind,
  type SurfaceRunSpan,
} from "./surface-ahead";
import type {
  LocationPermissionState,
  RideFocusEnvironmentSnapshot,
} from "./ports/ride-focus-environment";

/** Feet per metre; the at-speed unit under a fifth of a mile. */
const FEET_PER_METER = 3.280839895;

/** Metres per second → miles per hour. */
const MPH_PER_MPS = 2.2369362920544;

/** Under this many feet a maneuver distance reads as an immediate action. */
const IMMEDIATE_MANEUVER_METERS = 25;

/**
 * The farthest apart two maneuvers may be and still share the card ("then"):
 * one mile. Farther than that the second line is permanent clutter, not
 * something to set up for.
 */
export const THEN_ROW_MAX_GAP_METERS = 1_609.344;

/** `6480 → "1 h 48 min"`; unknown stays unknown. Shared with the planner. */
export { UNKNOWN_VALUE };

/**
 * How much of an ahead-guidance frame the surface may show (8 §15, OGV-RID-005).
 * `waiting` is "moving with a usable fix and no maneuver issued yet".
 */
export type GuidanceSuspendReason = "not-moving" | "off-route" | "locating" | "gps-stale" | "gps-unavailable";

/** The next maneuver, already reduced to rider copy (8 §2, §6). */
export interface RideFocusManeuver {
  /** "Turn left", "Bear right", "Continue", "Arrive at your stop". */
  readonly actionText: string;
  /** The road the maneuver is onto/on, or `null` when the session did not say. */
  readonly roadName: string | null;
  readonly roadPreposition: "onto" | "on" | null;
  /** "400 ft" | "1.2 mi" | "Now" — the big number on the card (DV-06: never "in now"). */
  readonly distanceText: string;
  readonly distanceMeters: number;
  readonly glyph:
    | "left"
    | "right"
    | "slight-left"
    | "slight-right"
    | "straight"
    | "uturn"
    | "continue"
    | "arrive"
    | "roundabout"
    | "keep-left"
    | "keep-right";
  /** Present on an arrival that is a stop on the way: the ride goes on after it. */
  readonly atStop?: true;
  /** The provider-stated roundabout exit, or `null`; never a count of our own. */
  readonly exitNumber: number | null;
  /**
   * The maneuver after this one, shown as the card's "then" line. `null` when
   * it is unknown, farther than {@link THEN_ROW_MAX_GAP_METERS}, or when the
   * card is not a maneuver at all.
   */
  readonly then: RideFocusThenManeuver | null;
  /** The whole instruction as one sentence: what the visual card also reads. */
  readonly label: string;
}

/**
 * The second maneuver on the card: enough to say "then bear right onto X" and
 * nothing else. It is display-only (the row is `aria-hidden`) and it carries no
 * distance of its own — the gap only decides whether it is shown.
 */
export interface RideFocusThenManeuver {
  readonly glyph: RideFocusManeuver["glyph"];
  readonly actionText: string;
  readonly roadName: string | null;
  readonly roadPreposition: "onto" | "on" | null;
}

export type RideFocusGuidance =
  | { readonly kind: "maneuver"; readonly maneuver: RideFocusManeuver }
  | {
      readonly kind: "suspended";
      readonly reason: GuidanceSuspendReason;
      readonly text: string;
      /**
       * "220 ft off route" from the engine's own lateral offset, only while the
       * rider is off the line. `null` when the matcher measured nothing: a
       * guessed distance would be worse than none (12 §16).
       */
      readonly offRouteDistanceText: string | null;
    }
  | { readonly kind: "waiting"; readonly text: string };

export interface RideFocusSpeedLimit {
  readonly mph: number;
  /** True when a fresh speed is more than {@link OVER_LIMIT_MPH} over the sign. */
  readonly over: boolean;
}

/**
 * The next change of surface, as one line the card's second row can print
 * (N2). The kind travels beside the words so a surface can pick its swatch
 * without parsing the sentence.
 */
export interface RideFocusSurfaceAhead {
  readonly kind: SurfaceKind;
  /** Metres until it starts, along the line. */
  readonly inMeters: number;
  /** "Gravel in 0.4 mi" | "Pavement in 2.1 mi" | "Unknown surface in 2 mi" | "Surface not known for 1.3 mi". */
  readonly text: string;
}

/** Slack before the speed bubble warns: GPS speed and speedometers disagree. */
export const OVER_LIMIT_MPH = 5;

function speedLimitOf(
  telemetry: RideFocusTelemetryInput | null,
  position: SessionNavigationState["position"],
): RideFocusSpeedLimit | null {
  const kmh = telemetry?.speedLimitKmh ?? null;
  if (kmh === null || !(kmh > 0)) return null;
  const mph = speedLimitMph(kmh);
  const speed = position.quality === "fresh-good" || position.quality === "fresh-poor" ? position.speedMps : null;
  const over = speed !== null && isKnownMeasurement(speed) && speed * MPH_PER_MPS > mph + OVER_LIMIT_MPH;
  return { mph, over };
}

/** Rider-facing names for the three measured surfaces; `unknown` has its own sentence. */
/**
 * Below this the printed distance would round to "0.0 mi", which reads as a
 * measurement the line cannot stand behind. The change is happening now.
 */
const SURFACE_NOW_METERS = 80;

/**
 * The next surface change as one line. The distance comes from the matcher's
 * progress over the runs' own measured length, so it is the same place on the
 * route the progress bar names; with no progress there is no distance, and with
 * no distance there is no line (08 §4: stale or unknown is never current).
 *
 * An unknown stretch says how far off it is, like the others, and once it starts
 * how long it lasts ("Surface not known for 1.3 mi"). The length alone, miles
 * ahead of time, read as the road under the wheels.
 */
function surfaceAheadOf(
  runs: readonly SurfaceRunSpan[] | null | undefined,
  telemetry: RideFocusTelemetryInput | null,
): RideFocusSurfaceAhead | null {
  const change = surfaceAheadAtProgress(runs, telemetry?.routeProgress ?? null);
  if (change === null) return null;
  if (change.kind === "unknown") {
    return {
      kind: change.kind,
      inMeters: change.inMeters,
      text: change.inMeters < SURFACE_NOW_METERS
        ? `Surface not known for ${formatDistance(change.forMeters)}`
        : `Unknown surface in ${formatDistance(change.inMeters)}`,
    };
  }
  const word = surfaceWord(change.kind);
  return {
    kind: change.kind,
    inMeters: change.inMeters,
    text: change.inMeters < SURFACE_NOW_METERS ? `${word} now` : `${word} in ${formatDistance(change.inMeters)}`,
  };
}

/** The four §4 freshness labels, as rider copy plus a tone for the chrome. */
export interface RideFocusPosition {
  readonly quality: PositionQuality;
  readonly qualityLabel: string;
  readonly tone: "good" | "degraded" | "bad";
  readonly hasCoordinate: boolean;
  /** "updated 3 s ago" (fresh) | "last fix 4 min ago" (stale) | `null`. */
  readonly ageText: string | null;
  readonly accuracyText: string | null;
  /** Present only while the fix is fresh — a stale speed is a claim about now. */
  readonly speedText: string | null;
  readonly headingText: string | null;
}

export interface RideFocusWarning {
  readonly id: string;
  readonly severity: "critical" | "caution";
  readonly text: string;
}

export interface RideFocusProgress {
  /** `null` when the progress matcher has not answered (8 §5). */
  readonly fraction: number | null;
  readonly fractionText: string;
  /** "Stop 2 of 3", from the session's own pending objective; else `null`. */
  readonly stopsText: string | null;
}

export interface RideFocusSecondary {
  readonly etaText: string;
  readonly remainingText: string;
  /** The slim ride strip's three parts (DV-10); `null` when unknown. */
  readonly arrivalText: string | null;
  readonly timeLeftText: string | null;
  readonly distanceLeftText: string | null;
  /**
   * The same two measurements as numbers, for a surface that has to *judge* them
   * rather than print them — a stop's added time is a share of the pace left.
   */
  readonly remainingDistanceMeters: number | null;
  readonly remainingDurationSeconds: number | null;
}

export interface RideFocusRecordingHud {
  readonly distanceText: string;
  readonly movingTimeText: string;
  /** The same moving time as a number, for a surface that judges it (the break line). */
  readonly movingSeconds: number;
  readonly elapsedTimeText: string;
  /** The elapsed time as a sentence ("12 minutes 34 seconds"), for the map screen's accessible name. */
  readonly elapsedTimeSpoken: string;
  readonly currentSpeedText: string;
  readonly averageSpeedText: string;
  readonly waitingForFix: boolean;
  readonly saveWarningText: string | null;
  readonly canRetrySave: boolean;
}

/** The ride just done, for the card at its end: "64 mi · 2 h 5 min moving". Null when nothing was measured. */
export function rideDoneText(hud: RideFocusRecordingHud | null): string | null {
  return hud === null || hud.waitingForFix || hud.movingSeconds < 60 ? null : `${hud.distanceText} · ${formatDuration(hud.movingSeconds)} moving`;
}

/** One control's availability, with the reason it is unavailable. */
export interface RideFocusControl {
  readonly enabled: boolean;
  readonly reason: string | null;
}

export interface RideFocusControls {
  readonly pause: RideFocusControl;
  readonly resume: RideFocusControl;
  readonly recenter: RideFocusControl;
  readonly follow: RideFocusControl;
  readonly finish: RideFocusControl;
  readonly discard: RideFocusControl;
  readonly retryLocation: RideFocusControl;
}

export type RideFocusTerminal =
  | {
      readonly reason: "completed";
      readonly title: string;
      readonly text: string;
      /** The ride in numbers (distance, moving time, speeds, climb, stopped); empty for a ride too short to sum up. */
      readonly stats?: readonly RideSummaryStat[];
    }
  | {
      readonly reason: "abandoned";
      readonly title: string;
      readonly text: string;
    };

export interface RideFocusViewModel {
  readonly activity: SessionNavigationState["activity"];
  readonly activityLabel: string;
  /** True while the session is physically moving (8 §1). */
  readonly moving: boolean;
  readonly guidance: RideFocusGuidance;
  readonly position: RideFocusPosition;
  readonly progress: RideFocusProgress;
  readonly secondary: RideFocusSecondary;
  readonly recording: RideFocusRecordingHud | null;
  readonly warnings: readonly RideFocusWarning[];
  readonly controls: RideFocusControls;
  /** Non-`null` only once the ride reached its terminal activity (8 §13). */
  readonly terminal: RideFocusTerminal | null;
  /** The posted limit here, only where OpenStreetMap maps one (NV-04). */
  readonly speedLimit: RideFocusSpeedLimit | null;
  /** The next change of surface, or `null` when it is not measured or not ahead. */
  readonly surfaceAhead: RideFocusSurfaceAhead | null;
  /** The coordinate the map should mark, or `null` when there is none. */
  readonly mapPosition: { readonly coordinate: Coordinate; readonly quality: PositionQuality } | null;
  /** The three-slot instrument strip (RIDE-INSTRUMENT-STRIP §12). */
  readonly metrics: RideMetricStripModel;
  /** The climb so far from the recording's or Free Ride's altitude samples ("820 ft"), or `null` when the device gave none. */
  readonly climbGainText: string | null;
}

/**
 * The maneuver the live engine is measuring toward right now, and the distance
 * it measured on the current match frame. `SessionInstruction.distanceMeters`
 * is the distance *at issue time*; a surface that printed that value as the
 * current distance froze at the leg's first length (8 §6, DV-06). The identity
 * travels with the measurement so a frame that has already moved on to the next
 * maneuver can never be shown against the previous instruction.
 */
export interface LiveManeuverDistance {
  readonly instructionId: SessionInstructionId;
  readonly distanceMeters: number;
}

/**
 * The maneuver after the one the engine is measuring, when the matcher knows
 * both. `afterInstructionId` is the current maneuver's identity, so a "then"
 * line can never be drawn under a card that has already moved on.
 */
export interface FollowingManeuverMeasurement {
  readonly afterInstructionId: SessionInstructionId;
  readonly kind: SessionInstruction["kind"];
  readonly maneuver: SessionInstruction["maneuver"];
  readonly roadName: string | null;
  /** The provider's stated exit for a roundabout; absent when it stated none. */
  readonly exitNumber?: number | null;
  /** The stop it arrives at; absent for the finish and every other maneuver. */
  readonly targetStopId?: SessionInstruction["targetStopId"];
  /** The gap between the two maneuvers along the route, as the matcher measured it. */
  readonly distanceFromCurrentMeters: number;
}

/**
 * Everything the 8.2 engine will answer and this surface must not invent.
 *
 * `null` is the honest value today: the matching engine is a parallel lane, so
 * the surface says "Unavailable" rather than guessing a position along a line.
 */
export interface RideFocusTelemetryInput {
  /** Progress along the route in `0..1`, as the matcher reported it. */
  readonly routeProgress: number | null;
  readonly remainingDistanceMeters: number | null;
  readonly remainingDurationSeconds: number | null;
  readonly etaIso: string | null;
  /** The posted limit where the matcher places the rider (NV-04); absent = unknown. */
  readonly speedLimitKmh?: number | null;
  /** The engine's live distance to the maneuver ahead (see {@link LiveManeuverDistance}). */
  readonly liveManeuver?: LiveManeuverDistance | null;
  /**
   * How far the rider is from the line, as the matcher projected it
   * (`ProgressFrame.distanceFromRouteMeters`). Absent = not measured.
   */
  readonly distanceFromRouteMeters?: number | null;
  /** How far the rider has ridden back along the line (`ProgressFrame.ridingBackMeters`). Absent = not measured. */
  readonly ridingBackMeters?: number | null;
  /** The maneuver after that one and the gap to it (see {@link FollowingManeuverMeasurement}). */
  readonly followingManeuver?: FollowingManeuverMeasurement | null;
}

export type RideFocusTelemetryProvider = (now: string) => RideFocusTelemetryInput | null;

export interface RideFocusViewModelInput {
  readonly navigation: SessionNavigationState;
  readonly environment: RideFocusEnvironmentSnapshot;
  /**
   * The last answer the matcher gave while it held the rider on the line. While
   * the live answer is withheld (off the route, rerouting, a stale fix) the
   * strip keeps showing this distance and arrival instead of "—": a route that
   * exists always has a number left to ride. Absent means nothing was held.
   */
  readonly heldRouteTelemetry?: RideFocusTelemetryInput | null;
  /**
   * Whether this Free Ride offers roads. A recording Free Ride is still a Free
   * Ride; only a plain recording (suggestions off) is named "Recording".
   */
  readonly suggestions?: "on" | "off";
  /** `null` while the engine has no telemetry yet — not an empty answer. */
  readonly telemetry?: RideFocusTelemetryInput | null;
  /** Streamed trace summary; only present when RideSession references a recording. */
  readonly recordingSummary?: RecordingSummary | null;
  /** The filtered telemetry of that trace (RIDE-INSTRUMENT-STRIP §6), for the strip. */
  readonly recordingTelemetry?: RecordingTelemetry | null;
  /** A Free Ride's live telemetry when it is not recording (§6, §11); absent means none. */
  readonly liveTelemetry?: RecordingTelemetry | null;
  /** The same numbers for an unrecorded guided ride: readouts only. */
  readonly guidedTelemetry?: RecordingTelemetry | null;
  /** The page of readouts the strip was swiped to; 0 is the rider's own. */
  readonly readoutPage?: number;
  /** The device-motion beta's lean reading (§ motion.lean); absent means no motion source is wired up. */
  readonly lean?: LeanMetricSnapshot | null;
  readonly recordingStatus?: RecordingControllerSnapshot["status"] | null;
  readonly bufferedRecordingPointCount?: number;
  readonly recordingLibraryCommitted?: boolean;
  readonly recordingSourceDeleted?: boolean;
  /** Query instant used for the live moving timer. */
  readonly now?: string;
  /** `null` when the route line does not resolve, or when there is no route. */
  readonly routeGeometry?: readonly Coordinate[] | null;
  /**
   * Route-level cavesats the ride actually carries (closures, weather, surface
   * confidence). Empty when nothing is known — never a fabricated warning.
   */
  readonly routeWarnings?: readonly RouteWarning[];
  /** Whether the map renderer is up; recenter/follow cannot work without it. */
  readonly mapReady?: boolean;
  /** The rider's stored strip choices; absent means the defaults. */
  readonly riderSettings?: Pick<RiderSettings, "units" | "uiPreferences">;
  /**
   * The followed route's measured surface runs, in metres from its start. Absent
   * or empty means nobody measured the surface: no line is shown, never "paved".
   */
  readonly surfaceRuns?: readonly SurfaceRunSpan[] | null;
}

/** `1234 → "0.8 mi"`; under a fifth of a mile the at-speed unit is feet. */
export function formatManeuverDistance(meters: number): string {
  if (!isKnownMeasurement(meters)) return UNKNOWN_VALUE;
  if (meters < IMMEDIATE_MANEUVER_METERS) return "now";
  const feet = meters * FEET_PER_METER;
  if (feet < 1000) {
    const rounded = Math.max(50, Math.round(feet / 50) * 50);
    return `${rounded} ft`;
  }
  return formatDistance(meters);
}

/** `8.3 → "19 mph"`; an unknown speed is unknown, never `0`. */
export function formatSpeed(mps: number | null): string | null {
  if (mps === null || !isKnownMeasurement(mps)) return null;
  return `${Math.round(mps * MPH_PER_MPS)} mph`;
}

/** `[N, NE, E, SE, S, SW, W, NW]`, the 8-way reading of a reported heading. */
const COMPASS_POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;

/** `212 → "SW"`; a heading the fix did not report is absent, not "N". */
export function formatHeading(degrees: number | null): string | null {
  if (degrees === null || !Number.isFinite(degrees)) return null;
  const normalized = ((degrees % 360) + 360) % 360;
  const index = Math.round(normalized / 45) % COMPASS_POINTS.length;
  return COMPASS_POINTS[index] ?? null;
}

/** `8300 → "8 s"`, `212000 → "3 min"`; unknown stays unknown. */
export function formatAge(ageMs: number | null): string | null {
  if (ageMs === null || !isKnownMeasurement(ageMs)) return null;
  const seconds = Math.round(ageMs / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return formatDuration(minutes * 60);
}

/** `12.4 → "±12 m"`; an unreported accuracy is absent, not a good one. */
function formatAccuracy(meters: number | null): string | null {
  if (meters === null || !isKnownMeasurement(meters)) return null;
  return `±${Math.round(meters)} m`;
}

/** `"   "` is not a road name. */
function roadNameOf(instruction: { readonly roadName: string | null; readonly kind?: string }): string | null {
  // An arrival's name is the place, said in the action itself: "Arrive at Wawa".
  if (instruction.kind === "arrive") return null;
  const name = instruction.roadName?.trim() ?? "";
  return name.length === 0 ? null : name;
}

/** The fields a rider sentence is built from, shared by the card and its "then" line. */
type ManeuverFacts = Pick<SessionInstruction, "kind" | "maneuver" | "exitNumber" | "targetStopId"> & { readonly roadName?: string | null };

const MANEUVER_ACTION: Readonly<
  Record<NonNullable<SessionInstruction["maneuver"]>, string>
> = {
  left: "Turn left",
  right: "Turn right",
  "slight-left": "Bear left",
  "slight-right": "Bear right",
  straight: "Keep straight",
  uturn: "Make a U-turn",
};

/** `1 → "1st"`, `2 → "2nd"`, `11 → "11th"`, `22 → "22nd"`. */
function ordinal(value: number): string {
  const tens = value % 100;
  if (tens >= 11 && tens <= 13) return `${value}th`;
  switch (value % 10) {
    case 1:
      return `${value}st`;
    case 2:
      return `${value}nd`;
    case 3:
      return `${value}rd`;
    default:
      return `${value}th`;
  }
}

/**
 * The rider sentence for one issued maneuver (8 §6: the domain states the
 * maneuver, the surface owns the sentence — VNX-007). A `turn` always names its
 * direction; a `continue` is the arrow straight up, in words; a roundabout names an exit only
 * when the provider stated the number.
 */
function maneuverCopy(
  instruction: ManeuverFacts,
): { actionText: string; roadPreposition: "onto" | "on" | null } {
  switch (instruction.kind) {
    case "arrive":
      return {
        actionText:
          instruction.targetStopId === null ? "Arrive at your destination" : `Arrive at ${instruction.roadName?.trim() || "your stop"}`,
        roadPreposition: null,
      };
    case "continue":
      return { actionText: "Go straight", roadPreposition: "onto" };
    case "roundabout": {
      const exit = instruction.exitNumber;
      const known = typeof exit === "number" && Number.isInteger(exit) && exit >= 1;
      return {
        actionText: known ? `Take the ${ordinal(exit)} exit` : "Enter the roundabout",
        roadPreposition: "onto",
      };
    }
    case "keep-left":
      return { actionText: "Keep left", roadPreposition: "onto" };
    case "keep-right":
      return { actionText: "Keep right", roadPreposition: "onto" };
    case "turn": {
      const action =
        instruction.maneuver === null
          ? "Turn"
          // With no road named it is the ride's own line doubling back: what it does, never an order to turn round there.
          : instruction.maneuver === "uturn" && !instruction.roadName?.trim() ? "The route turns back" : MANEUVER_ACTION[instruction.maneuver] ?? "Turn";
      return { actionText: action, roadPreposition: "onto" };
    }
  }
}

/** The one glyph the card draws for a maneuver fact set. */
export function glyphOf(
  instruction: Pick<SessionInstruction, "kind" | "maneuver">,
): RideFocusManeuver["glyph"] {
  switch (instruction.kind) {
    case "arrive":
      return "arrive";
    case "continue":
      return "continue";
    case "roundabout":
      return "roundabout";
    case "keep-left":
      return "keep-left";
    case "keep-right":
      return "keep-right";
    case "turn":
      return instruction.maneuver ?? "straight";
  }
}

/**
 * The engine's following maneuver for this frame, or `null` when the matcher
 * knows no second maneuver. Like {@link liveManeuverOf} it reports the engine's
 * own answer only: the gap is the matcher's pair distance, never a subtraction
 * performed from instruction issue-time values.
 */
export function followingManeuverOf(
  frame: ProgressFrame | null | undefined,
): FollowingManeuverMeasurement | null {
  const current = frame?.nextManeuver ?? null;
  const following = frame?.followingManeuver ?? null;
  const gap = frame?.distanceToFollowingManeuverMeters ?? null;
  if (current === null || following === null || gap === null) return null;
  if (!isKnownMeasurement(gap)) return null;
  return {
    afterInstructionId: current.instructionId,
    kind: following.kind,
    maneuver: following.maneuver,
    roadName: following.roadName,
    ...(following.exitNumber === undefined || following.exitNumber === null
      ? {}
      : { exitNumber: following.exitNumber }),
    ...(following.targetStopId === null ? {} : { targetStopId: following.targetStopId }),
    distanceFromCurrentMeters: gap,
  };
}

/**
 * The "then" line, only when the second maneuver belongs to *this* card and is
 * close enough to set up for. Anything else — a stale identity, an unmeasured
 * gap, a maneuver more than a mile on — is `null`, because a permanent second
 * instruction is clutter, not guidance.
 */
function thenOf(
  instruction: SessionInstruction,
  telemetry: RideFocusTelemetryInput | null,
): RideFocusThenManeuver | null {
  const following = telemetry?.followingManeuver ?? null;
  if (following === null) return null;
  if (following.afterInstructionId !== instruction.instructionId) return null;
  if (!isKnownMeasurement(following.distanceFromCurrentMeters)) return null;
  if (following.distanceFromCurrentMeters > THEN_ROW_MAX_GAP_METERS) return null;
  const facts: ManeuverFacts = {
    kind: following.kind,
    maneuver: following.maneuver,
    exitNumber: following.exitNumber,
    targetStopId: following.targetStopId ?? null,
    roadName: following.roadName,
  };
  const copy = maneuverCopy(facts);
  const roadName = roadNameOf(following);
  // Straight on along the road the first line already names is not a second thing to do.
  if (["straight", "continue"].includes(glyphOf(facts)) && roadName !== null && roadName === roadNameOf(instruction)) return null;
  return {
    glyph: glyphOf(facts),
    actionText: copy.actionText,
    roadName,
    roadPreposition: roadName === null ? null : copy.roadPreposition,
  };
}

/**
 * The engine's live measurement of the maneuver ahead, or `null` when the
 * matcher has no maneuver or no usable distance. The value is the engine's own
 * answer for this frame: it is never derived from the instruction's issue-time
 * distance here.
 */
export function liveManeuverOf(
  frame: ProgressFrame | null | undefined,
): LiveManeuverDistance | null {
  const maneuver = frame?.nextManeuver ?? null;
  const distanceMeters = frame?.distanceToManeuverMeters ?? null;
  if (maneuver === null || distanceMeters === null) return null;
  if (!isKnownMeasurement(distanceMeters)) return null;
  return { instructionId: maneuver.instructionId, distanceMeters };
}

/** What comes straight after a turn, when there is no time to say it then. */
export type SpokenNext = Pick<SessionInstruction, "kind" | "maneuver" | "exitNumber" | "targetStopId" | "roadName">;

/** "turn right onto Hill Road", "arrive at Wawa": the action and its road, to go inside a sentence. */
function actionWords(facts: ManeuverFacts): string {
  const copy = maneuverCopy(facts);
  const roadName = roadNameOf({ kind: facts.kind, roadName: facts.roadName ?? null });
  const action = copy.actionText.charAt(0).toLowerCase() + copy.actionText.slice(1);
  return `${action}${roadName === null ? "" : ` ${copy.roadPreposition ?? "on"} ${roadWords(roadName)}`}`;
}

/**
 * The spoken form of an issued maneuver, as one sentence a rider hears in a
 * helmet ("In half a mile, turn left onto Route 23, then turn right onto Hill
 * Road. Use the left lane."). Distances and road numbers are said the way a
 * person says them. `distanceMeters` is the live distance when the caller
 * measured one; it defaults to the distance the instruction was issued at.
 */
export function spokenManeuver(
  instruction: SessionInstruction & { readonly lanes?: string; readonly next?: SpokenNext },
  distanceMeters: number = instruction.distanceMeters,
): string {
  const known = isKnownMeasurement(distanceMeters);
  const now = known && distanceMeters < IMMEDIATE_MANEUVER_METERS;
  const action = actionWords(instruction);
  const capital = action.charAt(0).toUpperCase() + action.slice(1);
  const next = instruction.next === undefined ? "" : `, then ${actionWords(instruction.next)}`;
  if (now || !known) return `${capital}${now && next === "" ? " now" : ""}${next}.`;
  return `In ${distanceWords(distanceMeters)}, ${action}${next}.${instruction.lanes === undefined ? "" : ` ${instruction.lanes}.`}`;
}

function maneuverOf(
  instruction: SessionInstruction,
  liveDistanceMeters: number | null,
  telemetry: RideFocusTelemetryInput | null,
): RideFocusManeuver {
  const copy = maneuverCopy(instruction);
  const roadName = roadNameOf(instruction);
  const distanceMeters = liveDistanceMeters ?? instruction.distanceMeters;
  const formatted = formatManeuverDistance(distanceMeters);
  const immediate = formatted === "now";
  const distanceText = immediate ? "Now" : formatted;
  const road = roadName === null ? "" : ` ${copy.roadPreposition ?? "on"} ${roadName}`;
  const distance = immediate ? " now" : formatted === UNKNOWN_VALUE ? "" : ` in ${formatted}`;
  const exitNumber =
    instruction.kind === "roundabout" && typeof instruction.exitNumber === "number"
      ? instruction.exitNumber
      : null;
  return {
    actionText: copy.actionText,
    roadName,
    roadPreposition: roadName === null ? null : copy.roadPreposition,
    distanceText,
    distanceMeters,
    glyph: glyphOf(instruction),
    ...(instruction.kind === "arrive" && instruction.targetStopId !== null ? { atStop: true as const } : {}),
    exitNumber,
    then: thenOf(instruction, telemetry),
    label: `${copy.actionText}${road}${distance}`,
  };
}

/**
 * The live distance only when the engine measured *this* instruction; a frame
 * that has already advanced to the next maneuver says nothing about this one.
 */
function liveDistanceFor(
  instruction: SessionInstruction,
  telemetry: RideFocusTelemetryInput | null,
): number | null {
  const live = telemetry?.liveManeuver ?? null;
  if (live === null || live.instructionId !== instruction.instructionId) return null;
  return isKnownMeasurement(live.distanceMeters) ? live.distanceMeters : null;
}

function timerText(seconds: number): string {
  const value = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const remainder = value % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${minutes}:${String(remainder).padStart(2, "0")}`;
}

/**
 * `1872 → "31 minutes 12 seconds"`: the recording's elapsed time the way it is
 * spoken, because the map screen's dot and figures are read aloud too.
 */
function durationWords(seconds: number): string {
  const value = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const remainder = value % 60;
  const part = (count: number, unit: string): string => `${count} ${unit}${count === 1 ? "" : "s"}`;
  const parts: string[] = [];
  if (hours > 0) parts.push(part(hours, "hour"));
  if (minutes > 0) parts.push(part(minutes, "minute"));
  if (remainder > 0 || parts.length === 0) parts.push(part(remainder, "second"));
  return parts.join(" ");
}

function recordingOf(
  navigation: SessionNavigationState,
  position: RideFocusPosition,
  summary: RecordingSummary | null,
  recordingStatus: RecordingControllerSnapshot["status"] | null,
  bufferedPointCount: number,
  libraryCommitted: boolean,
  sourceDeleted: boolean,
  telemetry: RecordingTelemetry | null,
): RideFocusRecordingHud | null {
  if (navigation.recordingId === null) return null;
  // RM-02: once the ride ended with the recording in My rides, the terminal
  // "Recorded ride saved" is the whole story; session cleanup is not the rider's.
  const saveWarningText = libraryCommitted && navigation.activity === "completed"
    ? null
    : libraryCommitted
    ? sourceDeleted
      ? "Saved to your Library. The ride is still finishing its recovery; use Finish ride to retry."
      : "Saved to your Library. The source trace still needs cleanup; use Finish ride to retry."
    : recordingStatus === "storage-full"
    ? `Device storage is full. ${bufferedPointCount} GPS ${bufferedPointCount === 1 ? "point is" : "points are"} waiting to be saved. Free space, then retry.`
    : recordingStatus === "storage-failed"
      ? "The latest GPS points could not be saved. They remain in a bounded buffer on this device. Retry saving before you leave."
      : recordingStatus === "corrupt"
        ? "This recording has an unreadable section. Its readable points remain stored, but it cannot be resumed or saved as a complete ride. You can discard it."
        : null;
  const canRetrySave = recordingStatus === "storage-full" || recordingStatus === "storage-failed";
  const waitingForFix = summary === null || summary.pointCount === 0;
  if (waitingForFix || summary === null) {
    return {
      distanceText: UNKNOWN_VALUE,
      movingTimeText: "0:00",
      movingSeconds: 0,
      elapsedTimeText: "0:00",
      elapsedTimeSpoken: "0 seconds",
      currentSpeedText: position.speedText ?? "—",
      averageSpeedText: "—",
      waitingForFix: true,
      saveWarningText,
      canRetrySave,
    };
  }
  // Distance, moving time and average all come from the filtered telemetry
  // when the session has it: the raw trace includes a GPS jump as distance, and
  // a simulated 51-mile teleport once read "Average 249 mph" in the ride menu.
  // The telemetry drops impossible jumps and poor fixes, so the three numbers
  // agree with each other and with what the strip shows.
  const filtered = telemetry !== null && (telemetry.movingMs > 0 || telemetry.acceptedDistanceMeters > 0)
    ? telemetry
    : null;
  const movingSeconds = filtered === null ? summary.movingSeconds : Math.floor(filtered.movingMs / 1_000);
  const distanceMeters = filtered === null ? summary.distanceMeters : filtered.acceptedDistanceMeters;
  const averageMps = filtered === null
    ? movingSeconds === 0 ? null : distanceMeters / movingSeconds
    : movingAverageSpeedMps(filtered);
  return {
    distanceText: formatDistance(distanceMeters),
    movingTimeText: timerText(movingSeconds),
    movingSeconds,
    elapsedTimeText: timerText(summary.elapsedSeconds),
    elapsedTimeSpoken: durationWords(summary.elapsedSeconds),
    currentSpeedText: position.speedText ?? "—",
    averageSpeedText: averageMps === null ? "—" : (formatSpeed(averageMps) ?? "—"),
    waitingForFix: false,
    saveWarningText,
    canRetrySave,
  };
}

/**
 * The §4 freshness frame. `presentable` is the port's own decision — a stale fix
 * arrives here with `speedMps`/`headingDegrees` already `null`, so nothing in
 * this function has to re-derive or remember the rule.
 */
function positionOf(position: NavigationPosition): RideFocusPosition {
  const age = formatAge(position.ageMs);
  const label: Readonly<Record<PositionQuality, string>> = {
    "fresh-good": "Good GPS fix",
    "fresh-poor": "Weak GPS fix",
    stale: "Stale GPS",
    unavailable: "No GPS fix",
  };
  const tone: Readonly<Record<PositionQuality, "good" | "degraded" | "bad">> = {
    "fresh-good": "good",
    "fresh-poor": "degraded",
    stale: "bad",
    unavailable: "bad",
  };
  const ageText =
    age === null
      ? null
      : position.quality === "stale"
        ? `last fix ${age} ago`
        : `updated ${age} ago`;
  return {
    quality: position.quality,
    qualityLabel: position.observedAt === null ? "Finding GPS" : label[position.quality],
    tone: tone[position.quality],
    hasCoordinate: position.coordinate !== null,
    ageText,
    accuracyText: formatAccuracy(position.accuracyMeters),
    speedText: formatSpeed(position.speedMps),
    headingText: formatHeading(position.headingDegrees),
  };
}

/**
 * "220 ft off route" from the matcher's own lateral offset, in the same
 * feet/mile rule as the maneuver card. Below the immediate-action threshold
 * the card's word is "now", which describes a maneuver, not a distance, so the
 * line is simply absent rather than reworded into a claim.
 */
function offRouteDistanceTextOf(telemetry: RideFocusTelemetryInput | null): string | null {
  const meters = telemetry?.distanceFromRouteMeters ?? null;
  if (meters === null || !isKnownMeasurement(meters) || meters <= 0) return null;
  const formatted = formatManeuverDistance(meters);
  if (formatted === "now" || formatted === UNKNOWN_VALUE) return null;
  return `${formatted} off route`;
}

/** As far from the line as a rider on its road can measure. */
const STILL_ON_THE_LINE_METERS = 35;
const TURN_AROUND: RideFocusManeuver = {
  actionText: "You're riding back the way you came",
  roadName: null,
  roadPreposition: null,
  distanceText: "Turn around",
  distanceMeters: 0,
  glyph: "uturn",
  exitNumber: null,
  then: null,
  label: "Turn around. You're riding back the way you came",
};

function guidanceOf(
  navigation: SessionNavigationState,
  telemetry: RideFocusTelemetryInput | null,
  suggestions: "on" | "off" = "off",
): RideFocusGuidance {
  // On the line but riding it backwards: the next turn is behind them, and so
  // is every distance to it. Off the line for good, the way back to it leads.
  if (
    navigation.activity === "guided" && navigation.position.speedMps !== null &&
    (telemetry?.ridingBackMeters ?? 0) >= TURN_AROUND_METERS && navigation.offRouteState !== "rejoining"
    && (telemetry?.distanceFromRouteMeters ?? 0) <= STILL_ON_THE_LINE_METERS
  ) {
    return { kind: "maneuver", maneuver: TURN_AROUND };
  }
  if (navigation.aheadGuidanceSuspended) {
    // Name the real cause (UX rework phase 6): a rider who is moving but off
    // the line must not be told the ride is stopped.
    const onRouteActivity = navigation.activity === "guided" || navigation.activity === "track";
    // A pause switches the GPS off on purpose, so its aging fix is not a fault:
    // the card keeps saying "Ride paused", with Resume on it.
    const reason: GuidanceSuspendReason =
      navigation.activity === "paused"
        ? "not-moving"
        : navigation.position.quality === "stale"
          ? "gps-stale"
          : navigation.position.quality === "unavailable"
            ? "gps-unavailable"
            : onRouteActivity && (navigation.offRouteState === "off-route" || navigation.offRouteState === "rejoining")
              ? "off-route"
              : onRouteActivity
                // Uncertain, or a fresh route not yet matched (a reroute just landed).
                ? "locating"
                : "not-moving";
    // Stopped (not paused) with a maneuver already issued: the card shows that
    // maneuver, with its live distance, instead of an empty "Ride paused".
    if (reason === "not-moving" && navigation.activity !== "paused" && navigation.instruction !== null) {
      return {
        kind: "maneuver",
        maneuver: maneuverOf(navigation.instruction, liveDistanceFor(navigation.instruction, telemetry), telemetry),
      };
    }
    // One short line a glance can take (DV-10); the sheet has the detail.
    const text: Readonly<Record<GuidanceSuspendReason, string>> = {
      "not-moving": "Ride paused",
      "off-route": "Off the route",
      locating: "Finding you on the route…",
      "gps-stale": "Waiting for a GPS fix…",
      "gps-unavailable": "No GPS fix yet. Looking…",
    };
    return {
      kind: "suspended",
      reason,
      text: text[reason],
      offRouteDistanceText: reason === "off-route" ? offRouteDistanceTextOf(telemetry) : null,
    };
  }
  const instruction = navigation.instruction;
  if (instruction === null) {
    // A Free Ride or a recording has no route to follow: name the ride instead.
    const onRoute = navigation.activity === "guided" || navigation.activity === "track";
    return { kind: "waiting", text: onRoute ? "Follow the route" : activityLabelOf(navigation, suggestions) };
  }
  return {
    kind: "maneuver",
    maneuver: maneuverOf(instruction, liveDistanceFor(instruction, telemetry), telemetry),
  };
}

function progressOf(
  navigation: SessionNavigationState,
  telemetry: RideFocusTelemetryInput | null,
): RideFocusProgress {
  const completed = navigation.completedStopIds.length;
  const total = completed + navigation.remainingStopIds.length;
  const stopsText = total === 0 ? null : `Stop ${completed} of ${total}`;
  const fraction = telemetry?.routeProgress ?? null;
  if (fraction === null || !Number.isFinite(fraction)) {
    return {
      fraction: null,
      // 8 §5: progress matching is the engine's; without its answer the honest
      // label is the stop objective that *is* known, and no bar is drawn.
      fractionText: stopsText === null ? "Route progress unavailable" : stopsText,
      stopsText,
    };
  }
  const clamped = Math.min(1, Math.max(0, fraction));
  return {
    fraction: clamped,
    fractionText: `${Math.round(clamped * 100)}% along the route`,
    stopsText,
  };
}

/** `"14:20"`, or `null` for an instant that does not parse. */
function formatClockTime(iso: string): string | null {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function secondaryOf(telemetry: RideFocusTelemetryInput | null): RideFocusSecondary {
  if (telemetry === null) {
    return {
      etaText: UNKNOWN_VALUE,
      remainingText: UNKNOWN_VALUE,
      arrivalText: null,
      timeLeftText: null,
      distanceLeftText: null,
      remainingDistanceMeters: null,
      remainingDurationSeconds: null,
    };
  }
  const eta = telemetry.etaIso === null ? null : formatClockTime(telemetry.etaIso);
  const distance =
    telemetry.remainingDistanceMeters === null
      ? null
      : formatDistance(telemetry.remainingDistanceMeters);
  const duration =
    telemetry.remainingDurationSeconds === null
      ? null
      : formatDuration(telemetry.remainingDurationSeconds);
  const remaining =
    distance === null && duration === null
      ? null
      : [distance, duration].filter((part): part is string => part !== null).join(" · ");
  return {
    etaText: eta ?? UNKNOWN_VALUE,
    remainingText: remaining ?? UNKNOWN_VALUE,
    arrivalText: eta,
    timeLeftText: duration,
    distanceLeftText: distance,
    remainingDistanceMeters: telemetry.remainingDistanceMeters,
    remainingDurationSeconds: telemetry.remainingDurationSeconds,
  };
}

/** The §24 conditions this surface can honestly attest to. */
function warningsOf(
  environment: RideFocusEnvironmentSnapshot,
  routeWarnings: readonly RouteWarning[],
  position: RideFocusPosition,
  ended: boolean,
  paused: boolean,
): readonly RideFocusWarning[] {
  // RM-01: a finished ride has no GPS, screen or voice to warn about; "the
  // ride continues" under "Ride finished" contradicts it.
  if (ended) return [];
  const warnings: RideFocusWarning[] = [];
  // The pause itself stopped the GPS, so an old fix is expected, not weak signal.
  if (!paused && position.quality === "unavailable") {
    warnings.push({
      id: "gps-unavailable",
      severity: "critical",
      text: "No GPS fix. Progress and ahead guidance are paused.",
    });
  } else if (!paused && position.quality === "stale" && position.hasCoordinate) {
    warnings.push({
      id: "gps-stale",
      severity: "caution",
      text: `Weak GPS signal (${position.ageText ?? "no recent fix"}). Speed, heading and route estimates are paused.`,
    });
  }
  if (environment.locationPermission === "denied") {
    warnings.push({
      id: "location-denied",
      severity: "critical",
      text: "Location is blocked, so there is no position. You can retry, finish the ride, or discard it.",
    });
  }
  if (environment.wakeLock === "failed" || environment.wakeLock === "unsupported") {
    warnings.push({
      id: "wake-lock",
      severity: "caution",
      text:
        environment.wakeLock === "unsupported"
          ? "This browser can't keep the screen awake. The ride continues — keep the screen on."
          : "The screen couldn't be kept awake. The ride continues — keep the screen on.",
    });
  }
  if (environment.speech === "failed") {
    warnings.push({
      id: "speech",
      severity: "caution",
      text: "Voice announcements failed. The ride continues; guidance stays on screen.",
    });
  }
  for (const warning of routeWarnings) {
    // `info` is deliberately not at-speed content: 8 §24 asks for concise
    // critical conditions, and a ride that shouts every note shouts nothing.
    if (warning.severity === "info") continue;
    warnings.push({
      id: `route:${warning.id}`,
      severity: warning.severity === "blocking" ? "critical" : "caution",
      text: warning.message,
    });
  }
  return warnings;
}

/** The reasons the map-bound controls are unavailable, as one source of truth. */
function mapControlReasons(
  position: RideFocusPosition,
  mapReady: boolean,
): string | null {
  if (!mapReady) return "The map isn't loaded yet.";
  if (!position.hasCoordinate) return "There is no position to center on yet.";
  return null;
}

const AVAILABLE: RideFocusControl = { enabled: true, reason: null };

function control(enabled: boolean, reason: string | null): RideFocusControl {
  return enabled ? AVAILABLE : { enabled: false, reason };
}

function controlsOf(
  navigation: SessionNavigationState,
  environment: RideFocusEnvironmentSnapshot,
  position: RideFocusPosition,
  mapReady: boolean,
  recordingStatus: RecordingControllerSnapshot["status"] | null,
  libraryCommitted: boolean,
  sourceDeleted: boolean,
): RideFocusControls {
  const ended = navigation.activity === "completed";
  const moving = navigation.activity !== "paused" && !ended;
  const mapReason = mapControlReasons(position, mapReady);
  const permissionSupported = environment.locationPermission !== "unsupported";
  return {
    pause: control(moving, ended ? "The ride has ended." : "The ride is already paused."),
    resume: control(
      navigation.activity === "paused" &&
        recordingStatus !== "corrupt" &&
        recordingStatus !== "sealed" &&
        !libraryCommitted,
      recordingStatus === "corrupt"
        ? "This recording has an unreadable section and cannot resume. You can discard it."
        : recordingStatus === "sealed" || libraryCommitted
          ? "This recording is sealed. Finish saving it or discard it; it cannot resume."
        : ended ? "The ride has ended." : "The ride is already moving.",
    ),
    recenter: control(mapReason === null, mapReason),
    follow: control(mapReason === null, mapReason),
    finish: control(
      !ended && recordingStatus !== "corrupt",
      recordingStatus === "corrupt"
        ? "This recording has an unreadable section and cannot be saved as a complete ride."
        : "The ride has already ended.",
    ),
    discard: control(
      !ended && !libraryCommitted,
      libraryCommitted
        ? sourceDeleted
          ? "This recorded ride is saved in your Library and its source trace was removed."
          : "This recorded ride is already saved in your Library; Finish retries source cleanup."
        : "The ride has already ended.",
    ),
    retryLocation: control(
      permissionSupported,
      "This browser has no location support.",
    ),
  };
}

/** The climb so far, in the rider's units; `null` until a fix carried an altitude. */
function climbGainOf(telemetry: RecordingTelemetry | null, units: "imperial" | "metric"): string | null {
  if (telemetry === null || telemetry.elevation.sampleCount === 0) return null;
  const meters = telemetry.elevation.gainMeters;
  return units === "metric" ? `${Math.round(meters)} m` : `${Math.round(meters * FEET_PER_METER)} ft`;
}

const ACTIVITY_LABEL: Readonly<Record<SessionNavigationState["activity"], string>> = {
  guided: "Guided ride",
  free: "Free ride",
  track: "Following a track",
  paused: "Paused",
  completed: "Ride ended",
};

/**
 * The ride's mode in a word. Recording has its own indicator, so a recorded
 * guided ride still reads "Guided ride" and a recording Free Ride "Free ride";
 * only the plain Record mode (a Free Ride with suggestions off) is "Recording".
 */
function activityLabelOf(navigation: SessionNavigationState, suggestions: "on" | "off" = "off"): string {
  if (navigation.activity === "paused") return ACTIVITY_LABEL.paused;
  if (navigation.recordingId === null) return ACTIVITY_LABEL[navigation.activity];
  if (navigation.activity === "completed") return "Recorded ride";
  if (navigation.activity === "free" && suggestions === "off") return "Recording";
  return ACTIVITY_LABEL[navigation.activity];
}

function terminalOf(
  navigation: SessionNavigationState,
  recordingStatus: RecordingControllerSnapshot["status"] | null,
): RideFocusTerminal | null {
  if (navigation.activity !== "completed") return null;
  if (navigation.recordingId !== null) {
    return navigation.endReason === "abandoned"
      ? { reason: "abandoned", title: "Recording discarded", text: "The recording was discarded and removed." }
      : { reason: "completed", title: "Recorded ride saved", text: "Your recorded ride is in your Library." };
  }
  if (recordingStatus === "discarded") {
    return { reason: "abandoned", title: "Recording discarded", text: "The recording was discarded and removed." };
  }
  return navigation.endReason === "abandoned"
    ? {
        reason: "abandoned",
        title: "Ride discarded",
        text: "The ride was discarded. The route is still in the planner.",
      }
    : {
        reason: "completed",
        title: "Ride finished",
        text: "The ride is finished. The route is still in the planner.",
      };
}

/** A finished ride carries its numbers; a discarded one does not. */
function withSummary(
  terminal: RideFocusTerminal | null,
  telemetry: RecordingTelemetry | null,
  units: "imperial" | "metric",
  recordingSummary: RecordingSummary | null,
): RideFocusTerminal | null {
  if (terminal === null || terminal.reason !== "completed") return terminal;
  const stats = rideSummaryStats(telemetry, units, recordingSummary);
  return stats.length === 0 ? terminal : { ...terminal, stats };
}

/**
 * The last on-route distance and time left, carried through a stretch with no
 * live answer. Progress stays unknown (the rider is not on the line), but the
 * arrival moves with the clock: it is `now` plus the time that was left.
 */
function heldAnswer(
  base: RideFocusTelemetryInput,
  held: RideFocusTelemetryInput,
  now: string,
): RideFocusTelemetryInput {
  const nowMs = Date.parse(now);
  const etaIso =
    held.remainingDurationSeconds !== null && Number.isFinite(nowMs)
      ? new Date(nowMs + held.remainingDurationSeconds * 1000).toISOString()
      : held.etaIso;
  return {
    ...base,
    routeProgress: null,
    remainingDistanceMeters: held.remainingDistanceMeters,
    remainingDurationSeconds: held.remainingDurationSeconds,
    etaIso,
  };
}

/** Projects one navigation frame into the whole rider-facing surface. */
export function buildRideFocusViewModel(
  input: RideFocusViewModelInput,
): RideFocusViewModel {
  const { navigation, environment } = input;
  const telemetry = input.telemetry ?? null;
  const position = positionOf(navigation.position);
  // A rider the matcher has not placed on the line yet has no honest
  // "miles left": its projection can land anywhere, even on the finish.
  const unplaced = navigation.offRouteState === "uncertain" && navigation.aheadGuidanceSuspended;
  const currentTelemetry =
    position.quality === "stale" || position.quality === "unavailable" || unplaced ? null : telemetry;
  /**
   * Miles and minutes left are the matcher's projection of the rider onto the
   * line. Off the line that projection is the nearest point on it, which on a
   * loop can be the closing miles: the strip then read "0.0 mi / 0 min" while
   * the rider was still 900 ft off the route with the ride nowhere near done.
   * So the numbers a projection feeds are withheld (`—`) until the matcher
   * holds the rider on the line again; what it did measure — the offset — stays.
   */
  const now = input.now ?? new Date().toISOString();
  const liveAnswer =
    currentTelemetry === null ||
    navigation.offRouteState === null ||
    navigation.offRouteState === "on-route"
      ? currentTelemetry
      : {
          ...currentTelemetry,
          routeProgress: null,
          remainingDistanceMeters: null,
          remainingDurationSeconds: null,
          etaIso: null,
        };
  const held = input.heldRouteTelemetry ?? null;
  const routeAnswer =
    held !== null &&
    navigation.plan.route !== null &&
    held.remainingDistanceMeters !== null &&
    (liveAnswer === null || liveAnswer.remainingDistanceMeters === null)
      ? heldAnswer(liveAnswer ?? held, held, now)
      : liveAnswer;
  const mapReady = input.mapReady ?? true;
  const speedLimit = navigation.activity === "guided" ? speedLimitOf(currentTelemetry, navigation.position) : null;
  return {
    activity: navigation.activity,
    activityLabel: activityLabelOf(navigation, input.suggestions),
    moving: navigation.activity === "guided" || navigation.activity === "free" || navigation.activity === "track",
    guidance: guidanceOf(navigation, currentTelemetry, input.suggestions),
    position,
    progress: progressOf(navigation, routeAnswer),
    secondary: secondaryOf(routeAnswer),
    recording: recordingOf(
      navigation,
      position,
      input.recordingSummary ?? null,
      input.recordingStatus ?? null,
      input.bufferedRecordingPointCount ?? 0,
      input.recordingLibraryCommitted ?? false,
      input.recordingSourceDeleted ?? false,
      input.recordingTelemetry ?? null,
    ),
    warnings: warningsOf(environment, input.routeWarnings ?? [], position, navigation.activity === "completed", navigation.activity === "paused"),
    controls: controlsOf(
      navigation,
      environment,
      position,
      mapReady,
      input.recordingStatus ?? null,
      input.recordingLibraryCommitted ?? false,
      input.recordingSourceDeleted ?? false,
    ),
    terminal: withSummary(
      terminalOf(navigation, input.recordingStatus ?? null),
      input.recordingTelemetry ?? input.liveTelemetry ?? null,
      input.riderSettings?.units ?? "imperial",
      input.recordingSummary ?? null,
    ),
    speedLimit,
    surfaceAhead: surfaceAheadOf(input.surfaceRuns, routeAnswer),
    mapPosition:
      navigation.position.coordinate === null
        ? null
        : {
            coordinate: navigation.position.coordinate,
            quality: navigation.position.quality,
          },
    metrics: buildRideMetricStrip({
      navigation,
      telemetry: routeAnswer,
      recordingSummary: input.recordingSummary ?? null,
      recordingTelemetry: input.recordingTelemetry ?? null,
      liveTelemetry: input.liveTelemetry ?? input.guidedTelemetry ?? null,
      page: input.readoutPage ?? 0,
      lean: input.lean ?? null,
      settings: input.riderSettings ?? createRiderSettings(),
      nowMs: Date.parse(now),
      overLimit: speedLimit?.over === true,
    }),
    climbGainText: climbGainOf(
      input.recordingTelemetry ?? input.liveTelemetry ?? null,
      input.riderSettings?.units ?? "imperial",
    ),
  };
}

/** Exported for the surface's own status line (12 §17) without new wording. */
export function permissionLabel(state: LocationPermissionState): string {
  switch (state) {
    case "granted":
      return "Location allowed";
    case "denied":
      return "Location blocked";
    case "prompt":
      return "Location not decided";
    case "unsupported":
      return "Location unsupported";
    case "unknown":
      return "Location state unknown";
  }
}

/**
 * RM-6: should a new rider report reroute the ride in progress? Yes when one
 * of the newly reported spots touches the planned line still ahead of the
 * rider. Spots behind the rider, or off the line, change only the next plan.
 */
export function reportBlocksLineAhead(
  newRings: readonly (readonly Coordinate[])[],
  line: readonly Coordinate[],
  alongMeters: number,
): boolean {
  if (newRings.length === 0 || line.length < 2 || !Number.isFinite(alongMeters)) return false;
  const chain = chainage(line);
  return newRings.some((ring) => ringSpanAlong(line, chain, ring, Math.max(0, alongMeters)) !== null);
}
