/**
 * The planner view model (04-PLANNER-AND-WORKSPACE-UX §8–§11, §21, §29).
 *
 * A pure selector over `(RideDocument, PlanningSessionSnapshot)` that produces
 * exactly what the workspace renders: phases as copy, points as labels,
 * candidates as decision cards, and a plan-commitment answer with a *truthful*
 * disabled reason.
 *
 * Three product rules are enforced here rather than in a component:
 *
 * - **A disabled button always says why** (04 §8): missing start, missing
 *   destination, or an attempt already in flight — never a silent `disabled`.
 * - **Unknown stays unknown**: a missing duration renders as "Unknown", never
 *   as "0 min"; a missing role renders as "Alternative", never as "Best Ride".
 * - **Failure is classified copy, not one generic sentence** (04 §29): each
 *   session error code has its own rider sentence, and the failure copy never
 *   replaces the previous route on the map.
 */

import { isSketchPreviewBundle } from "./sketch-preview";
import type {
  PlanningErrorCode,
  PlanningSessionSnapshot,
} from "@/application/planner/planning-session";
import {
  aggregateRouteSurface,
  unverifiedSurfaceMeters,
} from "@/application/roads/surface-evidence";
import type { SurfaceAssessment, SurfaceClass } from "@/domain/roads/surface";
import {
  busyRoadShare,
  CURVINESS_LABELS,
  curvatureLabel,
  curvinessLevel,
  curvyMeters,
  surfaceMixLabel,
  surfaceMeters,
  type SurfaceMeters,
  surfaceRuns,
  type SurfaceRun,
  surfaceShares,
  unpavedMeters,
} from "@/application/roads/engine-road-evidence";
import type { MapObjectRef } from "@/application/map/types";
import { routeLegs, type RouteLeg } from "@/domain/route/legs";
import { canRedo, canUndo } from "@/domain/ride/history";
import type { ShapingId, StopId } from "@/domain/ride/ids";
import type {
  Coordinate,
  RideDocument,
  StopArrivalIntent,
} from "@/domain/ride/types";
import type { SketchEndpoints } from "@/domain/sketch/types";
import { rideTruth, storedRideTruth, type RideTruth, type RideTruthBike } from "./ride-truth";
import type { RouteCandidateId } from "@/domain/route/ids";
import type {
  RouteBundle,
  RouteCandidate,
  RouteRole,
  RouteRoles,
} from "@/domain/route/types";
import {
  addedMinutes as addedMinutesBetween,
  formatAddedTime,
  formatDistance,
  formatDuration,
  isKnownMeasurement,
  METERS_PER_MILE,
} from "./measurements";

/**
 * The rider-facing spelling of a measurement (04 §11), re-exported because the
 * card, the delta chip and the workspace read them from this module's public
 * surface. They live in `measurements.ts` now so the deterministic route
 * explanation can share the exact same formatting (`OGV-D-250`).
 */
export { formatAddedTime, formatDistance, formatDuration } from "./measurements";

/** Rider-facing role names (06 §15). Never an engine or provider name. */
export const ROLE_LABELS: Readonly<Record<RouteRole, string>> = {
  "best-ride": "Best Ride",
  fastest: "Fastest",
  "fast-and-fun": "Fast & Fun",
  "more-twisties": "More Twisties",
  "more-dirt": "More Dirt",
  "lower-workload": "Lower Workload",
};

/** Shown for a candidate the bundle assigned no role (04 §11). */
export const ALTERNATIVE_LABEL = "Alternative";

/** The one-word badge for a surface class the evidence actually names. */
const SURFACE_BADGE_WORDS: Readonly<Record<Exclude<SurfaceClass, "unknown">, string>> = {
  paved: "Paved",
  gravel: "Gravel",
  dirt: "Dirt",
};

/**
 * The trailing "· 4.7 mi unknown" a mix label carries when part of the line is
 * untagged. It is a number a rider would have to combine themselves, so the card
 * folds the doubt into the surface word instead (see `surfaceBadgeLabel`).
 */
const UNKNOWN_MILES_NOTE = /\s*·\s*[\d.,]+\s*mi\s+unknown$/i;

/**
 * The surface badge, with the 07 §5 band folded into it (no separate confidence
 * line). A confirmed or mostly-known surface is stated plainly; a partly-guessed
 * one asks a question instead of claiming a surface the evidence cannot carry
 * (07 §5, 07 §7). Only a band with names to show gets a word at all.
 *
 * The untagged mileage of a partial mix is not printed either: `Paved · 4.7 mi
 * unknown` reads as a data dump, and a badge is a word, not a measurement. The
 * doubt lands on the surface word as a question (`Paved?`, `Mostly paved?`), the
 * same way a partly-guessed band already asks.
 *
 * A surface the evidence does not measure gets no badge at all: a card that says
 * "Surface unknown" spends a rider's attention on a fact that changes nothing,
 * and the honest-unknown rule is served by silence. The measured mileage on the
 * card still carries what is known; it is never rounded up to a surface claim.
 */
function surfaceBadgeLabel(
  surface: SurfaceAssessment,
  evidence: Parameters<typeof surfaceMixLabel>[0],
): string | null {
  const value = surface.value;
  if (surface.band === "unknown" || value === "unknown") return null;
  const mix = surfaceMixLabel(evidence);
  if (mix !== null) {
    const [surfaceWord = mix] = mix.split(" · ");
    if (mix.replace(UNKNOWN_MILES_NOTE, "") !== mix) return `${surfaceWord}?`;
    if (/\bunknown\b/i.test(mix)) return null;
    return surface.band === "possible" ? `${mix}?` : mix;
  }
  const word = SURFACE_BADGE_WORDS[value];
  if (surface.band === "confirmed") return word;
  if (surface.band === "likely") return `Likely ${word.toLowerCase()}`;
  return `Maybe ${word.toLowerCase()}`;
}

/** 04 §11: at most three meaningful choices. */
export const MAX_ROUTE_CARDS = 3;

export const NO_START_LABEL = "No start yet";
export const NO_FINISH_LABEL = "No destination yet";

/** The plan-commitment refusal, in the order a rider can act on it. */
export const DISABLED_MISSING_START = "Search for a start, or press and hold the map.";
export const DISABLED_MISSING_FINISH = "Search for a destination, or press and hold the map.";
export const DISABLED_IN_FLIGHT = "Your ride is on its way — one moment.";

/**
 * The measured quantities behind a phone option's one-word character
 * (small-screen design system v2 §3): how many miles of the line bend, how many
 * are unpaved, and how much of it is on a busy road. Miles are rounded to the
 * tenth the card prints, so two routes a rider cannot tell apart never get
 * called against each other. `null` is unmeasured — never a low value.
 */
export interface RouteCardMeasurements {
  /** Miles of line through bends, to a tenth. */
  readonly curvyMi: number | null;
  /** Miles of gravel or dirt, to a tenth. */
  readonly unpavedMi: number | null;
  /** Share of the line on a busy road, `0..1`. */
  readonly busyShare: number | null;
}

/** One route choice (04 §11). */
export interface RouteCardVm {
  readonly routeId: RouteCandidateId;
  /** Important plan consequences, carried from the server's warning channel. */
  readonly notices?: readonly string[];
  /**
   * The role behind the label, as a stable token (`best-ride`, `alternative`,
   * …). Stable identity rather than display copy: it is what a hook, a test or
   * an analytics label keys off, so renaming a rider-facing role name does not
   * silently change them.
   */
  readonly roleKey: RouteRole | "alternative";
  /** True while this is the first answer and the full search is still running. */
  readonly provisional?: boolean;
  readonly roleLabel: string;
  readonly durationLabel: string;
  /** The same duration in seconds, so the sheet can say when the ride gets back. */
  readonly durationSeconds?: number;
  /**
   * When the plan was answered. The arrival line is read from this instant, not
   * from the page's clock, so a refresh with no new input does not move the ETA
   * by a minute.
   */
  readonly plannedAt?: string;
  /** The ride's length, so the sheet can turn surface shares into miles. */
  readonly distanceMeters?: number;
  readonly distanceLabel: string;
  readonly addedTimeLabel: string | null;
  /**
   * The same delta {@link addedTimeLabel} prints, as whole minutes (`0` for the
   * fastest option itself). Absent or `null` is unmeasured, so a comparison
   * between options never orders an unknown as if it were a number.
   */
  readonly addedMinutes?: number | null;
  /** True only on the candidate used as the baseline for added time. */
  readonly comparisonReference?: boolean;
  readonly badges: readonly string[];
  /** Optional for compatibility with injected view models; absent is unknown. */
  readonly trafficLabel?: string;
  /**
   * The candidate's colour slot (its bundle index), shared with its map line so
   * the rider matches a card to a line by colour. Absent is slot 0 (Ember).
   */
  readonly tint?: number;
  /** Curviness 1–5 with its word, for the card's meter; absent when unmeasured. */
  readonly curviness?: { readonly level: 1 | 2 | 3 | 4 | 5; readonly label: string };
  /** Surface shares for the card's strip; absent when the mix is unmeasured. */
  readonly surfaceStrip?: { readonly paved: number; readonly gravel: number; readonly dirt: number; readonly unknown: number };
  /** The same surfaces in raw metres, for words that must not round a doubt away. */
  readonly surfaceMeters?: SurfaceMeters;
  /** Where each surface is along the line, for the strip under the elevation profile. */
  readonly surfaceRuns?: readonly SurfaceRun[];
  /**
   * The three honest lines under the route (next round N3): surface, bike,
   * checked, always in that order. Unknown never reads as good.
   */
  readonly truth?: RideTruth;

  /**
   * Miles of this route whose surface no usable evidence covers, from the
   * evidence's own coverage share. `null` when that share is not measurable —
   * never `0` by implication (`OGV-D-251`).
   */
  readonly unknownSurfaceMi: number | null;
  /** The surface a ready-made ride was published with, until its own line is measured. */
  readonly publishedSurface?: string;
  /**
   * The numbers the one-word option comparison reads. Optional for injected
   * view models; absent is unmeasured, so no word is claimed from it.
   */
  readonly measurements?: RouteCardMeasurements;
  /**
   * The DOM id of this card's explanation region, so the `Why this ride?`
   * control and the region it expands are matched by construction rather than by
   * a convention. Keyed by the candidate identity, not the role: two unroled
   * candidates are both "alternative", and duplicate DOM ids are invalid.
   */
  readonly whyKey: string;
  readonly isSelected: boolean;
}

/** The card badge for a line the hosted fallback router drew (WORK-ORDER §1.2). */
export const BASIC_ROUTING_BADGE = "Basic routing";
/** Warnings the selected ride states as a sentence under the ride choices. */
const NOTICE_WARNING_CODES: ReadonlySet<string> = new Set(["destination-final-approach", "start-moved", "basic-routing", "toll-on-route", "kept-line-left", "kept-line-unanswered"]);
export const OFFLINE_ROUTING_BADGE = "Planned offline";

export interface PlannerViewModel {
  readonly phase: PlanningSessionSnapshot["phase"];
  readonly statusMessage: string;
  /**
   * What the start value cell reads as: the rider's own name for the point, or
   * `Dropped pin` — never an invented name (04 §3, OGV-D-224 follow-up).
   */
  readonly startLabel: string;
  /**
   * The start's coordinate at four decimals, or `null` when there is no start.
   *
   * It is a *secondary* value: the cell shows the name (or "Dropped pin") and
   * this is the machine-readable detail beside it, so a dropped pin is not
   * mistaken for a place OpenGravel knows the name of.
   */
  readonly startCoordinateLabel: string | null;
  readonly finishLabel: string;
  readonly finishCoordinateLabel: string | null;
  readonly canPlan: boolean;
  readonly disabledReason: string | null;
  readonly routeCards: readonly RouteCardVm[];
  readonly selectedRouteId: RouteCandidateId | null;
  readonly errorMessage: string | null;
  /**
   * True when the last attempt failed (04 §29). The commitment button must not
   * read as a success claim next to a visible error, and the recovery action is
   * offered beside it (owner review 2026-09-17).
   */
  readonly failed: boolean;
  /** `Create ride` / `Update ride` / `Make my loop` / `Plan again` — never a
   * success claim on top of an error. */
  readonly planLabel: string;
  /**
   * Whether the commitment control is offered at all (04 §8).
   *
   * A ride with a destination plans itself: the pick that completes it, and every
   * later change to its style or its ends, asks the router without a press. So the
   * control is hidden where a press would only ask the same question twice. It
   * stays for the cases where a tap is still the rider's own:
   *
   * - **a loop**, whose shape and ride time the rider accepts by pressing
   *   `Make my loop`;
   * - **a cancel**, where the rider stopped the attempt and the planner must not
   *   start it again behind their back;
   * - **a ride with no destination** (including one a sketch supplies), whose
   *   disabled state carries the single instruction that says what is missing.
   *
   * A failure is not one of them: its single Retry sits in the error row beside
   * the message (OG-04), so the commitment never offers a second one.
   */
  readonly showPlanAction: boolean;
  /**
   * True when the routes on screen were planned from the current ride revision,
   * so planning again would change nothing. The plan button steps back to a
   * secondary action and Start ride becomes the primary one.
   */
  readonly planIsCurrent: boolean;
  /** Start · stops (in order) · finish, as the list renders them (04 §15). */
  readonly itinerary: readonly PointRowVm[];
  /** The shaping anchors, which never appear in the itinerant list (04 §15). */
  readonly shapingPoints: readonly PointRowVm[];
  /** The label the visible Undo control would cross, or `null` (04 §20). */
  readonly undoLabel: string | null;
  /** The label the visible Redo control would cross, or `null` (04 §20). */
  readonly redoLabel: string | null;
}

export interface PlannerViewModelInput {
  readonly document: RideDocument;
  readonly session: PlanningSessionSnapshot;
  /**
   * The endpoints a committed sketch derives from its own trace (03 §13, 04 §19),
   * resolved by the caller that holds a `GeometryStore`.
   *
   * The view model cannot read geometry itself, but the two rules it owns — "can
   * this ride be planned" and "what does the endpoint read as" — both depend on
   * the trace when the ride has no authored endpoint of its own. `null` (or an
   * omitted value) means there is nothing to derive from, which is exactly the
   * state a ride with no sketch is in.
   */
  readonly sketchDerivedEndpoints?: SketchEndpoints | null;
  /**
   * The ends of a drawing's snapped preview route that is on screen but not kept
   * yet. Labels only: the From / To card reads "From your sketch" instead of
   * "No start yet" under a route the rider can see. Never makes a ride plannable.
   */
  readonly sketchPreviewEndpoints?: SketchEndpoints | null;
  /**
   * The name a geocoder found for an unnamed point's coordinate (M1, OGV-D-260),
   * or `undefined` while none is known. Derived evidence, never authored: it
   * stands in only where the document carries no label of its own.
   */
  readonly placeNameFor?: PlaceNameLookup;
  /**
   * The selected route's live traffic, checked once by the route briefing (M4,
   * OGV-D-266). A card whose own evidence carries no traffic band shows it;
   * every other card stays "Traffic unknown".
   */
  readonly routeTraffic?: { readonly routeId: string; readonly label: string } | null;
  /**
   * The line the selected route draws, with the route's own measured totals, so
   * each itinerary row can state its leg (04 §15). Absent means no route is on
   * screen, and every row says its distance is not known rather than showing a
   * number for a line no one drew.
   */
  readonly routeLine?: SelectedRouteLine | null;
  /**
   * The name of the bike the ride is planned for, from the garage, so the bike
   * line can say "Fine for <bike>". Absent reads "your bike".
   */
  readonly bikeName?: string;
  /**
   * The rides a screen is already showing, when it holds its own list still
   * (the redesigned home). Without it the list is the first three plus the
   * chosen one, so choosing another ride can drop the recommended one.
   */
  readonly heldRouteIds?: readonly RouteCandidateId[];
}

/**
 * The selected candidate's line, as the leg measurement reads it.
 *
 * `rideRevision` is what keeps an answer that no longer describes the ride from
 * labelling its points: a route planned before the rider's last edit may pass
 * near the edited point by coincidence, and a distance measured on it would be a
 * claim about a ride the rider is no longer building.
 */
export interface SelectedRouteLine {
  readonly geometry: readonly Coordinate[];
  readonly distanceMeters: number;
  readonly durationSeconds: number;
  readonly rideRevision: number;
}

/** Reads a cached place name for a coordinate (`application/geocoding/place-names`). */
export type PlaceNameLookup = (coordinate: Coordinate) => string | undefined;

/** What an unnamed start taken from the rider's GPS reads as until it is named. */
export const YOUR_LOCATION_LABEL = "Your location";
/** A Passport loop's start when the rider has no Home: where their last recorded ride began. */
export const LAST_RIDE_START_LABEL = "Last ride's start";
/** A start's label inside a sentence ("Loop from your location"): the app's own labels are not names. */
export function startInSentence(label: string): string {
  return label === YOUR_LOCATION_LABEL || label === LAST_RIDE_START_LABEL || label.startsWith("Near ") ? label.charAt(0).toLowerCase() + label.slice(1) : label;
}

/** What kind of authored object a list row addresses (04 §15). */
export type ItineraryKind = "start" | "stop" | "finish" | "shaping";

/**
 * A list-addressable authored point, by *identity* rather than by position: the
 * stop list reorders freely, so an index would address a different object after
 * every move. The discriminants mirror the command payloads a row dispatches.
 */
export type ItineraryRef =
  | { readonly kind: "start" }
  | { readonly kind: "finish" }
  | { readonly kind: "stop"; readonly stopId: StopId }
  | { readonly kind: "shaping"; readonly shapingId: ShapingId };

/**
 * What one row's second line states: the leg that ends at this point (04 §15).
 *
 * `unknown` is a state, not a zero: a leg with no measured distance prints
 * words, never `0 mi`. `off-route` is the route saying it does not cover this
 * point — an unsettled draft, or a stop added after the route was planned.
 */
export type RowLegVm =
  | { readonly state: "start" }
  | {
      readonly state: "measured";
      readonly distanceMeters: number;
      readonly durationSeconds: number | null;
    }
  | { readonly state: "off-route" }
  | { readonly state: "unknown" };

/** The first row has no previous stop, so it states where the ride begins. */
export const LEG_FROM_LOCATION = "From your location";
/** Bounded wording for a leg that was measured on a line that misses the point. */
export const LEG_OFF_ROUTE = "Not on the selected route";
/** The only spelling of an unmeasured distance; never a number, never zero. */
export const LEG_UNKNOWN = "distance not known";

/** The leg's rider-facing sentence, or `null` for a point outside the itinerary. */
export function legLabel(leg: RowLegVm | null): string | null {
  if (leg === null) return null;
  switch (leg.state) {
    case "start":
      return LEG_FROM_LOCATION;
    case "off-route":
      return LEG_OFF_ROUTE;
    case "unknown":
      return LEG_UNKNOWN;
    case "measured": {
      const distance = formatDistance(leg.distanceMeters);
      // The tilde is the estimate: the route measured one duration, and a leg's
      // share of it is shared out by distance, not measured on its own.
      const duration =
        leg.durationSeconds === null
          ? null
          : `~${formatDuration(leg.durationSeconds)}`;
      return duration === null
        ? `${distance} from previous`
        : `${distance} · ${duration} from previous`;
    }
  }
}

/** One row of the object list (04 §15). */
export interface PointRowVm {
  readonly ref: ItineraryRef;
  readonly kind: ItineraryKind;
  /** The rider's own label, or `Dropped pin` — never an invented name. */
  readonly label: string;
  /** The same point's coordinate at four decimals, as the row's secondary value. */
  readonly coordinateLabel: string;
  readonly coordinate: Coordinate;
  /** Stops only; `null` when no intent was authored. */
  readonly arrivalIntent: StopArrivalIntent | null;
  /** 1-based position among the stops; `null` for the endpoints and anchors. */
  readonly position: number | null;
  /** The leg that ends here, or `null` for a shaping anchor (04 §15). */
  readonly leg: RowLegVm | null;
}

/**
 * The list ref behind a map selection, or `null` when the selection is not an
 * authored point. The map knows a shaping anchor as a generic `point` ref, so the
 * document is what says whether it is the start, the destination or an anchor.
 */
export function itineraryRefFor(
  document: RideDocument,
  ref: MapObjectRef | null,
): ItineraryRef | null {
  if (ref === null) return null;
  if (ref.kind === "stop") return { kind: "stop", stopId: ref.stopId };
  if (ref.kind !== "point") return null;
  // The renderer's `point` ref is the generic one (start, destination or shaping
  // anchor), and its brand says which of the two id kinds it carries.
  const selectedPointId = ref.pointId;
  if (document.intent.start?.id === selectedPointId) return { kind: "start" };
  if (document.intent.finish?.id === selectedPointId) return { kind: "finish" };
  const anchor = document.intent.shaping.find((point) => point.id === selectedPointId);
  return anchor === undefined ? null : { kind: "shaping", shapingId: anchor.id };
}

/** A stable key for a list ref, for React keys and snap-candidate reports. */
export function itineraryRefKey(ref: ItineraryRef): string {
  switch (ref.kind) {
    case "start":
    case "finish":
      return ref.kind;
    case "stop":
      return `stop:${ref.stopId}`;
    case "shaping":
      return `shape:${ref.shapingId}`;
  }
}

/**
 * The map object a list row addresses, or `null` when the object is gone (a
 * stale ref after an undo). Selection and "zoom to" both go through this, so a
 * list never names an object the document does not hold.
 */
export function mapRefForItineraryRef(
  document: RideDocument,
  ref: ItineraryRef,
): MapObjectRef | null {
  switch (ref.kind) {
    case "start": {
      const start = document.intent.start;
      return start === null ? null : { kind: "point", pointId: start.id };
    }
    case "finish": {
      const finish = document.intent.finish;
      return finish === null ? null : { kind: "point", pointId: finish.id };
    }
    case "stop":
      return document.intent.stops.some((stop) => stop.id === ref.stopId)
        ? { kind: "stop", stopId: ref.stopId }
        : null;
    case "shaping":
      return document.intent.shaping.some((point) => point.id === ref.shapingId)
        ? { kind: "point", pointId: ref.shapingId }
        : null;
  }
}

/** Rider copy per §29 error class; never "Something went wrong". */
const ERROR_COPY: Readonly<Record<PlanningErrorCode, string>> = {
  "hike-routing-unavailable": "Hike routing unavailable. Try again when the trail router is available.",
  "no-trail-route": "No trail route between these points. Try another trailhead or waypoint.",
  // The owner review's copy: a failed plan says what failed and what to do next,
  // in one quiet line (no exclamation, no blame, no "oops").
  "no-route": "No legal route to this destination — try another point.",
  // Only loops are refused here; a ride to a place still gets a plain route.
  "outside-coverage": "We make loops in the Mid-Atlantic, New York to northern Virginia. A ride to a place works anywhere.",
  "provider-unavailable": "The routing service is unavailable right now.",
  "constraint-conflict": "Your constraints leave no eligible route.",
};

/** OG-01: nothing came back in time. Says what happened and what to do, never "stuck". */
export const PLAN_TIMED_OUT_COPY = "Finding this ride took too long. Tap Retry to try again.";

/**
 * A loop that could not be found says what was asked and what to change
 * (QA-13): the ride time the rider set, and the two things that most often
 * leave no loop: that length from this start, or a road character the roads
 * around it cannot give.
 */
function noLoopCopy(document: RideDocument): string {
  const time = document.intent.time;
  if (time.kind !== "budget") {
    return "No loop found from this start with these settings. Move the start or change the road character, then try again.";
  }
  const minutes = Math.round(time.targetMinutes);
  const length = minutes < 60 ? `${minutes} min` : `${Number((minutes / 60).toFixed(1))} h`;
  return `No ${length} loop found from this start with these settings. Try a shorter ride time, a different road character, or move the start.`;
}

/** The commitment label per phase (04 §8, §29): never a success claim on error. */
export const PLAN_LABEL_CREATE = "Create ride";
export const PLAN_LABEL_UPDATE = "Update ride";
export const PLAN_LABEL_LOOP = "Make my loop";
export const PLAN_LABEL_LOOP_AGAIN = "Try another loop";
export const PLAN_LABEL_RETRY = "Plan again";

/** Phases in which an attempt is still running (04 §8, §9). */
const IN_FLIGHT_PHASES: ReadonlySet<PlanningSessionSnapshot["phase"]> = new Set([
  "validating",
  "routing-primary",
  "primary-ready",
  "alternatives-loading",
]);

/** True while an attempt is still running (04 §8–§9). */
export function isPlanningInFlight(
  phase: PlanningSessionSnapshot["phase"],
): boolean {
  return IN_FLIGHT_PHASES.has(phase);
}

/**
 * What a placed point with no name of its own is called (04 §3, §5).
 *
 * "Dropped pin" is the honest name for a point the rider tapped onto the map:
 * the coordinate is real, but no place name exists for it, and inventing one
 * would be a claim the app cannot support. The coordinate stays available as the
 * cell's secondary value.
 */
export const DROPPED_PIN_LABEL = "Dropped pin";

/** The one line a place field shows, and its optional secondary detail line. */
export interface PlaceFieldLines {
  /** The point's name: the rider's own, a resolved place, or "Dropped pin". */
  readonly label: string;
  /**
   * The coordinate line, only for a point that has no name at all.
   *
   * A named place is the whole answer; repeating its coordinate underneath is
   * machine detail a rider does not need. A dropped pin is different: "Dropped
   * pin" alone would not say which pin, so the coordinate stays as small
   * secondary text.
   */
  readonly coordinate: string | null;
}

/**
 * What a place field shows for one point: a named place reads as its name, and
 * only a dropped pin carries the coordinate as a second line.
 */
export function placeFieldLines(label: string, coordinate: string | null): PlaceFieldLines {
  return { label, coordinate: label === DROPPED_PIN_LABEL ? coordinate : null };
}

/**
 * Where the rider is standing reads as their town, not the nearest business:
 * a GPS fix beside "Centre Area Transit Authority, State College, PA" made a
 * loop called "Loop from Centre Area Transit Authority". A name with a town
 * and state after it drops the business; a plain "Town, ST" is kept.
 */
export function townOfFix(label: string): string {
  const parts = label.split(",").map((part) => part.trim()).filter((part) => part.length > 0);
  // Only `Place, Town, ST`: abroad the region is `State, Country`, so three parts may be the town itself.
  return parts.length >= 3 && /^[A-Z]{2}$/.test(parts[parts.length - 1] ?? "") ? parts.slice(-2).join(", ") : label;
}

/**
 * A placed point's label: its authored name, else the place a geocoder found at
 * its coordinate, else "Your location" for an unnamed GPS start, else
 * {@link DROPPED_PIN_LABEL}. Never an invented name: the geocoded one is a
 * lookup of the rider's own coordinate.
 */
function formatEndpointLabel(
  point: {
    readonly label?: string;
    readonly coordinate: Coordinate;
    readonly provenance?: { readonly type: string };
  } | null,
  placeNameFor?: PlaceNameLookup,
): string {
  if (point === null) return "";
  if (point.label !== undefined && point.label.length > 0) return point.label;
  const resolved = placeNameFor?.(point.coordinate);
  if (resolved !== undefined && resolved.length > 0) return point.provenance?.type === "gps" ? townOfFix(resolved) : resolved;
  if (point.provenance?.type === "gps") return YOUR_LOCATION_LABEL;
  return DROPPED_PIN_LABEL;
}

/**
 * A placed point's coordinate at four decimals, or `null` when nothing is placed.
 *
 * Four decimals is the precision the owner review pinned (OGV-D-224): it is
 * ~11 m, enough to identify a junction, and short enough to wrap onto a second
 * line instead of being clipped.
 */
function formatEndpointCoordinate(
  point: { readonly coordinate: Coordinate } | null,
): string | null {
  if (point === null) return null;
  return `${point.coordinate.lat.toFixed(4)}, ${point.coordinate.lon.toFixed(4)}`;
}

/**
 * The label for an endpoint the sketch derives (04 §19), or `null` when there is
 * no trace to derive from.
 *
 * It says where the value came from on purpose: the coordinate alone would read as
 * an authored point the rider could edit, and the one honest thing to say about a
 * derived endpoint is that it belongs to the drawing. The coordinate is the row's
 * secondary value, exactly as it is for a dropped pin.
 */
const SKETCH_DERIVED_LABEL = "From your sketch";

function sketchDerivedCoordinate(coordinate: Coordinate): string {
  return `${coordinate.lat.toFixed(4)}, ${coordinate.lon.toFixed(4)}`;
}

function drawableBundle(session: PlanningSessionSnapshot): RouteBundle | null {
  return session.committedBundle ?? session.lastGoodBundle;
}

/** The role the bundle assigned this candidate, in `best-ride`-first order. */
function roleFor(roles: RouteRoles, candidateId: RouteCandidateId): RouteRole | null {
  const entries = Object.entries(roles) as readonly [RouteRole, RouteCandidateId | null][];
  for (const [role, id] of entries) {
    if (id === candidateId) return role;
  }
  return null;
}

/**
 * `06 §13`'s fastest order: shortest duration, then shortest distance, then the
 * stable id — the same order the role module ranks with (`roles.ts`), so a tie
 * cannot make the card and the explanation name different references.
 */
function isFasterCandidate(
  candidate: RouteCandidate,
  incumbent: RouteCandidate,
): boolean {
  if (candidate.durationSeconds !== incumbent.durationSeconds) {
    return candidate.durationSeconds < incumbent.durationSeconds;
  }
  if (candidate.distanceMeters !== incumbent.distanceMeters) {
    return candidate.distanceMeters < incumbent.distanceMeters;
  }
  return candidate.id < incumbent.id;
}

/**
 * The fastest measurable candidate of a bundle, or `null` when none measured a
 * duration.
 *
 * This is the added-time reference (`06 §13`), and it is exported because both
 * the cards and the deterministic explanation read it: a bundle's candidates
 * share one request's hard constraints, so the quickest of them *is* the
 * same-constraint reference, and one reader means the card's `+11 min vs
 * Fastest` and the headline that explains it can never disagree
 * (`OGV-D-204`, `OGV-D-252`).
 */
export function fastestReference(
  candidates: readonly RouteCandidate[],
): RouteCandidate | null {
  let fastest: RouteCandidate | null = null;
  for (const candidate of candidates) {
    if (!isKnownMeasurement(candidate.durationSeconds)) continue;
    if (fastest === null || isFasterCandidate(candidate, fastest)) fastest = candidate;
  }
  return fastest;
}

/**
 * The cards to show: at most {@link MAX_ROUTE_CARDS}, in bundle order, always
 * including the selected candidate so the rider can see what is drawn.
 */
function chooseCards(
  candidates: readonly RouteCandidate[],
  selectedRouteId: RouteCandidateId | null,
  held: readonly RouteCandidateId[] = [],
): readonly RouteCandidate[] {
  const kept = candidates.filter((candidate) => held.includes(candidate.id));
  const head = [...kept, ...candidates.filter((candidate) => !kept.includes(candidate))].slice(0, MAX_ROUTE_CARDS);
  if (selectedRouteId === null) return head;
  if (head.some((candidate) => candidate.id === selectedRouteId)) return head;
  const selected = candidates.find((candidate) => candidate.id === selectedRouteId);
  if (selected === undefined) return head;
  return [...head.slice(0, MAX_ROUTE_CARDS - 1), selected];
}

/**
 * The fastest ride *shown*. A faster one left off the list made the card named
 * "Fastest" read "+1 min" against a ride nobody could see (QA 2026-12-22).
 */
export function shownFastestReference(
  candidates: readonly RouteCandidate[],
  selectedRouteId: RouteCandidateId | null,
  held: readonly RouteCandidateId[] = [],
): RouteCandidate | null {
  return fastestReference(chooseCards(candidates, selectedRouteId, held));
}

/**
 * The recommendation always leads the list (DESIGN.md decision log, next round
 * N4): the card the bundle names `best-ride` — or, before roles arrive, the
 * automatic pick that is presented as it — goes first; the rest keep the
 * bundle's order so their tints and the map labels still agree.
 */
function bestRideFirst(
  cards: readonly RouteCandidate[],
  bundle: RouteBundle,
  selectedRouteId: RouteCandidateId | null,
): readonly RouteCandidate[] {
  const named = cards.find((candidate) => roleFor(bundle.roles, candidate.id) === "best-ride");
  const placeholder =
    named === undefined && bundle.selectionSource === "automatic"
      ? cards.find((candidate) => candidate.id === selectedRouteId && roleFor(bundle.roles, candidate.id) === null)
      : undefined;
  const lead = named ?? placeholder;
  if (lead === undefined || cards[0] === lead) return cards;
  return [lead, ...cards.filter((candidate) => candidate !== lead)];
}

function roleLabelFor(
  role: RouteRole | null,
  isPlaceholderSelection: boolean,
): string {
  if (role !== null) return ROLE_LABELS[role];
  return isPlaceholderSelection ? ROLE_LABELS["best-ride"] : ALTERNATIVE_LABEL;
}

/**
 * The stable identity behind a card's label: the bundle's role, or the
 * placeholder the card is presented as. A rider's own pick is never relabelled
 * (OGV-D-183), so this always agrees with {@link roleLabelFor}.
 */
function roleKeyFor(
  role: RouteRole | null,
  isPlaceholderSelection: boolean,
): RouteCardVm["roleKey"] {
  if (role !== null) return role;
  return isPlaceholderSelection ? "best-ride" : "alternative";
}

/** What the leading card is called while the full search is still running. */
export const FIRST_LOOK_LABEL = "First look";

function routeCards(
  bundle: RouteBundle | null,
  selectedRouteId: RouteCandidateId | null,
  routeTraffic?: { readonly routeId: string; readonly label: string } | null,
  provisional = false,
  bike?: RideTruthBike,
  held: readonly RouteCandidateId[] = [],
): readonly RouteCardVm[] {
  if (bundle === null) return [];
  const reference = shownFastestReference(bundle.candidates, selectedRouteId, held);
  return bestRideFirst(chooseCards(bundle.candidates, selectedRouteId, held), bundle, selectedRouteId).map((candidate) => {
    const role = roleFor(bundle.roles, candidate.id);
    // OGV-D-183 — placeholder role mirror. The client bundle's `roles` stay
    // empty until Task 3.3 (OGV-D-168), while the product's recommendation today
    // is the automatic selection rule: the first eligible candidate of the
    // highest-priority provider — the same candidate the server-side stub calls
    // `best-ride`. So an *automatically selected* candidate with no role of its
    // own is presented as the recommendation, and nothing else is. A bundle that
    // assigns roles always wins, and a rider's own pick is never relabelled.
    const placeholderSelection =
      role === null &&
      bundle.selectionSource === "automatic" &&
      candidate.id === selectedRouteId;
    const surface = aggregateRouteSurface(candidate.evidence["surfaceMix"]);
    const surfaceBadge = surfaceBadgeLabel(surface, candidate.evidence["surfaceMix"]);
    const curves = curvatureLabel(candidate.evidence["curvature"]);
    // A curated ride opens with the summary it was published with, so it never
    // starts at "unknown". Once its line is measured, that is what the strip and
    // the map show, so the words say it too: one ride, one figure.
    const publishedSurface = surfaceMixLabel(candidate.evidence["surfaceMix"]) === null ? candidate.publishedFacts?.surfaceSummary : undefined;
    const publishedCurves = curves === null ? candidate.publishedFacts?.curvatureSummary : undefined;
    const ownTraffic = trafficLabelFor(candidate);
    const unverifiedMeters = unverifiedSurfaceMeters(
      candidate.evidence["surfaceMix"],
      candidate.distanceMeters,
    );
    const curviness = curvinessLevel(candidate.evidence["curvature"]);
    const strip = surfaceShares(candidate.evidence["surfaceMix"]);
    const meters = surfaceMeters(candidate.evidence["surfaceMix"]);
    const runs = surfaceRuns(candidate.evidence["surfaceMix"]);
    const curvy = curvyMeters(candidate.evidence["curvature"]);
    const unpaved = unpavedMeters(candidate.evidence["surfaceMix"]);
    return {
      routeId: candidate.id,
      // A basic route says so in a full sentence under the choices, not just a badge.
      notices: candidate.warnings.filter(warning => NOTICE_WARNING_CODES.has(warning.code)).map(warning => warning.message),
      tint: bundle.candidates.indexOf(candidate),
      ...(curviness === null ? {} : { curviness: { level: curviness, label: CURVINESS_LABELS[curviness - 1] ?? "Curvy" } }),
      ...(strip === null ? {} : { surfaceStrip: strip }),
      ...(meters === null ? {} : { surfaceMeters: meters }),
      ...(runs === null ? {} : { surfaceRuns: runs }),
      roleKey: roleKeyFor(role, placeholderSelection),
      // Next round N1: the first answer is honest about being first. "Best ride"
      // is only ever the settled pick; until then the lead card is a first look.
      roleLabel:
        provisional && roleKeyFor(role, placeholderSelection) === "best-ride"
          ? FIRST_LOOK_LABEL
          : roleLabelFor(role, placeholderSelection),
      ...(provisional ? { provisional: true } : {}),
      durationLabel: formatDuration(candidate.durationSeconds),
      durationSeconds: candidate.durationSeconds,
      plannedAt: bundle.createdAt,
      distanceMeters: candidate.distanceMeters,
      distanceLabel: formatDistance(candidate.distanceMeters),
      addedTimeLabel:
        reference === null
          ? null
          : formatAddedTime(candidate.durationSeconds, reference.durationSeconds),
      ...(reference === null
        ? {}
        : { addedMinutes: addedMinutesBetween(candidate.durationSeconds, reference.durationSeconds), comparisonReference: candidate.id === reference.id }),
      badges: [
        ...(publishedSurface === undefined
          ? surfaceBadge === null ? [] : [surfaceBadge]
          : [publishedSurface]),
        ...(publishedCurves === undefined
          ? curves === null ? [] : [curves]
          : [publishedCurves]),
        ...(candidate.warnings.some((warning) => warning.code === "basic-routing") ? [BASIC_ROUTING_BADGE] : []),
        ...(candidate.warnings.some((warning) => warning.code === "offline-routing") ? [OFFLINE_ROUTING_BADGE] : []),
      ],
      unknownSurfaceMi:
        unverifiedMeters === null
          ? null
          : Number((unverifiedMeters / METERS_PER_MILE).toFixed(1)),
      measurements: {
        curvyMi: milesToTenth(curvy),
        unpavedMi: milesToTenth(unpaved),
        busyShare: busyRoadShare(candidate.evidence["busyRoads"]),
      },
      ...(publishedSurface === undefined ? {} : { publishedSurface }),
      whyKey: `why-${candidate.id}`,
      trafficLabel:
        ownTraffic === "Traffic unknown" && routeTraffic?.routeId === candidate.id
          ? routeTraffic.label
          : ownTraffic,
      isSelected: candidate.id === selectedRouteId,
      truth: publishedSurface === undefined
        ? rideTruth({
            evidence: candidate.evidence,
            distanceMeters: candidate.distanceMeters,
            ...(bike === undefined ? {} : { bike }),
            warnings: candidate.warnings,
          })
        : storedRideTruth({
            surfaceSummary: publishedSurface,
            distanceMeters: candidate.distanceMeters,
            ...(bike === undefined ? {} : { bike }),
          }),
    };
  });
}

/** Miles to the tenth the card prints, or `null` when the metres were not measured. */
function milesToTenth(meters: number | null): number | null {
  return meters === null ? null : Number((meters / METERS_PER_MILE).toFixed(1));
}

function trafficLabelFor(candidate: RouteCandidate): string {
  const band = candidate.evidence["trafficBand"];
  if (
    band !== undefined
    && (band.status === "known" || band.status === "estimated")
    && typeof band.value === "string"
    && band.value.length > 0
  ) return band.value;
  return "Traffic unknown";
}

function requiresDestination(document: RideDocument): boolean {
  // A loop rides back to its origin (06 §17), so only a start is required.
  return document.intent.shape !== "loop";
}

/**
 * What an unarmed map click still has to author: the one point this ride needs,
 * in the order a rider can act on it (04 §3, §5; OGV-D-213).
 *
 * `null` means the ride has everything planning requires, so a click on the map
 * is a selection click rather than an authorship one. A loop needs only its
 * origin (06 §17), so an authored destination never blocks a loop. A committed
 * sketch satisfies a missing endpoint with its own trace (04 §19 "first stroke in
 * a new ride derives start/finish"), which is why the derived endpoints are an
 * input here rather than a detail of the request builder.
 */
export type PlacementTarget = "start" | "finish" | null;

/** The start the sketch supplies, or `null` when it supplies none. */
function sketchStart(endpoints: SketchEndpoints | null): Coordinate | null {
  return endpoints === null ? null : endpoints.start;
}

/** The finish the sketch supplies, or `null` when it supplies none. */
function sketchFinish(endpoints: SketchEndpoints | null): Coordinate | null {
  return endpoints === null ? null : endpoints.finish;
}

/** The next point this ride needs, or `null` when planning is unblocked. */
export function nextPlacementTarget(
  document: RideDocument,
  endpoints: SketchEndpoints | null = null,
): PlacementTarget {
  if (document.intent.start === null && sketchStart(endpoints) === null) return "start";
  if (
    requiresDestination(document) &&
    document.intent.finish === null &&
    sketchFinish(endpoints) === null
  ) {
    return "finish";
  }
  return null;
}

/**
 * The idle status reports the plan's state, not a second instruction.
 *
 * The composer's disabled reason is the single explanation of why planning is
 * blocked (OGV-D-214), so the status line must not restate it: on a phone both
 * are on screen at once, and "Set your start on the map." above "Set a start
 * point on the map." was the duplication the first preview review flagged.
 */
/**
 * The idle line, named once so the surface can leave pure filler off the screen
 * without inventing a second copy of the words (Fable §4.2).
 */
export const IDLE_PLAN_STATUS = "No plan yet.";

function idleStatus(document: RideDocument, endpoints: SketchEndpoints | null): string {
  return nextPlacementTarget(document, endpoints) === null ? "Ready to plan." : IDLE_PLAN_STATUS;
}

/** True when a route is currently on screen, from this attempt or the last one. */
function hasRouteOnScreen(session: PlanningSessionSnapshot): boolean {
  return drawableBundle(session) !== null;
}

/**
 * True when this attempt answers a *newer* revision than the route on screen,
 * i.e. the rider is changing a ride that already has an answer. The controller
 * keeps the previous bundle as `lastGoodBundle` during a replan (OGV-D-168), so
 * the revision is what distinguishes "finding" from "updating" — `lastGood` is
 * also refreshed by a successful commit, which is not an update.
 */
/**
 * The session as the planner shows it (UX audit PP-01 / CL-01).
 *
 * When an edit or an undo leaves the ride without a point it needs, the last
 * answer answers a ride that no longer exists: its route cards, line, briefing
 * and "Ride ready." would all describe it. The session keeps that answer (so an
 * undo that restores the point replans at once), but the planner shows none of
 * it until the ride is whole again.
 */
export function visiblePlanningSession(
  document: RideDocument,
  session: PlanningSessionSnapshot,
  sketchPreview: { readonly generations: readonly number[]; readonly drawing: boolean; readonly clearedRevision?: number | null } = {
    generations: [],
    drawing: false,
  },
): PlanningSessionSnapshot {
  const drawn = session.committedBundle ?? session.lastGoodBundle;
  // A snap-as-you-go answer plans a drawing the ride does not hold: once the
  // pen is put away without Done, it describes nothing and is not shown
  // (OGV-D-285).
  if (!sketchPreview.drawing && isSketchPreviewBundle(drawn, sketchPreview.generations)) {
    return {
      ...session,
      phase: isPlanningInFlight(session.phase) ? session.phase : "idle",
      committedBundle: null,
      lastGoodBundle: null,
      selectedRouteId: null,
      error: null,
    };
  }
  if (drawn === null || drawn.rideRevision === document.revision) return session;
  // An answer from before a whole-ride clear describes the ride that was
  // cleared, not the one now being found.
  const cleared = sketchPreview.clearedRevision ?? null;
  const fromClearedRide = cleared !== null && drawn.rideRevision < cleared && document.revision >= cleared;
  if (fromClearedRide && (isPlanningInFlight(session.phase) || session.phase === "failed")) {
    return { ...session, committedBundle: null, lastGoodBundle: null, selectedRouteId: null, error: null };
  }
  if (isPlanningInFlight(session.phase)) return session;
  if (document.intent.sketch !== null || nextPlacementTarget(document) === null) return session;
  return {
    ...session,
    phase: "idle",
    committedBundle: null,
    lastGoodBundle: null,
    selectedRouteId: null,
    error: null,
  };
}

function isReplanningAnswer(session: PlanningSessionSnapshot): boolean {
  const previous = session.lastGoodBundle;
  return previous !== null && previous.rideRevision !== session.identity.rideRevision;
}

function statusFor(
  phase: PlanningSessionSnapshot["phase"],
  document: RideDocument,
  session: PlanningSessionSnapshot,
  endpoints: SketchEndpoints | null,
): string {
  switch (phase) {
    case "idle":
      return idleStatus(document, endpoints);
    case "validating":
    case "routing-primary":
      return isReplanningAnswer(session) ? "Updating ride…" : "Finding your ride…";
    case "primary-ready":
    case "alternatives-loading":
      return "Finding other roads…";
    case "ready":
      return isReplanningAnswer(session) ? "Ride updated." : "Ride ready.";
    case "failed":
      return hasRouteOnScreen(session)
        ? "Planning failed — your previous ride is still shown."
        : "Planning failed.";
    case "cancelled":
      return hasRouteOnScreen(session)
        ? "Planning cancelled — showing your last ride."
        : "Planning cancelled.";
  }
}

function disabledReasonFor(
  document: RideDocument,
  phase: PlanningSessionSnapshot["phase"],
  endpoints: SketchEndpoints | null,
): string | null {
  // A ride with nothing to plan says what is missing, even while an older
  // attempt is still settling: "on its way" over an empty form read as stuck
  // (owner review 2026-10-04).
  const target = nextPlacementTarget(document, endpoints);
  if (target === "start") return DISABLED_MISSING_START;
  if (target === "finish") return DISABLED_MISSING_FINISH;
  if (isPlanningInFlight(phase)) return DISABLED_IN_FLIGHT;
  return null;
}

/**
 * The object list (04 §15): start, then the stops in their authored order, then
 * the finish. Shaping anchors are projected separately — the product rule is
 * explicit that they never appear in the itinerary.
 */
function pointRows(document: RideDocument, placeNameFor?: PlaceNameLookup): {
  readonly itinerary: readonly PointRowVm[];
  readonly shapingPoints: readonly PointRowVm[];
} {
  const itinerary: PointRowVm[] = [];
  const start = document.intent.start;
  if (start !== null) {
    itinerary.push({
      ref: { kind: "start" },
      kind: "start",
      label: formatEndpointLabel(start, placeNameFor),
      coordinateLabel: formatEndpointCoordinate(start) ?? "",
      coordinate: start.coordinate,
      arrivalIntent: null,
      position: null,
      leg: null,
    });
  }
  document.intent.stops.forEach((stop, index) => {
    itinerary.push({
      ref: { kind: "stop", stopId: stop.id },
      kind: "stop",
      label: formatEndpointLabel(stop, placeNameFor),
      coordinateLabel: formatEndpointCoordinate(stop) ?? "",
      coordinate: stop.coordinate,
      arrivalIntent: stop.arrivalIntent ?? null,
      position: index + 1,
      leg: null,
    });
  });
  const finish = document.intent.finish;
  if (finish !== null) {
    itinerary.push({
      ref: { kind: "finish" },
      kind: "finish",
      label: formatEndpointLabel(finish, placeNameFor),
      coordinateLabel: formatEndpointCoordinate(finish) ?? "",
      coordinate: finish.coordinate,
      arrivalIntent: null,
      position: null,
      leg: null,
    });
  }
  return {
    itinerary,
    shapingPoints: document.intent.shaping.map((anchor) => ({
      ref: { kind: "shaping", shapingId: anchor.id },
      kind: "shaping" as const,
      // A shaping anchor carries no name and can never be given one: it is a pin
      // the rider dragged onto the map, so the coordinate *is* its identity.
      label: DROPPED_PIN_LABEL,
      coordinateLabel: formatEndpointCoordinate(anchor) ?? "",
      coordinate: anchor.coordinate,
      arrivalIntent: null,
      position: null,
      leg: null,
    })),
  };
}

/** The first row of the itinerary, when it is the ride's own start. */
function isRideStart(row: PointRowVm): boolean {
  return row.ref.kind === "start";
}

/** One projected leg as the row states it (04 §15). */
function legVm(leg: RouteLeg, row: PointRowVm): RowLegVm {
  switch (leg.kind) {
    case "first":
      // "From your location" is a claim about the ride's first point. A ride whose
      // start was removed begins at its first stop, and that stop is not where the
      // rider is: it gets no leg at all rather than the wrong sentence.
      return isRideStart(row) ? { state: "start" } : { state: "unknown" };
    case "off-route":
      return { state: "off-route" };
    case "unknown":
      return { state: "unknown" };
    case "measured":
      return {
        state: "measured",
        distanceMeters: leg.distanceMeters,
        durationSeconds: leg.durationSeconds,
      };
  }
}

/**
 * The itinerary rows with their legs (04 §15).
 *
 * The legs are measured from the selected candidate's own line, and only while
 * that line answers the document's current revision: a route planned before the
 * rider's last edit describes a ride the rows no longer hold, so its rows say
 * their distance is not known instead of labelling a stop with a stranger's leg.
 */
function itineraryLegs(
  itinerary: readonly PointRowVm[],
  routeLine: SelectedRouteLine | null,
  document: RideDocument,
): readonly PointRowVm[] {
  if (routeLine === null || routeLine.rideRevision !== document.revision) {
    return itinerary.map((row) => ({
      ...row,
      leg: isRideStart(row) ? { state: "start" } : { state: "unknown" },
    }));
  }
  const legs = routeLegs(
    routeLine.geometry,
    itinerary.map((row) => row.coordinate),
    {
      distanceMeters: routeLine.distanceMeters,
      durationSeconds: routeLine.durationSeconds,
    },
  );
  return itinerary.map((row, index) => {
    const leg = legs[index];
    return { ...row, leg: leg === undefined ? { state: "unknown" } : legVm(leg, row) };
  });
}

/**
 * The label of the history entry the given move would cross (04 §20's undo
 * labels). Read from the document, so the control always describes the entry it
 * would actually undo.
 */
function historyLabel(document: RideDocument, direction: "undo" | "redo"): string | null {
  const { entries, cursor } = document.history;
  const entry = entries[direction === "undo" ? cursor : cursor + 1];
  if (entry === undefined) return null;
  if (direction === "undo" ? !canUndo(document) : !canRedo(document)) return null;
  return entry.label;
}

/**
 * Projects one view model. Pure and total: every phase produces copy, every
 * missing value stays visibly missing, and no field is invented.
 */
export function buildPlannerViewModel(
  input: PlannerViewModelInput,
): PlannerViewModel {
  const { document, session } = input;
  const derived = input.sketchDerivedEndpoints ?? null;
  // What the From / To card names: a committed drawing's own ends, else the ends
  // of the drawn route on screen.
  const labelEnds = derived ?? input.sketchPreviewEndpoints ?? null;
  const bundle = drawableBundle(session);
  const selectedRouteId = bundle?.selectedRouteId ?? null;
  const cards = routeCards(
    bundle,
    selectedRouteId,
    input.routeTraffic,
    session.phase === "primary-ready" || session.phase === "alternatives-loading",
    truthBike(document, input.bikeName),
    input.heldRouteIds,
  );
  const disabledReason = disabledReasonFor(document, session.phase, derived);
  const rows = pointRows(document, input.placeNameFor);
  const itinerary = itineraryLegs(rows.itinerary, input.routeLine ?? null, document);
  const failed = session.phase === "failed";
  // A cancel is the rider stopping a plan, not the planner finishing one: nothing
  // is on screen to accept, so the press that can resume it stays available.
  const cancelled = session.phase === "cancelled";
  return {
    phase: session.phase,
    statusMessage: statusFor(session.phase, document, session, derived),
    startLabel:
      document.intent.start !== null
        ? formatEndpointLabel(document.intent.start, input.placeNameFor)
        : labelEnds === null
          ? NO_START_LABEL
          : SKETCH_DERIVED_LABEL,
    startCoordinateLabel:
      document.intent.start !== null
        ? formatEndpointCoordinate(document.intent.start)
        : labelEnds === null
          ? null
          : sketchDerivedCoordinate(labelEnds.start),
    finishLabel:
      document.intent.finish !== null
        ? formatEndpointLabel(document.intent.finish, input.placeNameFor)
        : labelEnds === null
          ? NO_FINISH_LABEL
          : SKETCH_DERIVED_LABEL,
    finishCoordinateLabel:
      document.intent.finish !== null
        ? formatEndpointCoordinate(document.intent.finish)
        : labelEnds === null
          ? null
          : sketchDerivedCoordinate(labelEnds.finish),
    canPlan: disabledReason === null,
    disabledReason,
    routeCards: cards,
    selectedRouteId,
    errorMessage:
      session.error === null ? null : planningErrorCopy(session.error.code, document, session.error.riderMessage, session.error.timedOut),
    failed,
    planLabel: failed
      ? PLAN_LABEL_RETRY
      : document.intent.shape === "loop"
        ? (bundle?.candidates.length ?? 0) > 0 && bundle?.rideRevision === document.revision
          ? PLAN_LABEL_LOOP_AGAIN
          : PLAN_LABEL_LOOP
        : (bundle?.candidates.length ?? 0) > 0
          ? PLAN_LABEL_UPDATE
          : PLAN_LABEL_CREATE,
    // A loop and a cancel still need the press; a destination that is being
    // planned does not. A failure's one retry lives in its error row (OG-04), so
    // the commitment steps aside rather than offering a second "Plan again".
    showPlanAction:
      !failed &&
      (cancelled ||
        document.intent.shape === "loop" ||
        document.intent.finish === null),
    planIsCurrent:
      !failed &&
      bundle !== null &&
      bundle.candidates.length > 0 &&
      bundle.rideRevision === document.revision,
    itinerary,
    shapingPoints: rows.shapingPoints,
    undoLabel: historyLabel(document, "undo"),
    redoLabel: historyLabel(document, "redo"),
  };
}

/** The §29 copy for one error code, with the loop's destination-free variant. */
export function planningErrorCopy(code: PlanningErrorCode, document: RideDocument, riderMessage?: string, timedOut?: boolean): string {
  if (timedOut === true) return PLAN_TIMED_OUT_COPY;
  if (code === "no-route" && riderMessage !== undefined && riderMessage.length > 0) return riderMessage;
  if (code === "no-route" && document.intent.shape === "loop") {
    return noLoopCopy(document);
  }
  return ERROR_COPY[code];
}

/** The bike the truth line reads: the ride's own bike limits, named from the garage. */
function truthBike(document: RideDocument, name: string | undefined): RideTruthBike | undefined {
  const bike = document.intent.bike as RideDocument["intent"]["bike"] | undefined;
  if (bike === undefined) return undefined;
  return { name: name ?? "your bike", maintainedGravel: bike.maintainedGravel, roughTracks: bike.roughTracks };
}
