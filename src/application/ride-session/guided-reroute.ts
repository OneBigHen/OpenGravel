/**
 * Mid-ride replanning for a guided ride (UX rework phase 9; SwitchBack parity
 * for off-route recovery and "detour to fuel").
 *
 * The same shape as Free Ride's return planner: project the live session onto
 * a planning-only intent (`buildRerouteRequest`: the rider's position as the
 * start, only the stops still ahead, every authored constraint kept), ask the
 * canonical provider, persist the chosen line and hand back a binding. The
 * caller binds it with one `mode.changed` event; nothing here touches session
 * or document state, so a failed plan leaves the current route in charge.
 */

import type { GeometryStore } from "@/application/geometry/geometry-store";
import { currentAvoidRings, ringsOffMarkedRoads } from "@/application/persistence/marked-road-repository";
import { currentRiderReportRings } from "@/application/persistence/rider-report-repository";
import type { RideRepositoryPort } from "@/application/persistence/ride-repository";
import { nextPassAlong } from "@/application/map-layers/along";
import { keptIn, keptLoss, type KeptLoss } from "@/application/planner/keep-stretch";
import type { ProviderCandidate, ProviderRouteRequest } from "@/application/planner/route-provider";
import { isUsableEvidence } from "@/domain/evidence/types";
import { haversine } from "@/domain/geometry/analysis";
import type { GeometryRef } from "@/domain/ride/ids";
import type { Coordinate, RideIntent } from "@/domain/ride/types";
import type { SessionNavigationState } from "@/domain/ride-session/navigation";
import type { SessionRouteBinding } from "@/domain/ride-session/types";
import { asRouteCandidateId, newRouteCandidateId } from "@/domain/route/ids";
import type { RouteInstruction, SpeedLimitSpan } from "@/domain/route/types";
import { deepFreeze } from "@/domain/util/freeze";
import { profileFor as graphHopperProfileFor } from "@/infrastructure/routing/graphhopper/profiles";

import {
  addedStopLabel,
  bearingOf,
  bendMetersBetween,
  chainage,
  chooseRejoin,
  connectorAfterTurnAround,
  connectorProblem,
  dirtMetersBetween,
  joinLegs,
  legTurnsBack,
  metersToPlannedLine,
  nearestAlong,
  plannedSecondsBetween,
  pointAlong,
  pointInRing,
  REJOIN_FINISH_CLEARANCE_METERS,
  REJOIN_TURN_CLEARANCE_METERS,
  rejoinTargets,
  ringSpanAlong,
  sliceRoute,
  splice,
  stopInstruction,
  stopWindow,
  TURN_AROUND_MAX_METERS,
  turnAroundOutOf,
  turnAroundTo,
  type ConnectorRoute,
  type LinePoint,
  type PlannedRoute,
  type RejoinOption,
  type SplicedRoute,
} from "./rejoin-splice";
import { withApproachStyle, type DayPick } from "./approach-style";
import { buildRerouteRequest } from "./reroute";
import { stopPassed, type NextStop } from "./ride-stops";
import type { SurfaceRunSpan } from "./surface-ahead";

export interface RerouteDetour {
  readonly coordinate: Coordinate;
  /** What the rider chose, e.g. "Sunoco": carried into the stop's label. */
  readonly label: string;
}

export type GuidedRerouteResult =
  | {
      readonly status: "planned";
      readonly route: SessionRouteBinding;
      readonly routeGeometryRef: GeometryRef;
      readonly durationSeconds: number;
      readonly distanceMeters: number;
      /** Of that, the way to the ride's own start ("Head to the start"). */
      readonly approachMeters?: number;
      /** Whether the way back the rider picked is part of it; absent when none was picked. */
      readonly wayBack?: "added" | "missing";
      readonly instructions?: readonly RouteInstruction[];
      /** Carried over from the planned line when the reroute rejoined it (RM-6). */
      readonly speedLimits?: readonly SpeedLimitSpan[];
      readonly surfaceRuns?: readonly SurfaceRunSpan[];
      /**
       * Present when only the way back is new: the rest of the ride is the
       * planned line, unchanged. Absent after a full replan.
       */
      readonly rejoin?: {
        /** Metres of new road before the rejoin point. */
        readonly connectorMeters: number;
        /** Metres until the rider is on their own ride again: never more than the connector. */
        readonly backOnRideMeters: number;
        /** Router calls this reroute made. */
        readonly routerCalls: number;
        /** False when the closure check did not answer for the way back: never shown as clear. */
        readonly closureChecked: boolean;
      };
      /** Present when a stop was added and the rest of the ride is the planned line, unchanged. */
      readonly stop?: {
        readonly label: string;
        /** What the stop adds to the ride left, at the pace its time was planned. */
        readonly addedSeconds: number;
        readonly closureChecked: boolean;
      };
      /** Present when a stop was left out: what that saves, and nothing when the ride goes by it anyway. */
      readonly skipped?: { readonly label: string; readonly savedSeconds: number; readonly closureChecked: boolean };
      /** Present when what was left of the road the rider keeps is not ridden any more, or not all of it. */
      readonly keptRoad?: { readonly name: string; readonly loss: KeptLoss };
    }
  | {
      readonly status: "unavailable";
      readonly reason: "not-guided" | "gps" | "ride-missing" | "stale-ride" | "constraints-unresolved" | "no-route";
    };

export interface GuidedReroutePlanner {
  plan(input: RerouteAsk): Promise<GuidedRerouteResult>;
}

export interface RerouteAsk {
  readonly navigation: SessionNavigationState;
  readonly detour?: RerouteDetour;
  /** The next stop, which the rider no longer wants. */
  readonly skip?: NextStop;
  /** The bound route ahead of the rider; a loop rides back onto it. */
  readonly aheadLine?: readonly Coordinate[];
  /** Ride all of `aheadLine` from its start (DV-07, "Head to the start"). */
  readonly followLine?: boolean;
  /** The ways there and back the rider picked on the ride's page (#532, #533); absent: there in the ride's own style, and no way back. */
  readonly day?: DayPick;
  /**
   * The bound route and where the rider last matched it (RM-6). With it, a
   * missed turn routes only the way back onto this line and keeps the rest.
   */
  readonly route?: RerouteBoundRoute;
  /** Why this reroute was asked for; a report reroutes around the reported spot. */
  readonly reason?: "off-route" | "report";
  readonly signal: AbortSignal;
}

export interface RerouteBoundRoute {
  readonly line: readonly Coordinate[];
  /** The rider's last matched distance along `line`. */
  readonly alongMeters: number;
  readonly instructions?: readonly RouteInstruction[];
  readonly durationSeconds?: number;
  readonly speedLimits?: readonly SpeedLimitSpan[];
  readonly surfaceRuns?: readonly SurfaceRunSpan[];
}

/** How far ahead of the last match the rider's nearest point on the line is looked for. */
const NEAREST_AHEAD_WINDOW_METERS = 2_000;
/** Asks the router whether the road just ridden may be ridden back; nothing of the answer is guided on. */
export const TURN_BACK_CHECK = "turn-back-check";
/** Its road back may start on the other carriageway of the same road, not around a block. */
const TURN_BACK_SLACK_METERS = 120;
/** A way back that adds more than this share of the time left is not worth it: replan instead. */
const MAX_CONNECTOR_SHARE_OF_TIME_LEFT = 0.25;
/** Off route again this close to the last way back's start: the rider rode away from it. */
const IGNORED_REROUTE_METERS = 1_000;
/** The same, when the rider reported a spot: a way round it is wanted even when it costs more. */
const MAX_REPORT_CONNECTOR_SHARE_OF_TIME_LEFT = 0.5;
/** A line with no time of its own is timed at a back-road pace (about 40 mph). */
const LINE_FALLBACK_SPEED_MPS = 18;
/** The rider is on the planned line, give or take a road's width and a GPS wobble. */
export const ON_LINE_METERS = 60;
/** Riding further on the planned line's own terms is worth this much: a wider way round must save more. */
const WIDER_MUST_SAVE_SECONDS = 60;
/** This close to a stop the rider added, they are there: a forecourt's width, not the road beside it. */
const STOP_REACHED_METERS = 75;
/** The router's own marker for a chosen place sits at most this far from it (road snapping). */
const STOP_MARKER_METERS = 400;
/** Ignored reroutes in a row before the targets start further on. */
const IGNORED_BEFORE_FAR = 2;

function candidateId(candidate: ProviderCandidate): string | null {
  const id = candidate.providerMetadata?.["candidateId"];
  return typeof id === "string" && id.length > 0 ? id : null;
}

/** The provider's own pick, or its first answer. */
export function pickOf(answer: { readonly candidates: readonly ProviderCandidate[] }): ProviderCandidate | undefined {
  return answer.candidates.find((entry) => entry.providerMetadata?.["bestRide"] === true) ?? answer.candidates[0];
}

export function legOf(candidate: ProviderCandidate): ConnectorRoute {
  return {
    geometry: candidate.geometry,
    distanceMeters: candidate.distanceMeters,
    durationSeconds: candidate.durationSeconds,
    ...(candidate.instructions === undefined ? {} : { instructions: candidate.instructions }),
    ...(candidate.speedLimits === undefined ? {} : { speedLimits: candidate.speedLimits }),
  };
}

/** Unknown is never shown as clear: no usable closure evidence means "not checked". */
export function closuresChecked(candidate: ProviderCandidate): boolean {
  const closures = candidate.assessment?.evidence["closures"];
  return closures !== undefined && isUsableEvidence(closures);
}

/** The bound route with its times at the promised pace, or null when its turn list does not fit its line. */
export function plannedRouteOf(route: RerouteBoundRoute): PlannedRoute | null {
  const { instructions, line } = route;
  if (line.length < 2 || instructions === undefined || instructions.length === 0) return null;
  if (instructions.some((instruction) => instruction.geometryIndex === undefined || instruction.geometryIndex >= line.length)) return null;
  const turns = atPromisedPace(instructions, route.durationSeconds);
  return {
    geometry: line,
    instructions: turns,
    distanceMeters: instructions.reduce((sum, instruction) => sum + instruction.distanceMeters, 0),
    durationSeconds: turns.reduce((sum, instruction) => sum + instruction.durationSeconds, 0),
    ...(route.speedLimits === undefined ? {} : { speedLimits: route.speedLimits }),
    ...(route.surfaceRuns === undefined ? {} : { surfaceRuns: route.surfaceRuns }),
  };
}

/** A new way whose surface nobody measured says so, instead of borrowing the planned road's on either side. */
export function surfaceUnknown(leg: ConnectorRoute): ConnectorRoute {
  return { ...leg, surfaceRuns: [{ from: 0, to: chainage(leg.geometry).at(-1) ?? 0, kind: "unknown" }] };
}

/** Whether the line between two points enters or touches a spot to avoid. */
function crossesRing(line: readonly Coordinate[], chain: readonly number[], rings: readonly (readonly Coordinate[])[], from: number, to: number): boolean {
  return rings.some((ring) => {
    const span = ringSpanAlong(line, chain, ring, from);
    return span !== null && span.firstMeters < to;
  });
}

/**
 * The router marks a chosen place as "Waypoint 1". Said by its name, the rider
 * hears where to pull in and a later reroute still knows the stop is wanted.
 */
function withStopNames(
  instructions: readonly RouteInstruction[],
  line: readonly Coordinate[],
  stops: readonly RerouteDetour[],
): readonly RouteInstruction[] {
  const named = [...instructions];
  for (const stop of stops) {
    let best = -1;
    let bestMeters = STOP_MARKER_METERS;
    named.forEach((instruction, index) => {
      const at = instruction.geometryIndex === undefined ? undefined : line[instruction.geometryIndex];
      if (instruction.type !== "via" || at === undefined || addedStopLabel(instruction) !== null) return;
      const meters = haversine(at, stop.coordinate);
      if (meters < bestMeters) {
        best = index;
        bestMeters = meters;
      }
    });
    const marker = named[best];
    if (marker !== undefined) named[best] = { ...marker, text: stopInstruction(stop.label, 0).text, roadName: stop.label };
  }
  return named;
}

/** Every planned turn, in metres along the line: nothing joins or leaves the line on one. */
export function turnAlongs(planned: PlannedRoute, chain: readonly number[]): readonly number[] {
  return planned.instructions
    .filter((instruction) => instruction.type !== "depart" && instruction.type !== "finish")
    .map((instruction) => chain[instruction.geometryIndex as number] as number);
}

interface AddedStop extends RerouteDetour {
  readonly alongMeters: number;
}

/** The stops the rider added on the way that are still ahead of them. */
function addedStopsAhead(route: RerouteBoundRoute | undefined, position: Coordinate): readonly AddedStop[] {
  if (route?.instructions === undefined) return [];
  const chain = chainage(route.line);
  return route.instructions.flatMap((instruction) => {
    const label = addedStopLabel(instruction);
    const coordinate = instruction.geometryIndex === undefined ? undefined : route.line[instruction.geometryIndex];
    if (label === null || coordinate === undefined) return [];
    const alongMeters = chain[instruction.geometryIndex as number] as number;
    if (alongMeters <= route.alongMeters || haversine(position, coordinate) <= STOP_REACHED_METERS) return [];
    return [{ label, coordinate, alongMeters }];
  });
}

/** Closer than this along the line, a marker is that stop's. */
const SKIPPED_MARKER_METERS = 150;

/** The same route without the words "Arrive at" the skipped stop, so nothing says it, keeps it or counts it any more. */
function withoutStop(route: RerouteBoundRoute, stop: NextStop): RerouteBoundRoute {
  if (route.instructions === undefined) return route;
  const chain = chainage(route.line);
  return {
    ...route,
    instructions: route.instructions.map((instruction): RouteInstruction => {
      const at = instruction.geometryIndex === undefined ? undefined : chain[instruction.geometryIndex];
      if (instruction.type !== "via" || at === undefined || Math.abs(at - stop.alongMeters) > SKIPPED_MARKER_METERS) return instruction;
      const { text: _text, roadName: _roadName, ...rest } = instruction;
      return { ...rest, text: "Continue", type: "continue" };
    }),
  };
}

/** Where to leave the line before a skipped stop and join it after, the closest first. */
const SKIP_LEADS_METERS = [800, 2_400, 6_000];
/**
 * Around one of the ride's own stops the road is the one the rider chose. Only
 * a real trip to the side saves this much of it; less is just a faster road.
 */
const OWN_STOP_MUST_SAVE = 1 / 3;

/** A new line may start this far from the rider (road snapping); more is a jump. */
const START_JUMP_METERS = 40;

/** Below this speed a GPS heading is noise, so the route may leave any way. */
const HEADING_MIN_SPEED_MPS = 2;
/** The answer takes a second or two, and hearing it, looking and braking a few more. */
const REACTION_SECONDS = 6;

/**
 * A moving rider's heading on the request's origin: the new route carries on
 * the way they are riding (a sat-nav reroute) instead of "turn around" back to
 * the line they left.
 */
function withRiderHeading(request: ProviderRouteRequest, navigation: SessionNavigationState): ProviderRouteRequest {
  const { headingDegrees, speedMps } = navigation.position;
  if (headingDegrees === null || !Number.isFinite(headingDegrees)) return request;
  if (speedMps !== null && speedMps < HEADING_MIN_SPEED_MPS) return request;
  return { ...request, originHeadingDegrees: ((headingDegrees % 360) + 360) % 360 };
}

/**
 * A Library ride keeps the time its page promised, while its turns carry the router's own, slower one.
 * Read at the promised pace, a detour moves the arrival by the detour alone (2026-12-23: 1.3 mi moved it 38 minutes).
 */
function atPromisedPace(instructions: readonly RouteInstruction[], promisedSeconds: number | undefined): readonly RouteInstruction[] {
  const seconds = instructions.reduce((sum, instruction) => sum + instruction.durationSeconds, 0);
  if (promisedSeconds === undefined || !(promisedSeconds > 0) || !(seconds > 0) || promisedSeconds === seconds) return instructions;
  return instructions.map((instruction) => ({ ...instruction, durationSeconds: (instruction.durationSeconds * promisedSeconds) / seconds }));
}

/**
 * One short way between two points. The ride's profile, options (bike limits
 * included), avoided spots and avoided roads; no sketch, discovery, stops or
 * roads to ride: the planned line already rides the chosen roads.
 */
export function wayBetween(request: ProviderRouteRequest, name: string, origin: Coordinate, destination: Coordinate): ProviderRouteRequest {
  return {
    requestId: `${request.requestId}-${name}`,
    origin,
    destination,
    stops: [],
    shaping: [],
    profile: request.profile,
    avoidPolygons: request.avoidPolygons,
    roadSpans: (request.roadSpans ?? []).filter((span) => span.mode === "avoid"),
    options: { ...request.options, includeAlternatives: false },
  };
}

/** The rider, then where the ride still goes. */
const placesFrom = (position: Coordinate, { stops, finish, start }: RideIntent): readonly Coordinate[] => [position, ...stops.map(({ coordinate }) => coordinate), ...[finish ?? start].flatMap((end) => (end === null ? [] : [end.coordinate]))];

export function createGuidedReroutePlanner(deps: {
  readonly rides: RideRepositoryPort;
  readonly geometry: GeometryStore;
  readonly provider: {
    beginAttempt(identity: { readonly rideId: string; readonly rideRevision: number; readonly planningGeneration: number }): void;
    candidates(request: ProviderRouteRequest, signal: AbortSignal): Promise<{ readonly candidates: readonly ProviderCandidate[] }>;
  };
  readonly now?: () => string;
  /**
   * The ride's routing profile, as the planner picked it (curvy → twisty, dirt
   * → adventure). Without it a reroute asked for a placeholder profile the
   * router does not serve, so the way back never kept the ride's character.
   */
  readonly profileFor?: (intent: RideIntent) => string;
}): GuidedReroutePlanner {
  const now = deps.now ?? (() => new Date().toISOString());
  const profileFor = deps.profileFor ?? graphHopperProfileFor;
  let generation = 0;
  let ignoredInARow = 0;
  let lastRejoin: { readonly planningGeneration: number; readonly connectorStart: Coordinate } | null = null;

  /**
   * The ride's own request (profile, options, bike limits, avoid areas and the
   * rider's reported spots); only its endpoints change per way back.
   */
  async function rideRequest(navigation: SessionNavigationState, position: Coordinate, intent: RideIntent, ownLine: readonly Coordinate[], planningGeneration: number): Promise<ProviderRouteRequest | null> {
    const built = await buildRerouteRequest(
      {
        currentPosition: position,
        authoredIntent: intent,
        remainingStopIds: navigation.remainingStopIds,
        completedStopIds: navigation.completedStopIds,
      },
      {
        requestId: `reroute-${planningGeneration}`,
        includeAlternatives: false,
        profileFor,
        // The line already being ridden is not refused for a road the rider would rather not ride.
        extraAvoidRings: currentAvoidRings({ places: placesFrom(position, intent), ownLine }),
        resolveGeometry: async (ref) => (await deps.geometry.get(ref))?.payload ?? null,
      },
    );
    return built.ok ? built.request : null;
  }

  /**
   * The way to the start of the planned line, then the line exactly (QA-18).
   * Null means "do the full replan instead": no line facts, no usable way.
   */
  async function planToStart(args: {
    readonly navigation: SessionNavigationState;
    readonly intent: RideIntent;
    readonly route: RerouteBoundRoute;
    readonly planningGeneration: number;
    readonly signal: AbortSignal;
    readonly day?: DayPick;
  }): Promise<GuidedRerouteResult | null> {
    const { navigation, route, planningGeneration, signal } = args;
    const position = navigation.position.coordinate;
    const line = route.line;
    // A catalog or imported line can come with no turn list of its own. The
    // way to its start is still the router's, and the line is still ridden as
    // drawn; only a turn list that does not fit the line sends this to a replan.
    const instructions = route.instructions !== undefined && route.instructions.length > 0 ? route.instructions : null;
    const start = line[0];
    if (position === null || start === undefined || line.length < 2) return null;
    if (instructions?.some((instruction) => instruction.geometryIndex === undefined || instruction.geometryIndex >= line.length) === true) return null;
    const request = await rideRequest(navigation, position, args.intent, line, planningGeneration);
    if (request === null) return null;
    deps.provider.beginAttempt({
      rideId: navigation.plan.rideId,
      rideRevision: navigation.plan.rideRevision,
      planningGeneration,
    });
    const between = wayBetween(request, "start", request.origin, start);
    const connectorRequest = args.day === undefined ? between : withApproachStyle(between, args.day.there);
    const lineEnd = line[line.length - 1] as Coordinate;
    let answer: Awaited<ReturnType<typeof deps.provider.candidates>>;
    let backLeg: ProviderCandidate | null;
    try {
      [answer, backLeg] = await Promise.all([
        deps.provider.candidates(withRiderHeading(connectorRequest, navigation), signal),
        // The day goes on without a way back rather than not at all.
        args.day?.back === undefined ? null
          : deps.provider.candidates(withApproachStyle(wayBetween(request, "back", lineEnd, request.origin), args.day.back), signal).then((found) => pickOf(found) ?? null).catch(() => null),
      ]);
    } catch (caught) {
      if (signal.aborted) throw caught;
      return null;
    }
    if (signal.aborted) throw signal.reason;
    const connector = pickOf(answer);
    if (connector === undefined || connector.geometry.length < 2) return null;
    // The way must really end at the line's start, or the join would jump.
    if (haversine(connector.geometry[connector.geometry.length - 1] as Coordinate, start) > 30) return null;
    const head = connector.geometry.slice(0, -1);
    const offset = head.length;
    const back = backLeg !== null && backLeg.geometry.length > 1 && (backLeg.instructions ?? []).some((instruction) => instruction.type === "finish")
      && (backLeg.instructions ?? []).every((instruction) => instruction.geometryIndex !== undefined)
      && haversine(backLeg.geometry[0] as Coordinate, lineEnd) <= 30 ? backLeg : null;
    const geometry = [...head, ...line, ...(back === null ? [] : back.geometry.slice(1))];
    const connectorInstructions = (connector.instructions ?? [])
      .filter((instruction) => instruction.type !== "finish" && instruction.type !== "arrive");
    const connectorMeters = chainage(connector.geometry).at(-1) ?? connector.distanceMeters;
    const lineMeters = chainage(line).at(-1) ?? 0;
    const lineSeconds = route.durationSeconds
      ?? (instructions === null ? lineMeters / LINE_FALLBACK_SPEED_MPS : instructions.reduce((sum, instruction) => sum + instruction.durationSeconds, 0));
    const plannedInstructions: readonly RouteInstruction[] = instructions === null
      // No turn list on the line: say where the ride itself begins and ends, so
      // the way there does not end in silence and the finish still arrives.
      ? [
          { text: "Start of the ride", type: "continue", geometryIndex: offset, distanceMeters: lineMeters, durationSeconds: lineSeconds },
          { text: "Arrive", type: "finish", geometryIndex: offset + line.length - 1, distanceMeters: 0, durationSeconds: 0 },
        ]
      : atPromisedPace(instructions, lineSeconds).map((instruction) => ({
          ...instruction,
          geometryIndex: (instruction.geometryIndex as number) + offset,
        }));
    const lineEndIndex = offset + line.length - 1;
    const backMeters = back === null ? 0 : chainage(back.geometry).at(-1) ?? back.distanceMeters;
    const joined: RouteInstruction[] = [
      ...connectorInstructions,
      ...(back === null ? plannedInstructions : plannedInstructions.filter((instruction) => instruction.type !== "finish" && instruction.type !== "arrive")),
      ...(back?.instructions ?? []).map((instruction, index): RouteInstruction => ({
        ...instruction,
        ...(index === 0 ? { text: "End of the ride. Now the way back", type: "continue" as const } : {}),
        geometryIndex: (instruction.geometryIndex as number) + lineEndIndex,
      })),
    ];
    const stored = await deps.geometry.put(
      { kind: "line", coordinates: geometry },
      { kind: "route", now: now() },
    );
    return deepFreeze({
      status: "planned" as const,
      route: { planningGeneration, routeId: newRouteCandidateId() },
      routeGeometryRef: stored.geometryRef,
      durationSeconds: connector.durationSeconds + lineSeconds + (back?.durationSeconds ?? 0),
      distanceMeters: connectorMeters + lineMeters + backMeters,
      approachMeters: connectorMeters,
      ...(args.day?.back === undefined ? {} : { wayBack: back === null ? "missing" as const : "added" as const }),
      instructions: joined,
      ...(route.speedLimits === undefined ? {} : {
        speedLimits: route.speedLimits.map((span) => ({ ...span, fromIndex: span.fromIndex + offset, toIndex: span.toIndex + offset })),
      }),
      ...(route.surfaceRuns === undefined ? {} : {
        surfaceRuns: route.surfaceRuns.map((run) => ({ ...run, from: run.from + connectorMeters, to: run.to + connectorMeters })),
      }),
    });
  }

  /**
   * Route only the way back onto the planned line and keep the rest exactly
   * (RM-6). Null means "do today's full replan instead": no usable target, no
   * connector passed, the best one costs too much, or the splice is not exact.
   */
  async function planRejoin(args: {
    readonly navigation: SessionNavigationState;
    readonly intent: RideIntent;
    readonly route: RerouteBoundRoute;
    readonly planningGeneration: number;
    readonly far: boolean;
    /** Stops the rider added on the way, still ahead: never ridden past. */
    readonly addedStops: readonly AddedStop[];
    readonly reason?: "off-route" | "report";
    readonly signal: AbortSignal;
  }): Promise<GuidedRerouteResult | null> {
    const { navigation, route, planningGeneration, signal } = args;
    const position = navigation.position.coordinate;
    const planned = plannedRouteOf(route);
    if (position === null || planned === null) return null;
    const chain = chainage(route.line);
    const total = chain.at(-1) ?? 0;
    const request = await rideRequest(navigation, position, args.intent, route.line, planningGeneration);
    if (request === null) return null;

    const matched = Math.min(total, Math.max(0, route.alongMeters));
    const fromAlong = nearestAlong(route.line, chain, position, matched, matched + NEAREST_AHEAD_WINDOW_METERS);
    const nextStop = request.stops[0];
    const nextStopAlong = Math.min(
      nextStop === undefined ? Number.POSITIVE_INFINITY : nearestAlong(route.line, chain, nextStop, fromAlong),
      args.addedStops[0]?.alongMeters ?? Number.POSITIVE_INFINITY,
    );
    const targets = rejoinTargets(route.line, {
      fromAlongMeters: fromAlong,
      nextStopAlongMeters: nextStopAlong,
      blockedRings: request.avoidPolygons,
      turnAlongMeters: turnAlongs(planned, chain),
      far: args.far,
    });
    if (targets.length === 0) return null;

    // Standing inside a reported spot: the router would start the way back at
    // the nearest road outside it, a jump from the rider. Start it where the
    // line they rode leaves the spot, and ride that road back first.
    const inSpot = request.avoidPolygons.some((ring) => pointInRing(position, ring));
    const turn = inSpot ? turnAroundOutOf(route.line, chain, position, fromAlong, request.avoidPolygons) : null;
    if (inSpot && turn === null) return null;

    deps.provider.beginAttempt({
      rideId: navigation.plan.rideId,
      rideRevision: navigation.plan.rideRevision,
      planningGeneration,
    });
    // The way back out was ridden the other way. Only the router knows whether it may be ridden back.
    const mayTurn = turn === null ? Promise.resolve(true) : (async (): Promise<boolean> => {
      const back = wayBetween(request, TURN_BACK_CHECK, position, turn.anchor);
      const road = pickOf(await deps.provider.candidates({ ...back, avoidPolygons: back.avoidPolygons.filter((ring) => !pointInRing(position, ring)) }, signal));
      return road !== undefined && road.distanceMeters <= turn.meters * 1.5 + TURN_BACK_SLACK_METERS;
    })().catch(() => false);
    const answers = await Promise.allSettled(
      targets.map((target, index) => {
        const connectorRequest = wayBetween(request, `rejoin-${index}`, turn === null ? request.origin : turn.anchor, target.coordinate);
        return deps.provider.candidates(turn === null ? withRiderHeading(connectorRequest, navigation) : connectorRequest, signal);
      }),
    );
    const turnAllowed = await mayTurn;
    if (signal.aborted) throw signal.reason;
    if (!turnAllowed) return null;

    const options: { option: RejoinOption; spliced: SplicedRoute; candidate: ProviderCandidate }[] = [];
    answers.forEach((answer, index) => {
      const target = targets[index];
      if (answer.status !== "fulfilled" || target === undefined) return;
      const candidate = pickOf(answer.value);
      if (candidate === undefined) return;
      const connector = legOf(candidate);
      if (connectorProblem(connector, route.line, target) !== null) return;
      let whole: ConnectorRoute | null = connector;
      if (turn !== null) {
        // The router's road must start on the road just ridden, and the way
        // out runs back to exactly there (a road touching the spot is blocked
        // as a whole, so it may start a little further back than asked).
        let out = turn;
        const first = connector.geometry[0] as Coordinate;
        if (haversine(first, turn.anchor) > 1) {
          const startAlong = nearestAlong(route.line, chain, first, Math.max(0, fromAlong - TURN_AROUND_MAX_METERS), fromAlong);
          if (haversine(first, pointAlong(route.line, chain, startAlong).coordinate) > 3) return;
          const longer = turnAroundTo(route.line, chain, position, fromAlong, startAlong, request.avoidPolygons);
          if (longer === null) return;
          out = longer;
        }
        whole = connectorAfterTurnAround(out, connector);
        if (whole === null) return;
      }
      const spliced = splice(whole, planned, target);
      // Stop rule: a join that cannot be spliced exactly is not used at all.
      if (spliced === null) return;
      options.push({ option: { target, connector }, spliced, candidate });
    });
    const plannedSeconds = plannedSecondsBetween(planned);
    const dirtRide = request.options.surfacePreference === "dirt-preferred" && route.surfaceRuns !== undefined;
    const chosen = chooseRejoin(options.map((entry) => entry.option), route.line, {
      plannedSeconds,
      reactionMeters: Math.max(0, navigation.position.speedMps ?? 0) * REACTION_SECONDS,
      goodMeters: dirtRide ? dirtMetersBetween(route.surfaceRuns ?? []) : bendMetersBetween(planned),
    });
    const picked = chosen === null ? undefined : options.find((entry) => entry.option === chosen);
    if (picked === undefined) return null;
    // What the way back costs is the time it adds: the planned line from the
    // rider's nearest point to the rejoin would have taken some of it anyway.
    const timeLeft = plannedSeconds(fromAlong, total);
    const addedSeconds = picked.option.connector.durationSeconds - plannedSeconds(fromAlong, picked.option.target.alongMeters);
    if (addedSeconds > timeLeft * (args.reason === "report" ? MAX_REPORT_CONNECTOR_SHARE_OF_TIME_LEFT : MAX_CONNECTOR_SHARE_OF_TIME_LEFT)) return null;

    const stored = await deps.geometry.put(
      { kind: "line", coordinates: picked.spliced.geometry },
      { kind: "route", now: now() },
    );
    return deepFreeze({
      status: "planned" as const,
      route: { planningGeneration, routeId: newRouteCandidateId() },
      routeGeometryRef: stored.geometryRef,
      durationSeconds: picked.spliced.durationSeconds,
      distanceMeters: picked.spliced.distanceMeters,
      instructions: picked.spliced.instructions,
      ...(picked.spliced.speedLimits === undefined ? {} : { speedLimits: picked.spliced.speedLimits }),
      ...(picked.spliced.surfaceRuns === undefined ? {} : { surfaceRuns: picked.spliced.surfaceRuns }),
      rejoin: {
        connectorMeters: picked.spliced.connectorMeters,
        // A turn-around starts on the ride itself, so only the join says when it is back.
        backOnRideMeters: turn === null ? metersToPlannedLine(picked.spliced, route.line) : picked.spliced.connectorMeters,
        routerCalls: targets.length, closureChecked: closuresChecked(picked.candidate),
      },
    });
  }

  /**
   * Add a stop and keep the ride: the planned line to just before the stop,
   * the way there and back, then the planned line again, exactly. The ride only
   * grows by the stop (2026-12-23: a stop asked for before every point still
   * ahead sent a 38 mi ride there, back, and over the same road: 88 mi).
   * Null means "do the full replan instead".
   */
  async function planStop(args: {
    readonly navigation: SessionNavigationState;
    readonly intent: RideIntent;
    readonly route: RerouteBoundRoute;
    readonly detour: RerouteDetour;
    readonly addedStops: readonly AddedStop[];
    readonly planningGeneration: number;
    readonly signal: AbortSignal;
  }): Promise<GuidedRerouteResult | null> {
    const { navigation, route, detour, planningGeneration, signal } = args;
    const position = navigation.position.coordinate;
    const planned = plannedRouteOf(route);
    if (position === null || planned === null) return null;
    const line = route.line;
    const chain = chainage(line);
    const total = chain.at(-1) ?? 0;
    const request = await rideRequest(navigation, position, args.intent, route.line, planningGeneration);
    if (request === null) return null;

    const matched = Math.min(total, Math.max(0, route.alongMeters));
    const fromAlong = nearestAlong(line, chain, position, matched, matched + NEAREST_AHEAD_WINDOW_METERS);
    const here = pointAlong(line, chain, fromAlong);
    const onLine = haversine(here.coordinate, position) <= ON_LINE_METERS;
    // The next time the ride goes by: a road ridden out and home passes a stop twice.
    const ahead = [here.coordinate, ...line.slice(here.segmentIndex + 1)];
    const pass = nextPassAlong(ahead.map((point) => [point.lon, point.lat] as const), [detour.coordinate.lon, detour.coordinate.lat], 0);
    if (!Number.isFinite(pass.offMeters)) return null;
    const stopAlong = Math.min(total, fromAlong + pass.alongMeters);
    let reach = fromAlong;
    const kept = request.stops.map((stop) => (reach = nearestAlong(line, chain, stop, reach)));
    const keptAlongMeters = [...kept, ...args.addedStops.map((stop) => stop.alongMeters)];
    const found = stopWindow(line, {
      fromAlongMeters: fromAlong,
      stopAlongMeters: stopAlong,
      stopOffMeters: pass.offMeters,
      keptAlongMeters,
      turnAlongMeters: turnAlongs(planned, chain),
      blockedRings: request.avoidPolygons,
    });
    const exits = onLine ? found.exits : keptAlongMeters.some((along) => along <= stopAlong) ? [] : [null];
    // Nothing left to come back to, so close to the finish: ride on to the finish itself.
    const toFinish = found.rejoins.length === 0 && !keptAlongMeters.some((along) => along > stopAlong);
    const rejoins: readonly (LinePoint | null)[] = toFinish ? [null] : found.rejoins;
    if (exits.length === 0 || rejoins.length === 0) return null;

    deps.provider.beginAttempt({
      rideId: navigation.plan.rideId,
      rideRevision: navigation.plan.rideRevision,
      planningGeneration,
    });
    const lineEnd = line[line.length - 1] as Coordinate;
    const bearingAt = (point: LinePoint): number => bearingOf(line[point.segmentIndex] as Coordinate, line[point.segmentIndex + 1] as Coordinate);
    const wayOf = (candidate: ProviderCandidate): ConnectorRoute =>
      planned.surfaceRuns === undefined ? legOf(candidate) : surfaceUnknown(legOf(candidate));
    const ask = async (wanted: ProviderRouteRequest): Promise<ProviderCandidate | null> => {
      try {
        return pickOf(await deps.provider.candidates(wanted, signal)) ?? null;
      } catch {
        return null;
      }
    };
    const [there, back] = await Promise.all([
      Promise.all(exits.map((exit, index) => ask(exit === null
        ? withRiderHeading(wayBetween(request, `stop-${index}`, request.origin, detour.coordinate), navigation)
        : { ...wayBetween(request, `stop-${index}`, exit.coordinate, detour.coordinate), originHeadingDegrees: bearingAt(exit) }))),
      Promise.all(rejoins.map((rejoin, index) => ask(wayBetween(request, `on-${index}`, detour.coordinate, rejoin?.coordinate ?? lineEnd)))),
    ]);
    if (signal.aborted) throw signal.reason;

    const plannedSeconds = plannedSecondsBetween(planned);
    // Closest first; a wider way round has to earn the planned road it skips.
    type Leg = { readonly leg: ConnectorRoute; readonly candidate: ProviderCandidate; readonly seconds: number };
    const quickest = <T extends Leg>(legs: readonly T[]): T | null =>
      legs.reduce<T | null>((best, next) => best === null || next.seconds < best.seconds - WIDER_MUST_SAVE_SECONDS ? next : best, null);
    const out = quickest(there.flatMap((candidate, index) => {
      if (candidate === null) return [];
      const leg = wayOf(candidate);
      const exit = exits[index] ?? null;
      if (exit !== null && crossesRing(line, chain, request.avoidPolygons, fromAlong, exit.alongMeters)) return [];
      const first = leg.geometry[0];
      if (first === undefined || leg.geometry.length < 2 || haversine(first, exit?.coordinate ?? position) > START_JUMP_METERS || legTurnsBack(leg)) return [];
      const head = exit === null ? null : sliceRoute(planned, here, exit);
      const whole = head === null ? leg : joinLegs(head, leg, true);
      return whole === null || (exit !== null && head === null) || legTurnsBack(whole) ? [] : [{ leg: whole, candidate, seconds: whole.durationSeconds }];
    }));
    const on = quickest(back.flatMap((candidate, index) => {
      if (candidate === null) return [];
      const leg = wayOf(candidate);
      const rejoin = rejoins[index] ?? null;
      if (rejoin !== null && crossesRing(line, chain, request.avoidPolygons, rejoin.alongMeters, total)) return [];
      if (leg.geometry.length < 2) return [];
      if (rejoin === null ? haversine(leg.geometry[leg.geometry.length - 1] as Coordinate, lineEnd) > START_JUMP_METERS : connectorProblem(leg, line, rejoin) !== null) return [];
      return [{ leg, candidate, rejoin, seconds: leg.durationSeconds + (rejoin === null ? 0 : plannedSeconds(rejoin.alongMeters, total)) }];
    }));
    if (out === null || on === null) return null;

    const arriving = out.leg.instructions?.filter((instruction) => instruction.type !== "finish" && instruction.type !== "arrive") ?? [];
    const joined = joinLegs(
      { ...out.leg, instructions: [...arriving, stopInstruction(detour.label, out.leg.geometry.length - 1)] },
      on.leg,
      false,
    );
    if (joined === null) return null;
    const whole = on.rejoin === null ? joined : splice(joined, planned, on.rejoin);
    if (whole === null || whole.instructions === undefined) return null;

    const stored = await deps.geometry.put({ kind: "line", coordinates: whole.geometry }, { kind: "route", now: now() });
    return deepFreeze({
      status: "planned" as const,
      route: { planningGeneration, routeId: newRouteCandidateId() },
      routeGeometryRef: stored.geometryRef,
      durationSeconds: whole.durationSeconds,
      distanceMeters: whole.distanceMeters,
      instructions: whole.instructions,
      ...(whole.speedLimits === undefined ? {} : { speedLimits: whole.speedLimits }),
      ...(whole.surfaceRuns === undefined ? {} : { surfaceRuns: whole.surfaceRuns }),
      stop: {
        label: detour.label,
        addedSeconds: Math.max(0, whole.durationSeconds - plannedSeconds(fromAlong, total)),
        closureChecked: closuresChecked(out.candidate) && closuresChecked(on.candidate),
      },
    });
  }

  /**
   * Leave the next stop out and keep the ride: straight across from just before
   * it to just after it when that saves time, else the same road without the stop.
   */
  async function planSkip(args: {
    readonly navigation: SessionNavigationState;
    readonly intent: RideIntent;
    readonly route: RerouteBoundRoute;
    readonly skip: NextStop;
    readonly addedStops: readonly AddedStop[];
    readonly planningGeneration: number;
    readonly signal: AbortSignal;
  }): Promise<GuidedRerouteResult | null> {
    const { navigation, route, skip, planningGeneration, signal } = args;
    const position = navigation.position.coordinate;
    const planned = plannedRouteOf(route);
    if (position === null || planned === null) return null;
    const { line } = route;
    const chain = chainage(line);
    const total = chain.at(-1) ?? 0;
    const matched = Math.min(total, Math.max(0, route.alongMeters));
    const fromAlong = nearestAlong(line, chain, position, matched, matched + NEAREST_AHEAD_WINDOW_METERS);
    const here = pointAlong(line, chain, fromAlong);
    if (haversine(here.coordinate, position) > ON_LINE_METERS) return null;
    const request = await rideRequest(navigation, position, args.intent, line, planningGeneration);
    if (request === null) return null;

    const at = Math.max(fromAlong, Math.min(total, skip.alongMeters));
    let reach = fromAlong;
    const kept = [...request.stops.map((stop) => (reach = nearestAlong(line, chain, stop, reach))), ...args.addedStops.map((stop) => stop.alongMeters)];
    const turns = turnAlongs(planned, chain);
    const floor = Math.max(fromAlong, ...kept.filter((along) => along <= at));
    const ceiling = Math.min(total - REJOIN_FINISH_CLEARANCE_METERS, ...kept.filter((along) => along > at));
    const clear = (along: number, step: number): number => {
      let moved = along;
      for (const turn of step < 0 ? [...turns].reverse() : turns) if (Math.abs(moved - turn) < REJOIN_TURN_CLEARANCE_METERS) moved = turn + step * REJOIN_TURN_CLEARANCE_METERS;
      return moved;
    };
    const pairs = SKIP_LEADS_METERS.flatMap((lead) => {
      const before = clear(Math.max(floor, at - lead), -1);
      const after = clear(Math.min(ceiling, at + lead), 1);
      if (after > ceiling || after <= at) return [];
      // Too close to leave the line first: from where the rider is, the way they are going.
      return [{ exit: before <= fromAlong + 50 || before < floor ? null : pointAlong(line, chain, before), rejoin: pointAlong(line, chain, after) }];
    });
    deps.provider.beginAttempt({ rideId: navigation.plan.rideId, rideRevision: navigation.plan.rideRevision, planningGeneration });
    const plannedSeconds = plannedSecondsBetween(planned);
    const straight = await Promise.all(pairs.map(async ({ exit, rejoin }, index) => {
      if (exit === null && floor > fromAlong) return null;
      const way = wayBetween(request, `skip-${index}`, exit?.coordinate ?? request.origin, rejoin.coordinate);
      const candidate = await deps.provider.candidates(exit === null ? withRiderHeading(way, navigation) : {
        ...way, originHeadingDegrees: bearingOf(line[exit.segmentIndex] as Coordinate, line[exit.segmentIndex + 1] as Coordinate),
      }, signal).then(pickOf, () => undefined);
      if (candidate === undefined) return null;
      const leg = planned.surfaceRuns === undefined ? legOf(candidate) : surfaceUnknown(legOf(candidate));
      const first = leg.geometry[0];
      if (first === undefined || haversine(first, exit?.coordinate ?? position) > START_JUMP_METERS || legTurnsBack(leg) || connectorProblem(leg, line, rejoin) !== null) return null;
      const head = exit === null ? null : sliceRoute(planned, here, exit);
      const lead = exit === null ? leg : head === null ? null : joinLegs(head, leg, true);
      const whole = lead === null ? null : splice(lead, planned, rejoin);
      if (whole === null) return null;
      const saved = plannedSeconds(fromAlong, total) - whole.durationSeconds;
      const givenUp = plannedSeconds(exit?.alongMeters ?? fromAlong, rejoin.alongMeters);
      return skip.stopId !== undefined && saved < givenUp * OWN_STOP_MUST_SAVE ? null : { whole, saved, closureChecked: closuresChecked(candidate) };
    }));
    if (signal.aborted) throw signal.reason;
    let best: { readonly whole: SplicedRoute; readonly saved: number; readonly closureChecked: boolean } | null = null;
    // A wider cut has to earn the planned road it gives up.
    for (const option of straight) if (option !== null && option.saved >= (best?.saved ?? 0) + WIDER_MUST_SAVE_SECONDS) best = option;
    if (best === null) {
      const join = clear(fromAlong + Math.min(400, (total - fromAlong) / 2), 1);
      const target = pointAlong(line, chain, join);
      const head = join >= total ? null : sliceRoute(planned, here, target);
      const whole = head === null ? null : splice(head, planned, target);
      if (whole === null) return null;
      best = { whole, saved: 0, closureChecked: true };
    }
    const { whole } = best;
    const stored = await deps.geometry.put({ kind: "line", coordinates: whole.geometry }, { kind: "route", now: now() });
    return deepFreeze({
      status: "planned" as const,
      route: { planningGeneration, routeId: newRouteCandidateId() },
      routeGeometryRef: stored.geometryRef,
      durationSeconds: whole.durationSeconds,
      distanceMeters: whole.distanceMeters,
      instructions: whole.instructions,
      ...(whole.speedLimits === undefined ? {} : { speedLimits: whole.speedLimits }),
      ...(whole.surfaceRuns === undefined ? {} : { surfaceRuns: whole.surfaceRuns }),
      skipped: { label: skip.label, savedSeconds: best.saved, closureChecked: best.closureChecked },
    });
  }

  /** Whether the new way still rides the road the rider keeps; the rider is told when it does not. */
  async function withKeptRoadSaid(result: GuidedRerouteResult, input: RerouteAsk): Promise<GuidedRerouteResult> {
    const { aheadLine } = input;
    if (result.status !== "planned" || aheadLine === undefined || aheadLine.length < 2) return result;
    const ride = await deps.rides.loadRide(input.navigation.plan.rideId);
    const span = ride !== null && ride.ok ? keptIn(ride.document.intent) : null;
    if (span === null) return result;
    const [stretch, now] = await Promise.all([span.geometryRef, result.routeGeometryRef].map(async (ref) => {
      const payload = ref === undefined ? undefined : (await deps.geometry.get(ref))?.payload;
      return payload?.kind === "line" ? payload.coordinates : null;
    }));
    const loss = now == null ? null : keptLoss(span, stretch ?? null, aheadLine, now);
    return loss === null ? result : deepFreeze({ ...result, keptRoad: { name: span.label ?? "the road you keep", loss } });
  }

  return {
    async plan(input) {
      const result = await planOn(input);
      // The way on matters more than the word about it.
      return withKeptRoadSaid(result, input).catch(() => result);
    },
  };

  /** The same question about the stops still ahead only, and without the one to skip. */
  async function withStopsAhead(asked: RerouteAsk): Promise<RerouteAsk> {
    const { navigation, skip } = asked;
    const route = skip === undefined || asked.route === undefined ? asked.route : withoutStop(asked.route, skip);
    // Riding the whole line from its start visits every stop.
    const ridden = asked.followLine === true ? undefined : route ?? (asked.aheadLine === undefined ? undefined : { line: asked.aheadLine, alongMeters: 0 });
    if (navigation.remainingStopIds.length === 0 || (ridden === undefined && skip === undefined)) return { ...asked, ...(route === undefined ? {} : { route }) };
    const loaded = await deps.rides.loadRide(navigation.plan.rideId);
    const stops = loaded !== null && loaded.ok ? loaded.document.intent.stops : [];
    const chain = ridden === undefined ? [] : chainage(ridden.line);
    const remainingStopIds = navigation.remainingStopIds.filter((id) => {
      const stop = stops.find((entry) => entry.id === id);
      return id !== skip?.stopId && (stop === undefined || ridden === undefined || !stopPassed(ridden.line, chain, ridden.alongMeters, stop.coordinate));
    });
    return { ...asked, navigation: { ...navigation, remainingStopIds }, ...(route === undefined ? {} : { route }) };
  }

  async function planOn(asked: RerouteAsk): Promise<GuidedRerouteResult> {
    const input = await withStopsAhead(asked);
    const { navigation, skip } = input;
    const activity = navigation.activity === "paused" ? navigation.resumeActivity : navigation.activity;
    if (activity !== "guided" || navigation.plan.route === null) return { status: "unavailable", reason: "not-guided" };
    if (navigation.position.quality !== "fresh-good" || navigation.position.coordinate === null) {
      return { status: "unavailable", reason: "gps" };
    }
    if (input.signal.aborted) throw input.signal.reason;
    const loaded = await deps.rides.loadRide(navigation.plan.rideId);
    if (loaded === null || !loaded.ok) return { status: "unavailable", reason: "ride-missing" };
    if (loaded.document.revision !== navigation.plan.rideRevision) return { status: "unavailable", reason: "stale-ride" };
    // Each answer must outrank the binding it replaces, including one a
    // Free Ride return planner minted from the clock.
    generation = Math.max(generation + 1, navigation.plan.route.planningGeneration + 1);
    const planningGeneration = generation;

    // RM-6: two reroutes in a row that the rider rode away from → rejoin further on.
    const position = navigation.position.coordinate;
    ignoredInARow =
      lastRejoin !== null &&
      navigation.plan.route.planningGeneration === lastRejoin.planningGeneration &&
      haversine(position, lastRejoin.connectorStart) <= IGNORED_REROUTE_METERS
        ? ignoredInARow + 1
        : 0;
    lastRejoin = null;
    // Riding away from the way to an added stop twice means the rider has changed their mind about it.
    const far = ignoredInARow >= IGNORED_BEFORE_FAR;
    const addedStops = far ? [] : addedStopsAhead(input.route, position);

    if (skip !== undefined && input.route !== undefined) {
      const without = await planSkip({ navigation, intent: loaded.document.intent, route: input.route, skip, addedStops, planningGeneration, signal: input.signal });
      if (without !== null) return without;
    }

    if (input.route !== undefined && input.detour !== undefined && input.followLine !== true) {
      const added = await planStop({
        navigation, intent: loaded.document.intent, route: input.route, detour: input.detour, addedStops, planningGeneration, signal: input.signal,
      });
      if (added !== null) return added;
    }

    if (
      input.route !== undefined &&
      input.detour === undefined &&
      input.followLine !== true &&
      loaded.document.intent.sketch === null
    ) {
      const rejoined = await planRejoin({
        navigation,
        intent: loaded.document.intent,
        route: input.route,
        planningGeneration,
        far,
        addedStops,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        signal: input.signal,
      });
      if (rejoined !== null) {
        lastRejoin = { planningGeneration, connectorStart: position };
        return rejoined;
      }
    }

    // "Head to the start": route only the way to the line's start, then ride
    // the planned line itself. A fresh route shaped through points on the
    // line is free to take other roads between them, so a rider on the
    // planned line could be called off the route (QA-18).
    if (input.followLine === true && input.route !== undefined && input.detour === undefined) {
      const toStart = await planToStart({ navigation, intent: loaded.document.intent, route: input.route, planningGeneration, signal: input.signal, ...(input.day === undefined ? {} : { day: input.day }) });
      if (toStart !== null) return toStart;
    }

    if (addedStops.length > 0) lastRejoin = { planningGeneration, connectorStart: position };
    const detours: readonly RerouteDetour[] = input.followLine === true ? [] : [...addedStops, ...(input.detour === undefined ? [] : [input.detour])];
    const marks = ringsOffMarkedRoads({ places: placesFrom(position, loaded.document.intent), ownLine: input.route?.line ?? input.aheadLine });
    const requestFor = (withoutKept: boolean, withoutMarks = false) => buildRerouteRequest(
      {
        withoutKept,
        currentPosition: position,
        authoredIntent: loaded.document.intent,
        remainingStopIds: navigation.remainingStopIds,
        completedStopIds: navigation.completedStopIds,
        detours,
        aheadLine: input.aheadLine,
        followLine: input.followLine,
      },
      {
        requestId: `reroute-${planningGeneration}`,
        // One answer, fast: a rider waiting at a junction wants the route, not choices.
        includeAlternatives: false,
        profileFor,
        // The rider's own reported spots stay avoided on the way home too.
        extraAvoidRings: [...currentRiderReportRings(), ...(withoutMarks ? [] : marks)],
        resolveGeometry: async (ref) => (await deps.geometry.get(ref))?.payload ?? null,
      },
    );
    let built = await requestFor(false);
    // The stored line of a kept road can be gone from this phone: that road is left out, not the way back.
    if (!built.ok) built = await requestFor(true);
    if (!built.ok) return { status: "unavailable", reason: "constraints-unresolved" };
    deps.provider.beginAttempt({
      rideId: navigation.plan.rideId,
      rideRevision: navigation.plan.rideRevision,
      planningGeneration,
    });
    const usable = (candidate: ProviderCandidate | undefined): candidate is ProviderCandidate => candidate !== undefined && candidate.geometry.length >= 2;
    let chosen = built.throughKept || marks.length > 0
      ? await deps.provider.candidates(withRiderHeading(built.request, navigation), input.signal).then(pickOf, () => undefined)
      : pickOf(await deps.provider.candidates(withRiderHeading(built.request, navigation), input.signal));
    if (input.signal.aborted) throw input.signal.reason;
    if (!usable(chosen) && marks.length > 0) {
      // A road the rider would rather not ride is given up before the way back is, and before a road they keep.
      // Also when nobody answered: off route is no time to ask the harder question again.
      built = await requestFor(!built.throughKept, true);
      if (!built.ok) return { status: "unavailable", reason: "constraints-unresolved" };
      chosen = built.throughKept
        ? await deps.provider.candidates(withRiderHeading(built.request, navigation), input.signal).then(pickOf, () => undefined)
        : pickOf(await deps.provider.candidates(withRiderHeading(built.request, navigation), input.signal));
      if (input.signal.aborted) throw input.signal.reason;
    }
    if (!usable(chosen) && built.throughKept) {
      // A closed road can make the one the rider keeps out of reach. A way back matters more than that road.
      built = await requestFor(true, true);
      if (!built.ok) return { status: "unavailable", reason: "constraints-unresolved" };
      chosen = pickOf(await deps.provider.candidates(withRiderHeading(built.request, navigation), input.signal));
      if (input.signal.aborted) throw input.signal.reason;
    }
    if (!usable(chosen)) return { status: "unavailable", reason: "no-route" };
    // Standing inside an avoided spot, the router starts at the nearest road
    // outside it. A line that starts away from the rider is not a route from
    // here: say so and keep the old one rather than draw a jump.
    const riderHere = navigation.position.coordinate;
    if (
      built.request.avoidPolygons.some((ring) => pointInRing(riderHere, ring)) &&
      haversine(chosen.geometry[0] as Coordinate, riderHere) > START_JUMP_METERS
    ) {
      return { status: "unavailable", reason: "no-route" };
    }
    const stored = await deps.geometry.put(
      { kind: "line", coordinates: chosen.geometry },
      { kind: "route", now: now() },
    );
    const id = candidateId(chosen);
    return deepFreeze({
      status: "planned" as const,
      route: { planningGeneration, routeId: id === null ? newRouteCandidateId() : asRouteCandidateId(id) },
      routeGeometryRef: stored.geometryRef,
      durationSeconds: chosen.durationSeconds,
      distanceMeters: chosen.distanceMeters,
      ...(chosen.instructions === undefined ? {} : { instructions: withStopNames(chosen.instructions, chosen.geometry, detours) }),
    });
  }
}
