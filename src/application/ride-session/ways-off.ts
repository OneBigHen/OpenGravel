/**
 * Ways off a ride, found before they are wanted.
 *
 * A rider who runs late, or hears that a road ahead is shut, has a minute to
 * decide and often no signal. So the way is looked for while there is time: it
 * leaves the ride at a junction still ahead and goes home, or goes around one
 * stretch and comes back. Until the rider takes it, it is only a note, and once
 * its junction is behind them it is gone. Taking one needs no network: it is the
 * ride as planned up to the junction, then the road found before.
 */

import type { GeometryStore } from "@/application/geometry/geometry-store";
import type { RideRepositoryPort } from "@/application/persistence/ride-repository";
import { ringsOffMarkedRoads } from "@/application/persistence/marked-road-repository";
import { currentRiderReportRings } from "@/application/persistence/rider-report-repository";
import { MAX_PROVIDER_AVOID_RINGS, type ProviderCandidate, type ProviderRouteRequest } from "@/application/planner/route-provider";
import { surfaceRunSpans } from "@/application/roads/engine-road-evidence";
import { haversine } from "@/domain/geometry/analysis";
import { isKeptStretch } from "@/domain/road/spans";
import { boundingBoxOf, padBox } from "@/domain/geometry/line-index";
import { newPointId } from "@/domain/ride/ids";
import type { Coordinate, RideDocument, RideIntent, RidePoint } from "@/domain/ride/types";
import type { SessionNavigationState } from "@/domain/ride-session/navigation";
import { newRouteCandidateId } from "@/domain/route/ids";
import type { RouteInstruction } from "@/domain/route/types";
import { deepFreeze } from "@/domain/util/freeze";
import { profileFor } from "@/infrastructure/routing/graphhopper/profiles";

import { closuresChecked, legOf, ON_LINE_METERS, pickOf, plannedRouteOf, surfaceUnknown, turnAlongs, wayBetween, type GuidedRerouteResult, type RerouteBoundRoute } from "./guided-reroute";
import { bearingOf, chainage, connectorProblem, joinLegs, legTurnsBack, nearestAlong, plannedSecondsBetween, pointAlong, sliceRoute, splice, type ConnectorRoute, type PlannedRoute } from "./rejoin-splice";
import { buildRerouteRequest } from "./reroute";
import type { SurfaceKind } from "./surface-ahead";

/** Where a way is wanted: home from about here on the ride, or around one stretch of it. */
export type WayOffAsk =
  | { readonly kind: "home"; readonly atMeters: number }
  | { readonly kind: "around"; readonly fromMeters: number; readonly toMeters: number; readonly avoid: readonly (readonly Coordinate[])[] };

export interface WayOff {
  readonly kind: WayOffAsk["kind"];
  /** Along the ride: the last of the road the way still shares with it. */
  readonly leaveMeters: number;
  /** Along the ride, where the way comes back onto it; `null` when it goes home. */
  readonly meetMeters: number | null;
  /** The road to turn onto; `null` when it has no name. */
  readonly road: string | null;
  readonly leg: ConnectorRoute;
  /** What it adds to the ride, in seconds and metres; less than zero is sooner, or shorter. */
  readonly addedSeconds: number;
  readonly addedMeters: number;
  /** False when nobody answered for closures on it: never shown as clear. */
  readonly closureChecked: boolean;
  /** What the rider asked for on the piece of the ride it leaves out: stops still to come, and a kept road. */
  readonly skips: readonly string[];
  /** Metres of it not on pavement, and metres nobody measured; `null` when the answer has no surfaces. */
  readonly surface: { readonly unpavedMeters: number; readonly unknownMeters: number } | null;
  readonly checkedAtMs: number;
}

/** A turn needs hearing, looking and braking for: nearer than this it is as good as passed. */
const REACTION_SECONDS = 8;
const REACTION_MIN_METERS = 120;
/** The way starts this far before its turn, so the turn itself is announced. */
const BEFORE_TURN_METERS = 60;
/** The way is on the ride this close to it: they come from the same map, so a road beside it is another road. */
const SHARED_METERS = 5;
/** The router is asked from this far before a shut stretch to this far after it, then from further. */
const REACHES: readonly number[] = [1_200, 4_000];
/** Saving less than this is not worth giving up the ride for. */
const MIN_SAVED_SECONDS = 15 * 60;
/** A way around that adds more than this is another ride. */
const MAX_ADDED_METERS = 40_000;
/** Spots along one stretch to stay off. */
const MAX_SPOTS = 12;
/** A way that is back here on the ride so soon has turned round. */
const BEHIND_METERS = 250;
const FURTHER_METERS = 2_000;
/** What the router says when it looked and there is none. */
const NO_SUCH_WAY: ReadonlySet<unknown> = new Set(["no-route", "constraint-conflict"]);

/** Whether the rider can still take it: its junction is far enough ahead to act on. */
export function stillAhead(way: Pick<WayOff, "leaveMeters">, alongMeters: number, speedMps: number | null): boolean {
  return way.leaveMeters - alongMeters > Math.max(REACTION_MIN_METERS, Math.max(0, speedMps ?? 0) * REACTION_SECONDS);
}

/** Where on the ride the rider turns off: a road has to be open up to here. */
export const turnOffAt = (way: Pick<WayOff, "leaveMeters">): number => way.leaveMeters + BEFORE_TURN_METERS;

/** Under this there is nothing left worth cutting short. */
const LEAST_LEFT_METERS = 25_000;
/** The ride ends where it began: that is home. */
const HOME_METERS = 1_500;

/** Where along the rest of a ride an early way home is looked for, the nearest first. */
export function homeAsks(route: Pick<RerouteBoundRoute, "line">, alongMeters: number): readonly WayOffAsk[] {
  const left = (chainage(route.line).at(-1) ?? 0) - alongMeters;
  return left < LEAST_LEFT_METERS ? [] : [0.1, 0.25, 0.45, 0.65].map((share) => ({ kind: "home" as const, atMeters: alongMeters + share * left }));
}

/**
 * The part of the router's way that is not the ride: from just before it turns
 * off. Its first stretch is the ride's own road, and that is already planned.
 */
function fromItsTurn(leg: ConnectorRoute, planned: PlannedRoute, chain: readonly number[], fromMeters: number): { readonly leg: ConnectorRoute; readonly leaveMeters: number; readonly road: string | null } | null {
  const legChain = chainage(leg.geometry);
  let along = fromMeters;
  let turn = 0;
  for (let index = 0; index < leg.geometry.length; index += 1) {
    const point = leg.geometry[index]!;
    const next = nearestAlong(planned.geometry, chain, point, along, along + (legChain[index]! - legChain[Math.max(0, index - 1)]!) * 1.2 + 50);
    if (haversine(pointAlong(planned.geometry, chain, next).coordinate, point) > SHARED_METERS) break;
    [along, turn] = [next, index];
  }
  // The whole way is on the ride (it is the ride), or it turns off where it starts: there is no junction to name.
  if (turn >= leg.geometry.length - 1 || legChain[turn]! < BEFORE_TURN_METERS) return null;
  const start = legChain[turn]! - BEFORE_TURN_METERS;
  const last = leg.geometry.length - 1;
  const cut = sliceRoute(leg as PlannedRoute, pointAlong(leg.geometry, legChain, start), pointAlong(leg.geometry, legChain, legChain[last]!));
  if (cut === null || cut.instructions === undefined) return null;
  const arrive: RouteInstruction = { text: "Arrive", type: "finish", geometryIndex: cut.geometry.length - 1, distanceMeters: 0, durationSeconds: 0 };
  const road = (leg.instructions ?? []).find((step) => step.type !== "finish" && step.type !== "arrive" && (step.geometryIndex ?? -1) >= turn)?.roadName;
  return { leg: { ...cut, instructions: [...cut.instructions, arrive] }, leaveMeters: along - BEFORE_TURN_METERS, road: road === undefined || road.trim() === "" ? null : road };
}

/** A place is on a road this close to it. */
const AT_PLACE_METERS = 60;

/** The rider's stops still to come, and roads they keep, that lie on the piece left out and not on the way instead. */
function leftOut(intent: RideIntent, remaining: readonly string[], line: readonly Coordinate[], chain: readonly number[], from: number, until: number, leg: ConnectorRoute): readonly string[] {
  const legChain = chainage(leg.geometry);
  const missed = (place: Coordinate): boolean => {
    const there = nearestAlong(line, chain, place, from, until);
    if (haversine(pointAlong(line, chain, there).coordinate, place) > AT_PLACE_METERS || there <= from + BEFORE_TURN_METERS || there >= until - 1) return false;
    return haversine(pointAlong(leg.geometry, legChain, nearestAlong(leg.geometry, legChain, place, 0, legChain.at(-1)!)).coordinate, place) > AT_PLACE_METERS;
  };
  return [
    ...intent.stops.filter(({ id, coordinate }) => remaining.includes(id) && missed(coordinate)).map(({ label }) => label ?? "a stop"),
    ...intent.roadSpans.filter((span) => isKeptStretch(span) && span.anchorRefs.some(missed)).map(({ label }) => label ?? "your kept road"),
  ];
}

/** The way with the surfaces the answer measured on it. */
function measured(candidate: ProviderCandidate): ConnectorRoute {
  const runs = surfaceRunSpans(candidate.assessment?.evidence.surfaceMix);
  return { ...legOf(candidate), ...(runs === null ? {} : { surfaceRuns: runs }) };
}

function surfaceOf({ surfaceRuns, distanceMeters }: ConnectorRoute): WayOff["surface"] {
  if (surfaceRuns === undefined) return null;
  const on = (kinds: readonly SurfaceKind[]): number => surfaceRuns.reduce((sum, run) => (kinds.includes(run.kind) ? sum + run.to - run.from : sum), 0);
  // What no run covers was not measured either.
  return { unpavedMeters: on(["gravel", "dirt"]), unknownMeters: on(["unknown"]) + Math.max(0, distanceMeters - on(["gravel", "dirt", "unknown", "paved"])) };
}

/** The ride on this way, from where the rider is on it: nothing here asks anybody. `null` once it is too late. */
export function rideOnWay(planned: PlannedRoute, alongMeters: number, way: Pick<WayOff, "leg" | "leaveMeters" | "meetMeters">): PlannedRoute | null {
  const chain = chainage(planned.geometry);
  const [here, leave] = [pointAlong(planned.geometry, chain, alongMeters), pointAlong(planned.geometry, chain, way.leaveMeters)];
  // What one side measured is kept, and the other side is unknown: never dropped, never borrowed.
  const ride = planned.surfaceRuns !== undefined || way.leg.surfaceRuns === undefined ? planned : { ...planned, ...surfaceUnknown(planned), instructions: planned.instructions };
  const head = sliceRoute(ride, here, leave);
  const leg = ride.surfaceRuns === undefined || way.leg.surfaceRuns !== undefined ? way.leg : surfaceUnknown(way.leg);
  const joined = head === null ? null : joinLegs(head, leg, true);
  if (joined === null || joined.instructions === undefined) return null;
  if (way.meetMeters === null) return { ...joined, instructions: joined.instructions };
  return splice(joined, ride, pointAlong(planned.geometry, chain, way.meetMeters));
}

/** Pieces off pavement this close together are one stretch to a rider. */
const LOOSE_JOIN_METERS = 1_000;
/** Shorter than this is ridden before a way around it is worth reading. */
const LOOSE_MIN_METERS = 400;
/** Farther off than this it is not news yet. */
const LOOSE_AHEAD_METERS = 16_000;
const SPOT_METERS = 12;

/** The next stretch off pavement, once it is worth deciding about. Roads nobody measured are not in it, and not promised to be paved. */
export function unpavedAhead(runs: readonly { readonly from: number; readonly to: number; readonly kind: SurfaceKind }[], alongMeters: number): { readonly fromMeters: number; readonly toMeters: number } | null {
  let found: { fromMeters: number; toMeters: number } | null = null;
  for (const { from, to, kind } of runs) {
    if ((kind !== "gravel" && kind !== "dirt") || to <= alongMeters) continue;
    if (found === null || (found.toMeters - found.fromMeters < LOOSE_MIN_METERS && from - found.toMeters >= LOOSE_JOIN_METERS)) found = { fromMeters: from, toMeters: to };
    else if (from - found.toMeters < LOOSE_JOIN_METERS) found.toMeters = to;
    else break;
  }
  // Already on it there is nothing left to go around.
  if (found === null || found.toMeters - found.fromMeters < LOOSE_MIN_METERS || found.fromMeters <= alongMeters || found.fromMeters - alongMeters > LOOSE_AHEAD_METERS) return null;
  return found;
}

/** Spots along a stretch the router has to stay off, to go around all of it. */
export function spotsAlong(line: readonly Coordinate[], { fromMeters, toMeters }: { readonly fromMeters: number; readonly toMeters: number }): readonly (readonly Coordinate[])[] {
  const chain = chainage(line);
  const [from, to] = [fromMeters + 60, toMeters - 60];
  const count = Math.max(1, Math.min(MAX_SPOTS, Math.ceil((to - from) / 250)));
  return Array.from({ length: count }, (_, index) => squareAround(pointAlong(line, chain, from + ((to - from) * (index + 0.5)) / count).coordinate));
}

function squareAround(point: Coordinate): readonly Coordinate[] {
  const { west, south, east, north } = padBox(boundingBoxOf([point]), SPOT_METERS);
  return [{ lon: west, lat: south }, { lon: east, lat: south }, { lon: east, lat: north }, { lon: west, lat: north }, { lon: west, lat: south }];
}

/** A recording keeps no places, only its trace: it starts and ends where that does. */
function betweenItsEnds(document: RideDocument, line: readonly Coordinate[]): RideDocument {
  const end = (kind: "start" | "finish", { lon, lat }: Coordinate): RidePoint => ({ id: newPointId(), kind, coordinate: { lon, lat }, provenance: { type: "derived", reason: "Ridden ride endpoint" } });
  return { ...document, intent: { ...document.intent, start: end("start", line[0]!), finish: end("finish", line.at(-1)!) } };
}

export interface WaysOff {
  /** `null` when there is none worth having; throws when nobody answered. Asks the router. */
  find(input: { readonly navigation: SessionNavigationState; readonly route: RerouteBoundRoute; readonly ask: WayOffAsk; readonly signal: AbortSignal }): Promise<WayOff | null>;
  /** Every early way home on a whole ride, before it is ridden, one place at a time. One nobody answered for is passed over. */
  homes(input: { readonly document: RideDocument; readonly route: Omit<RerouteBoundRoute, "alongMeters">; readonly found: (way: WayOff) => void; readonly signal: AbortSignal }): Promise<void>;
  /** The ride on a way found before, ready to be bound. Asks nobody. */
  take(input: { readonly navigation: SessionNavigationState; readonly route: RerouteBoundRoute; readonly way: WayOff }): Promise<GuidedRerouteResult>;
}

export function createWaysOff(deps: {
  readonly rides: RideRepositoryPort;
  readonly geometry: GeometryStore;
  readonly provider: {
    beginAttempt(identity: { readonly rideId: string; readonly rideRevision: number; readonly planningGeneration: number }): void;
    candidates(request: ProviderRouteRequest, signal: AbortSignal): Promise<{ readonly candidates: readonly ProviderCandidate[] }>;
  };
  readonly now?: () => string;
}): WaysOff {
  const now = deps.now ?? (() => new Date().toISOString());
  let attempt = 0;
  const readRide = async ({ plan }: SessionNavigationState): Promise<RideDocument> => {
    const loaded = await deps.rides.loadRide(plan.rideId);
    if (loaded === null || !loaded.ok || loaded.document.revision !== plan.rideRevision) throw new Error("This ride could not be read.");
    return loaded.document;
  };

  const look = async ({ rideId, revision, intent }: RideDocument, remainingStopIds: readonly string[], route: RerouteBoundRoute, ask: WayOffAsk, signal: AbortSignal): Promise<WayOff | null> => {
    // Whatever keeps this from looking is not the same as having looked: it throws, and never reads as "there is none".
    const planned = plannedRouteOf(route);
    if (planned === null) throw new Error("This ride has no turns to join a way to.");
    const line = route.line;
    const chain = chainage(line);
    const total = chain.at(-1)!;
    // "Home" is where a loop ends. A ride to somewhere else has its own finish, and nobody asked to turn it round.
    const home = intent.start?.coordinate;
    if (ask.kind === "home" && (home === undefined || haversine(home, line.at(-1)!) > HOME_METERS)) return null;
    attempt += 1;
    // The ride's own bike, limits and avoided places; not its stops and kept roads, which this leaves out on purpose.
    const built = await buildRerouteRequest(
      { currentPosition: line[0]!, authoredIntent: { ...intent, stops: [], shaping: [], sketch: null, roadSpans: intent.roadSpans.filter(({ mode }) => mode === "avoid") }, remainingStopIds: [], completedStopIds: [] },
      { requestId: `way-off-${attempt}`, includeAlternatives: false, profileFor, extraAvoidRings: currentRiderReportRings(), resolveGeometry: async (ref) => (await deps.geometry.get(ref))?.payload ?? null },
    );
    if (!built.ok) throw new Error("A way could not be asked for on this ride's terms.");
    const marks = ringsOffMarkedRoads({ places: [line[0]!, line.at(-1)!], ownLine: line });
    const turns = turnAlongs(planned, chain);
    const offTurn = (along: number, step: number): number => turns.reduce((at, turn) => (Math.abs(at - turn) < BEFORE_TURN_METERS ? turn + step : at), along);
    const seconds = plannedSecondsBetween(planned);

    type Answer = WayOff | "turns-round" | "no-road" | null;
    /** A way over a road the rider would rather not ride beats none at all; it is only asked for when there is no other. */
    const way = async (name: string, from: number, meet: number | null, stayOff: readonly (readonly Coordinate[])[]): Promise<Exclude<Answer, "no-road">> => {
      const first = await wayOffRoads(name, from, meet, stayOff, marks);
      if (marks.length === 0 || signal.aborted || !(first === "no-road" || (first === null && ask.kind === "around"))) return first === "no-road" ? null : first;
      const second = await wayOffRoads(name, from, meet, stayOff, []);
      return second === "no-road" ? null : second;
    };
    const wayOffRoads = async (name: string, from: number, meet: number | null, stayOff: readonly (readonly Coordinate[])[], alsoOff: readonly (readonly Coordinate[])[]): Promise<Answer> => {
      const [leave, target] = [pointAlong(line, chain, from), pointAlong(line, chain, meet ?? total)];
      const request = wayBetween(built.request, name, leave.coordinate, target.coordinate);
      deps.provider.beginAttempt({ rideId, rideRevision: revision, planningGeneration: Date.now() });
      const candidate = await deps.provider.candidates({
        ...request,
        originHeadingDegrees: bearingOf(line[leave.segmentIndex]!, line[leave.segmentIndex + 1]!),
        avoidPolygons: [...[...request.avoidPolygons, ...alsoOff].slice(0, MAX_PROVIDER_AVOID_RINGS - stayOff.length), ...stayOff],
      }, signal).then(pickOf, (caught: unknown) => {
        // "There is no such road" is an answer. Silence is not, and is never passed off as one.
        if (NO_SUCH_WAY.has((caught as { readonly code?: unknown } | null)?.code)) return undefined;
        throw caught;
      });
      if (signal.aborted) return null;
      if (candidate === undefined) return "no-road";
      const whole = measured(candidate);
      if (whole.geometry.length < 2 || haversine(whole.geometry[0]!, leave.coordinate) > ON_LINE_METERS) return null;
      const soon = pointAlong(whole.geometry, chainage(whole.geometry), BEHIND_METERS).coordinate;
      if (leave.alongMeters - nearestAlong(line, chain, soon, leave.alongMeters - BEHIND_METERS, leave.alongMeters + BEHIND_METERS) > BEHIND_METERS / 4) return "turns-round";
      if (legTurnsBack(whole)) return null;
      if (meet === null ? haversine(whole.geometry.at(-1)!, target.coordinate) > ON_LINE_METERS : connectorProblem(whole, line, target) !== null) return null;
      const found = fromItsTurn(whole, planned, chain, leave.alongMeters);
      if (found === null || (ask.kind === "around" && turnOffAt(found) >= ask.fromMeters)) return null;
      const until = meet ?? total;
      const result: WayOff = {
        kind: ask.kind, leaveMeters: found.leaveMeters, meetMeters: meet, road: found.road, leg: found.leg,
        addedSeconds: found.leg.durationSeconds - seconds(found.leaveMeters, until),
        addedMeters: found.leg.distanceMeters - (until - found.leaveMeters),
        closureChecked: closuresChecked(candidate), skips: leftOut(intent, remainingStopIds, line, chain, found.leaveMeters, until, found.leg), surface: surfaceOf(found.leg), checkedAtMs: Date.parse(now()),
      };
      const worthIt = ask.kind === "home" ? -result.addedSeconds >= MIN_SAVED_SECONDS : result.addedMeters <= MAX_ADDED_METERS;
      // What cannot be joined to the ride exactly is never offered.
      return worthIt && rideOnWay(planned, Math.max(0, result.leaveMeters - 500), result) !== null ? deepFreeze(result) : null;
    };

    if (ask.kind === "home") {
      // Often the quickest way home is to turn round on the spot. Nobody is told to do that:
      // with the road behind shut off it has to be a junction ahead, here or a little further on.
      for (const [name, on, shut] of [["home", 0, false], ["home-ahead", 0, true], ["home-further", FURTHER_METERS, true]] as const) {
        const from = offTurn(Math.min(ask.atMeters + on, total - FURTHER_METERS), -BEFORE_TURN_METERS * 3);
        const found = await way(name, from, null, shut ? [squareAround(pointAlong(line, chain, Math.max(0, from - BEHIND_METERS)).coordinate)] : []);
        if (found !== "turns-round") return found;
      }
      return null;
    }
    const earliest = Math.max(0, route.alongMeters + REACTION_MIN_METERS);
    for (const reach of REACHES) {
      const [from, to] = [offTurn(Math.max(earliest, ask.fromMeters - reach), -BEFORE_TURN_METERS * 2), offTurn(Math.min(total - 300, ask.toMeters + reach), BEFORE_TURN_METERS)];
      if (from >= ask.fromMeters || to <= ask.toMeters) continue;
      const found = await way(`around-${reach}`, from, to, ask.avoid);
      if (signal.aborted) return null;
      if (found !== null && found !== "turns-round") return found;
    }
    return null;
  };

  return {
    find: async ({ navigation, route, ask, signal }) => look(await readRide(navigation), navigation.remainingStopIds, route, ask, signal),

    async homes({ document, route, found, signal }) {
      const whole = { ...route, alongMeters: 0 };
      const ride = document.intent.start === null ? betweenItsEnds(document, route.line) : document;
      for (const ask of homeAsks(whole, 0)) {
        const way = await look(ride, ride.intent.stops.map(({ id }) => id), whole, ask, signal).catch(() => null);
        if (signal.aborted) return;
        if (way !== null) found(way);
      }
    },

    async take({ navigation, route, way }) {
      const planned = plannedRouteOf(route);
      const position = navigation.position.coordinate;
      if (navigation.activity !== "guided" || navigation.plan.route === null) return { status: "unavailable", reason: "not-guided" };
      if (navigation.position.quality !== "fresh-good" || position === null) return { status: "unavailable", reason: "gps" };
      if (planned === null || !stillAhead(way, route.alongMeters, navigation.position.speedMps)) return { status: "unavailable", reason: "no-route" };
      const chain = chainage(route.line);
      const here = nearestAlong(route.line, chain, position, route.alongMeters, way.leaveMeters);
      if (haversine(pointAlong(route.line, chain, here).coordinate, position) > ON_LINE_METERS) return { status: "unavailable", reason: "no-route" };
      const whole = rideOnWay(planned, here, way);
      if (whole === null) return { status: "unavailable", reason: "no-route" };
      const stored = await deps.geometry.put({ kind: "line", coordinates: whole.geometry }, { kind: "route", now: now() });
      return deepFreeze({
        status: "planned" as const,
        route: { planningGeneration: Math.max(Date.now(), navigation.plan.route.planningGeneration + 1), routeId: newRouteCandidateId() },
        routeGeometryRef: stored.geometryRef,
        durationSeconds: whole.durationSeconds,
        distanceMeters: whole.distanceMeters,
        instructions: whole.instructions,
        ...(whole.speedLimits === undefined ? {} : { speedLimits: whole.speedLimits }),
        ...(whole.surfaceRuns === undefined ? {} : { surfaceRuns: whole.surfaceRuns }),
      });
    },
  };
}
