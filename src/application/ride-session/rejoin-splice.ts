/**
 * Miss a turn and get put back on the same ride (RM-6, ROUTING-MASTER §7).
 *
 * A reroute used to plan the whole rest of the ride again, so the line the
 * rider chose (a loop, a detour through a good road) could change after one
 * wrong turn. Here only the way back is new:
 *
 * 1. `rejoinTargets` picks up to three points on the planned line ahead.
 * 2. The caller asks the router for one short "connector" to each.
 * 3. `chooseRejoin` takes the earliest connector that needs no U-turn, unless a
 *    later one saves more time than the good miles it skips are worth.
 * 4. `splice` joins that connector to the planned line, which is kept exactly,
 *    with its turn list, speed limits and surface runs moved to the new indices.
 *
 * Everything here is pure geometry and arithmetic. When a splice cannot be made
 * exact (a connector arriving at a turn, a missing instruction index, a road
 * name that does not match on a stretch off the planned line), `splice` returns null and the caller falls back to
 * a full replan. It never approximates.
 */

import { nearestOnLine } from "@/application/map/ride-camera";
import { haversine } from "@/domain/geometry/analysis";
import { measureRoadBends } from "@/domain/geometry/road-bends";
import type { Coordinate } from "@/domain/ride/types";
import type { RouteInstruction, SpeedLimitSpan } from "@/domain/route/types";

import type { SurfaceRunSpan } from "./surface-ahead";

/** How far beyond the rider's nearest point ahead the three targets sit. */
export const REJOIN_OFFSETS_METERS: readonly number[] = [800, 3_000, 8_000];
/** After two ignored reroutes in a row the targets start further on. */
export const REJOIN_FAR_OFFSETS_METERS: readonly number[] = [3_000, 5_000, 8_000];
/** No target this close to the finish: the finish is right there. */
export const REJOIN_FINISH_CLEARANCE_METERS = 300;
/** A target clears a reported or avoided spot by at least this much. */
export const REJOIN_RING_CLEARANCE_METERS = 300;
/** A target this close to a planned turn moves on past it: the join is never a maneuver. */
export const REJOIN_TURN_CLEARANCE_METERS = 40;
/** A connector must end this close to its target to count as back on the line. */
export const REJOIN_JOIN_TOLERANCE_METERS = 30;
/** Arriving this far off the line's own direction means joining against it. */
export const REJOIN_MAX_ARRIVAL_DEGREES = 35;
/** A turn sharper than this inside a connector is a U-turn, whatever its text says. */
const REVERSAL_DEGREES = 160;
/**
 * The trade the Curvy pick already makes (`geometryFunUtility` in
 * `geometry-fun.ts`): one good kilometre is worth about 17 minutes (0.06 km per
 * minute). For dirt rides the same rate is spent on dirt metres.
 */
export const GOOD_KM_PER_MINUTE = 0.06;

// ---------------------------------------------------------------------------
// Line helpers

/** Cumulative metres at each vertex of `line`. */
export function chainage(line: readonly Coordinate[]): readonly number[] {
  const out = [0];
  for (let index = 1; index < line.length; index += 1) {
    out.push((out[index - 1] as number) + haversine(line[index - 1] as Coordinate, line[index] as Coordinate));
  }
  return out;
}

function lerp(from: Coordinate, to: Coordinate, fraction: number): Coordinate {
  return { lon: from.lon + (to.lon - from.lon) * fraction, lat: from.lat + (to.lat - from.lat) * fraction };
}

/** Degrees clockwise of north, on a local flat projection (fine at segment scale). */
export function bearingOf(from: Coordinate, to: Coordinate): number {
  const cos = Math.cos(((from.lat + to.lat) / 2) * (Math.PI / 180));
  const degrees = (Math.atan2((to.lon - from.lon) * cos, to.lat - from.lat) * 180) / Math.PI;
  return (degrees + 360) % 360;
}

export function angleBetween(first: number, second: number): number {
  const difference = Math.abs((((first - second) % 360) + 360) % 360);
  return difference > 180 ? 360 - difference : difference;
}

/** A point on the line: on segment `segmentIndex` → `segmentIndex + 1`, `fraction` of the way. */
export interface LinePoint {
  readonly coordinate: Coordinate;
  readonly alongMeters: number;
  readonly segmentIndex: number;
  /** In (0, 1]. 1 means the point is vertex `segmentIndex + 1` itself. */
  readonly fraction: number;
}

/** The point `alongMeters` along the line (clamped to it). */
export function pointAlong(line: readonly Coordinate[], chain: readonly number[], alongMeters: number): LinePoint {
  const total = chain.at(-1) ?? 0;
  const target = Math.min(total, Math.max(0, alongMeters));
  for (let index = 1; index < line.length; index += 1) {
    const end = chain[index] as number;
    if (end + 1e-9 >= target) {
      const start = chain[index - 1] as number;
      const length = end - start;
      const fraction = length <= 0 ? 1 : Math.min(1, Math.max(0, (target - start) / length));
      if (fraction === 0 && index > 1) {
        // Exactly on vertex index - 1: it is the end of the previous segment.
        return { coordinate: line[index - 1] as Coordinate, alongMeters: start, segmentIndex: index - 2, fraction: 1 };
      }
      const exact = fraction >= 1 - 1e-12;
      return {
        coordinate: exact ? (line[index] as Coordinate) : lerp(line[index - 1] as Coordinate, line[index] as Coordinate, fraction),
        alongMeters: exact ? end : target,
        segmentIndex: index - 1,
        fraction: exact ? 1 : fraction,
      };
    }
  }
  const last = Math.max(0, line.length - 2);
  return { coordinate: line[line.length - 1] as Coordinate, alongMeters: total, segmentIndex: last, fraction: 1 };
}

/**
 * Where `point` projects onto the line, searching only `fromMeters` to
 * `toMeters` along it. Returns metres along the line.
 */
export function nearestAlong(
  line: readonly Coordinate[],
  chain: readonly number[],
  point: Coordinate,
  fromMeters = 0,
  toMeters = Number.POSITIVE_INFINITY,
): number {
  let best = Math.max(0, fromMeters);
  let bestDistance = Number.POSITIVE_INFINITY;
  const cos = Math.cos(point.lat * (Math.PI / 180));
  for (let index = 1; index < line.length; index += 1) {
    const start = chain[index - 1] as number;
    const end = chain[index] as number;
    if (end < fromMeters || start > toMeters) continue;
    const a = line[index - 1] as Coordinate;
    const b = line[index] as Coordinate;
    const dx = (b.lon - a.lon) * cos;
    const dy = b.lat - a.lat;
    const lengthSquared = dx * dx + dy * dy;
    const raw = lengthSquared === 0 ? 0 : (((point.lon - a.lon) * cos) * dx + (point.lat - a.lat) * dy) / lengthSquared;
    let fraction = Math.min(1, Math.max(0, raw));
    let along = start + (end - start) * fraction;
    if (along < fromMeters || along > toMeters) {
      along = Math.min(toMeters, Math.max(fromMeters, along));
      fraction = end === start ? 0 : (along - start) / (end - start);
    }
    const distance = haversine(point, lerp(a, b, fraction));
    if (distance < bestDistance) {
      bestDistance = distance;
      best = along;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Rings

function insideRing(point: Coordinate, ring: readonly Coordinate[]): boolean {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const a = ring[index] as Coordinate;
    const b = ring[previous] as Coordinate;
    if ((a.lat > point.lat) !== (b.lat > point.lat) &&
      point.lon < ((b.lon - a.lon) * (point.lat - a.lat)) / (b.lat - a.lat) + a.lon) {
      inside = !inside;
    }
  }
  return inside;
}

/** Parameter t in [0, 1] along p→q where it crosses a→b, or null. */
function crossing(p: Coordinate, q: Coordinate, a: Coordinate, b: Coordinate): number | null {
  const rx = q.lon - p.lon, ry = q.lat - p.lat, sx = b.lon - a.lon, sy = b.lat - a.lat;
  const denominator = rx * sy - ry * sx;
  if (denominator === 0) return null;
  const t = ((a.lon - p.lon) * sy - (a.lat - p.lat) * sx) / denominator;
  const u = ((a.lon - p.lon) * ry - (a.lat - p.lat) * rx) / denominator;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

/**
 * The stretch of the line, after `fromMeters`, that lies in or touches the
 * ring: its first and last metres along the line, or null when the line ahead
 * stays clear of it.
 */
export function ringSpanAlong(
  line: readonly Coordinate[],
  chain: readonly number[],
  ring: readonly Coordinate[],
  fromMeters = 0,
): { readonly firstMeters: number; readonly lastMeters: number } | null {
  if (ring.length < 3) return null;
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  const mark = (along: number): void => {
    if (along < fromMeters) return;
    first = Math.min(first, along);
    last = Math.max(last, along);
  };
  const start = pointAlong(line, chain, fromMeters);
  if (insideRing(start.coordinate, ring)) mark(fromMeters);
  for (let index = 1; index < line.length; index += 1) {
    const a = line[index - 1] as Coordinate;
    const b = line[index] as Coordinate;
    const from = chain[index - 1] as number;
    const to = chain[index] as number;
    if (to < fromMeters) continue;
    if (insideRing(b, ring)) mark(to);
    for (let edge = 0; edge < ring.length; edge += 1) {
      const t = crossing(a, b, ring[edge] as Coordinate, ring[(edge + 1) % ring.length] as Coordinate);
      if (t !== null) mark(from + (to - from) * t);
    }
  }
  return Number.isFinite(first) ? { firstMeters: first, lastMeters: last } : null;
}

/** Whether `point` is inside the ring. */
export function pointInRing(point: Coordinate, ring: readonly Coordinate[]): boolean {
  return ring.length >= 3 && insideRing(point, ring);
}

/** How far back along the line the way out of a reported spot is looked for. */
export const TURN_AROUND_MAX_METERS = 400;
/** Clear of the spot by this much before the new road starts. */
const TURN_AROUND_MARGIN_METERS = 10;
/** The rider must be on the line (this close) for the road behind them to be used. */
const TURN_AROUND_ON_LINE_METERS = 40;
/** Speed assumed for the short ride back out of the spot. */
const TURN_AROUND_SPEED_MPS = 6;

export interface TurnAround {
  /** The rider, then the ridden line backwards to the first point clear of the spot. */
  readonly geometry: readonly Coordinate[];
  readonly meters: number;
  readonly seconds: number;
  /** Where the new road starts: on the planned line, behind the rider, outside every ring. */
  readonly anchor: Coordinate;
}

/**
 * A rider standing inside a reported spot cannot start a new route there: the
 * router would start it at the nearest road outside the spot, a jump from the
 * rider. The road the rider just rode is real, so the way out is that road
 * backwards to the first point clear of the spot. Null when the rider is not
 * on the planned line or the line is not clear of the spot within reach.
 */
export function turnAroundOutOf(
  line: readonly Coordinate[],
  chain: readonly number[],
  position: Coordinate,
  fromAlongMeters: number,
  rings: readonly (readonly Coordinate[])[],
): TurnAround | null {
  const here = pointAlong(line, chain, fromAlongMeters);
  if (haversine(here.coordinate, position) > TURN_AROUND_ON_LINE_METERS) return null;
  const around = rings.filter((ring) => pointInRing(position, ring));
  if (around.length === 0) return null;
  const clear = (point: Coordinate): boolean => !around.some((ring) => pointInRing(point, ring));
  let along = here.alongMeters;
  const floor = Math.max(0, here.alongMeters - TURN_AROUND_MAX_METERS);
  let found: number | null = null;
  while (along > floor) {
    along = Math.max(floor, along - 5);
    if (clear(pointAlong(line, chain, along).coordinate)) {
      found = Math.max(0, along - TURN_AROUND_MARGIN_METERS);
      break;
    }
  }
  if (found === null) return null;
  return turnAroundTo(line, chain, position, fromAlongMeters, found, around);
}

/**
 * The rider, then the ridden line backwards to `toAlongMeters`. With `rings`
 * the end must be clear of them. Null when it would be no distance at all.
 */
export function turnAroundTo(
  line: readonly Coordinate[],
  chain: readonly number[],
  position: Coordinate,
  fromAlongMeters: number,
  toAlongMeters: number,
  rings: readonly (readonly Coordinate[])[] = [],
): TurnAround | null {
  const here = pointAlong(line, chain, fromAlongMeters);
  const anchor = pointAlong(line, chain, Math.min(toAlongMeters, here.alongMeters));
  if (rings.some((ring) => pointInRing(anchor.coordinate, ring))) return null;
  const back: Coordinate[] = [position, here.coordinate];
  for (let index = here.segmentIndex; index > anchor.segmentIndex; index -= 1) back.push(line[index] as Coordinate);
  back.push(anchor.coordinate);
  const geometry = back.filter((point, index) => index === 0 || haversine(point, back[index - 1] as Coordinate) > 0.5);
  const meters = chainage(geometry).at(-1) ?? 0;
  if (geometry.length < 2 || meters < 1) return null;
  return { geometry, meters, seconds: meters / TURN_AROUND_SPEED_MPS, anchor: anchor.coordinate };
}

/**
 * The way out of the spot followed by the router's way from there: one
 * connector. Its first instruction is the turn-around and carries the
 * router's own first stretch, so every metre still has an instruction.
 */
export function connectorAfterTurnAround(turn: TurnAround, connector: ConnectorRoute): ConnectorRoute | null {
  const instructions = connector.instructions ?? [];
  const first = instructions[0];
  if (first === undefined || first.geometryIndex === undefined || first.geometryIndex !== 0) return null;
  const offset = turn.geometry.length - 1;
  const rest = instructions.slice(1);
  const merged: RouteInstruction = {
    text: "Turn around",
    type: "uturn",
    maneuver: "uturn",
    distanceMeters: turn.meters + first.distanceMeters,
    durationSeconds: turn.seconds + first.durationSeconds,
    geometryIndex: 0,
    ...(first.roadName === undefined ? {} : { roadName: first.roadName }),
  };
  return {
    geometry: [...turn.geometry, ...connector.geometry.slice(1)],
    distanceMeters: turn.meters + connector.distanceMeters,
    durationSeconds: turn.seconds + connector.durationSeconds,
    instructions: [merged, ...rest.map((instruction) => ({ ...instruction, geometryIndex: (instruction.geometryIndex as number) + offset }))],
    ...(connector.speedLimits === undefined ? {} : {
      speedLimits: connector.speedLimits.map((span) => ({ ...span, fromIndex: span.fromIndex + offset, toIndex: span.toIndex + offset })),
    }),
  };
}

// ---------------------------------------------------------------------------
// 1. Targets

export interface RejoinTargetOptions {
  /** The rider's nearest point on the line ahead, in metres along it. */
  readonly fromAlongMeters: number;
  /** The next stop still to visit, in metres along the line: no target beyond it. */
  readonly nextStopAlongMeters?: number | null;
  /** Reported spots and avoid areas: no target inside one, and none before one on the line ahead. */
  readonly blockedRings?: readonly (readonly Coordinate[])[];
  /** Metres along the line of every planned turn: a target never sits on one. */
  readonly turnAlongMeters?: readonly number[];
  /** Start the targets further on (the rider ignored two reroutes in a row). */
  readonly far?: boolean;
}

/**
 * Up to three rejoin points on the line ahead, in riding order.
 *
 * Never beyond the next stop still to visit, never within 300 m of the finish,
 * and never at or before a blocked spot on the line ahead: the kept part of the
 * ride must not run through one.
 */
export function rejoinTargets(line: readonly Coordinate[], options: RejoinTargetOptions): readonly LinePoint[] {
  if (line.length < 2) return [];
  const chain = chainage(line);
  const total = chain.at(-1) as number;
  const from = Math.max(0, options.fromAlongMeters);
  const ceiling = Math.min(
    total - REJOIN_FINISH_CLEARANCE_METERS,
    options.nextStopAlongMeters === null || options.nextStopAlongMeters === undefined ? Number.POSITIVE_INFINITY : options.nextStopAlongMeters,
  );
  let floor = from;
  for (const ring of options.blockedRings ?? []) {
    const span = ringSpanAlong(line, chain, ring, from);
    if (span !== null) floor = Math.max(floor, span.lastMeters + REJOIN_RING_CLEARANCE_METERS);
  }
  const offsets = options.far === true ? REJOIN_FAR_OFFSETS_METERS : REJOIN_OFFSETS_METERS;
  const turns = [...(options.turnAlongMeters ?? [])].sort((a, b) => a - b);
  const wanted: number[] = [];
  for (const offset of offsets) {
    let along = Math.max(from + offset, floor === from ? 0 : floor + (offset - (offsets[0] as number)));
    // Step past any planned turn: the join is never a maneuver.
    for (const turn of turns) {
      if (Math.abs(along - turn) < REJOIN_TURN_CLEARANCE_METERS) along = turn + REJOIN_TURN_CLEARANCE_METERS;
    }
    if (along > ceiling || along <= from) continue;
    if (wanted.some((existing) => Math.abs(existing - along) < 200)) continue;
    wanted.push(along);
  }
  return wanted
    .map((along) => pointAlong(line, chain, along))
    .filter((point) => !(options.blockedRings ?? []).some((ring) => insideRing(point.coordinate, ring)));
}

// ---------------------------------------------------------------------------
// 2. Choice

export interface ConnectorRoute {
  /** From the rider to the target, in travel order. */
  readonly geometry: readonly Coordinate[];
  readonly distanceMeters: number;
  readonly durationSeconds: number;
  readonly instructions?: readonly RouteInstruction[];
  readonly speedLimits?: readonly SpeedLimitSpan[];
  readonly surfaceRuns?: readonly SurfaceRunSpan[];
}

export interface RejoinOption {
  readonly target: LinePoint;
  readonly connector: ConnectorRoute;
}

/** Why a connector cannot be used, or null when it can. */
export function connectorProblem(
  connector: ConnectorRoute,
  line: readonly Coordinate[],
  target: LinePoint,
): "too-short" | "misses-line" | "u-turn" | "joins-backwards" | null {
  const geometry = connector.geometry;
  if (geometry.length < 2) return "too-short";
  if (haversine(geometry[geometry.length - 1] as Coordinate, target.coordinate) > REJOIN_JOIN_TOLERANCE_METERS) return "misses-line";
  if ((connector.instructions ?? []).some((instruction) =>
    instruction.maneuver === "uturn" || /u-?turn/i.test(instruction.text) || instruction.type === "uturn")) {
    return "u-turn";
  }
  for (let index = 2; index < geometry.length; index += 1) {
    const a = geometry[index - 2] as Coordinate;
    const b = geometry[index - 1] as Coordinate;
    const c = geometry[index] as Coordinate;
    if (haversine(a, b) < 1 || haversine(b, c) < 1) continue;
    if (angleBetween(bearingOf(a, b), bearingOf(b, c)) > REVERSAL_DEGREES) return "u-turn";
  }
  // The last real step of the connector must run the way the line runs there.
  const arrival = arrivalBearing(geometry, target.coordinate);
  const lineBearing = bearingOf(line[target.segmentIndex] as Coordinate, line[target.segmentIndex + 1] as Coordinate);
  if (arrival !== null && angleBetween(arrival, lineBearing) > REJOIN_MAX_ARRIVAL_DEGREES) return "joins-backwards";
  return null;
}

function arrivalBearing(geometry: readonly Coordinate[], end: Coordinate): number | null {
  for (let index = geometry.length - 2; index >= 0; index -= 1) {
    const point = geometry[index] as Coordinate;
    if (haversine(point, end) >= 5) return bearingOf(point, end);
  }
  return null;
}

export interface RejoinChoiceContext {
  /** Seconds the planned line takes between two points along it. */
  readonly plannedSeconds: (fromMeters: number, toMeters: number) => number;
  /** Good metres (bends or dirt) on the planned line between two points along it. */
  readonly goodMeters: (fromMeters: number, toMeters: number) => number;
  /** How far the rider gets before they can act on a new turn; 0 when they stand still. */
  readonly reactionMeters?: number;
}

/** A way back whose first turn is already gone means another miss and another new route. */
const TURN_TOO_SOON_MINUTES = 4;

/** Each turn onto a nameless lane (a car park, a back alley) is hard to find and slow to ride. */
const NAMELESS_TURN_MINUTES = 1;

function namelessTurns(connector: ConnectorRoute): number {
  return (connector.instructions ?? []).filter((instruction) => instruction.type === "turn" && !instruction.roadName?.trim()).length;
}

/** Metres from the start of a connector to the first thing the rider has to do. */
function firstTurnMeters(connector: ConnectorRoute): number {
  let along = 0;
  for (const instruction of connector.instructions ?? []) {
    if (instruction.type !== "continue" && instruction.type !== "depart" && along > 0) return along;
    along += instruction.distanceMeters;
  }
  return Infinity;
}

/**
 * The earliest usable rejoin, unless a later one saves more time than the good
 * miles it skips are worth. Unusable connectors (U-turn, joining against the
 * line, missing the line) are never chosen. Null when none is usable.
 */
export function chooseRejoin(
  options: readonly RejoinOption[],
  line: readonly Coordinate[],
  context: RejoinChoiceContext,
): RejoinOption | null {
  const usable = options
    .filter((option) => connectorProblem(option.connector, line, option.target) === null)
    .sort((a, b) => a.target.alongMeters - b.target.alongMeters);
  const earliest = usable[0];
  if (earliest === undefined) return null;
  const furthest = (usable.at(-1) as RejoinOption).target.alongMeters;
  const value = (option: RejoinOption): number => {
    const seconds = option.connector.durationSeconds + context.plannedSeconds(option.target.alongMeters, furthest);
    const skippedKm = context.goodMeters(earliest.target.alongMeters, option.target.alongMeters) / 1000;
    const tooSoon = firstTurnMeters(option.connector) < (context.reactionMeters ?? 0) ? TURN_TOO_SOON_MINUTES : 0;
    return -(seconds / 60 + tooSoon + namelessTurns(option.connector) * NAMELESS_TURN_MINUTES) * GOOD_KM_PER_MINUTE - skippedKm;
  };
  let best = earliest;
  let bestValue = value(earliest);
  for (const option of usable.slice(1)) {
    const next = value(option);
    if (next > bestValue + 1e-9) {
      best = option;
      bestValue = next;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// 3. Splice

export interface PlannedRoute {
  readonly geometry: readonly Coordinate[];
  readonly instructions: readonly RouteInstruction[];
  readonly distanceMeters: number;
  readonly durationSeconds: number;
  readonly speedLimits?: readonly SpeedLimitSpan[];
  readonly surfaceRuns?: readonly SurfaceRunSpan[];
}

export interface SplicedRoute {
  readonly geometry: readonly Coordinate[];
  readonly instructions: readonly RouteInstruction[];
  readonly distanceMeters: number;
  readonly durationSeconds: number;
  readonly speedLimits?: readonly SpeedLimitSpan[];
  readonly surfaceRuns?: readonly SurfaceRunSpan[];
  /** Index in `geometry` of the rejoin point; from here on it is the planned line. */
  readonly joinIndex: number;
  /** Metres of new road before the rejoin point (the connector). */
  readonly connectorMeters: number;
}

/**
 * Metres until the rider is on their own ride again. The rejoin point can sit
 * well down the planned road (the router needs room to join it cleanly), but
 * the rider is back on the ride from the first metre they share with it: a
 * way back round one block is 0.2 miles, not the 2 miles to the join.
 */
export function metersToPlannedLine(spliced: Pick<SplicedRoute, "geometry" | "joinIndex">, line: readonly Coordinate[]): number {
  let first = spliced.joinIndex;
  while (first > 0) {
    const near = nearestOnLine(line, spliced.geometry[first - 1] as Coordinate);
    if (near === null || near.meters > REJOIN_ON_LINE_METERS) break;
    first -= 1;
  }
  return chainage(spliced.geometry)[first] ?? 0;
}

function isFinishInstruction(instruction: RouteInstruction): boolean {
  return instruction.type === "finish" || instruction.type === "arrive";
}

/** A connector vertex this close to the planned line is on it (both come from the same road graph). */
export const REJOIN_ON_LINE_METERS = 3;

/**
 * True when every connector vertex from `fromIndex` to its end lies on the
 * planned line just behind the target: the connector's joining stretch rides
 * the planned road itself.
 */
function joinsOnPlannedLine(
  connector: readonly Coordinate[],
  fromIndex: number,
  line: readonly Coordinate[],
  target: LinePoint,
): boolean {
  const stretch = connector.slice(Math.max(0, fromIndex));
  if (stretch.length < 2) return false;
  const chain = chainage(line);
  const stretchMeters = chainage(stretch).at(-1) as number;
  const from = Math.max(0, target.alongMeters - stretchMeters - 50);
  return stretch.every((point) => {
    const along = nearestAlong(line, chain, point, from, target.alongMeters);
    return haversine(point, pointAlong(line, chain, along).coordinate) <= REJOIN_ON_LINE_METERS;
  });
}

/**
 * The connector, then the planned line from the rejoin point, exactly.
 *
 * The connector's last instruction (the road it joins the line on) runs on to
 * the planned line's next instruction; every later planned instruction is kept
 * as it was, re-indexed. Null when that cannot be done exactly: an instruction
 * without a geometry index, a join on a planned turn, or a connector that
 * arrives on a differently named road it cannot be shown to share with the line.
 */
export function splice(connector: ConnectorRoute, planned: PlannedRoute, target: LinePoint): SplicedRoute | null {
  const line = planned.geometry;
  const k = target.segmentIndex;
  if (line.length < 2 || k < 0 || k >= line.length - 1) return null;
  if (connector.geometry.length < 2) return null;
  const connectorInstructions = connector.instructions ?? [];
  if (connectorInstructions.length === 0 || planned.instructions.length === 0) return null;
  if ([...connectorInstructions, ...planned.instructions].some((instruction) => instruction.geometryIndex === undefined)) return null;

  // Geometry: the connector up to (not including) its own end point, then the
  // exact rejoin point, then the planned vertices after it.
  const atVertex = target.fraction >= 1 - 1e-12;
  const head = connector.geometry.slice(0, -1);
  const joinIndex = head.length;
  const tailFrom = k + 1; // first planned vertex index kept after the join point
  const geometry: Coordinate[] = [...head];
  if (atVertex) {
    geometry.push(...line.slice(tailFrom));
  } else {
    geometry.push(target.coordinate, ...line.slice(tailFrom));
  }
  /** Spliced index of planned vertex `tailFrom`. */
  const tailOffset = (atVertex ? joinIndex : joinIndex + 1) - tailFrom;

  // Instructions.
  const plannedSorted = planned.instructions;
  const coverIndex = plannedSorted.reduce(
    (found, instruction, index) => ((instruction.geometryIndex as number) <= k ? index : found),
    -1,
  );
  if (coverIndex < 0) return null;
  const cover = plannedSorted[coverIndex] as RouteInstruction;
  if (isFinishInstruction(cover)) return null;
  // A planned instruction exactly at the join point is a maneuver there: not exact.
  if (atVertex && plannedSorted.some((instruction) => instruction.geometryIndex === tailFrom && !isFinishInstruction(instruction))) {
    return null;
  }
  const next = plannedSorted[coverIndex + 1];
  const coverEndIndex = next === undefined ? line.length - 1 : (next.geometryIndex as number);
  const chain = chainage(line);
  const coverLength = (chain[coverEndIndex] as number) - (chain[cover.geometryIndex as number] as number);
  const remainingLength = (chain[coverEndIndex] as number) - target.alongMeters;
  if (!(coverLength > 0) || remainingLength < 0) return null;
  const share = Math.min(1, remainingLength / coverLength);
  const remainingDistance = cover.distanceMeters * share;
  const remainingDuration = cover.durationSeconds * share;

  const kept = connectorInstructions.filter((instruction) => !isFinishInstruction(instruction));
  const joining = kept.at(-1);
  if (joining === undefined) return null;
  // The connector must join the planned road, not a road beside it. Same name
  // as the planned instruction there proves it; so does a joining stretch that
  // lies on the planned line itself, vertex for vertex: a road can change name
  // without the router giving a new instruction ("Ann Street" runs on as
  // "River Road"), and the name the connector reads is then the right one.
  const sameName = joining.roadName === undefined || cover.roadName === undefined ||
    joining.roadName.trim().toLowerCase() === cover.roadName.trim().toLowerCase();
  if (!sameName && !joinsOnPlannedLine(connector.geometry, joining.geometryIndex as number, line, target)) return null;
  const instructions: RouteInstruction[] = [
    ...kept.slice(0, -1),
    {
      ...joining,
      distanceMeters: joining.distanceMeters + remainingDistance,
      durationSeconds: joining.durationSeconds + remainingDuration,
    },
    ...plannedSorted.slice(coverIndex + 1).map((instruction) => ({
      ...instruction,
      geometryIndex: (instruction.geometryIndex as number) + tailOffset,
    })),
  ];
  for (let index = 1; index < instructions.length; index += 1) {
    if ((instructions[index]!.geometryIndex as number) < (instructions[index - 1]!.geometryIndex as number)) return null;
  }

  const tailDistance = remainingDistance + plannedSorted.slice(coverIndex + 1).reduce((sum, instruction) => sum + instruction.distanceMeters, 0);
  const tailDuration = remainingDuration + plannedSorted.slice(coverIndex + 1).reduce((sum, instruction) => sum + instruction.durationSeconds, 0);
  const connectorDistance = kept.reduce((sum, instruction) => sum + instruction.distanceMeters, 0);
  const connectorDuration = kept.reduce((sum, instruction) => sum + instruction.durationSeconds, 0);

  // Speed limits: the connector's up to the join, the planned ones from it.
  let speedLimits: SpeedLimitSpan[] | undefined;
  if (connector.speedLimits !== undefined || planned.speedLimits !== undefined) {
    speedLimits = [];
    for (const span of connector.speedLimits ?? []) {
      const to = Math.min(span.toIndex, joinIndex);
      if (to > span.fromIndex) speedLimits.push({ ...span, toIndex: to });
    }
    for (const span of planned.speedLimits ?? []) {
      if (atVertex) {
        if (span.toIndex <= tailFrom) continue;
        speedLimits.push({ ...span, fromIndex: Math.max(span.fromIndex, tailFrom) + tailOffset, toIndex: span.toIndex + tailOffset });
      } else {
        if (span.toIndex <= k) continue;
        speedLimits.push({ ...span, fromIndex: span.fromIndex <= k ? joinIndex : span.fromIndex + tailOffset, toIndex: span.toIndex + tailOffset });
      }
    }
  }

  // Surface runs, in metres along the spliced line.
  const splicedChain = chainage(geometry);
  const joinMeters = splicedChain[joinIndex] as number;
  let surfaceRuns: SurfaceRunSpan[] | undefined;
  if (planned.surfaceRuns !== undefined) {
    surfaceRuns = [];
    for (const run of connector.surfaceRuns ?? []) {
      const to = Math.min(run.to, joinMeters);
      if (to > run.from) surfaceRuns.push({ ...run, to });
    }
    const shift = joinMeters - target.alongMeters;
    for (const run of planned.surfaceRuns) {
      if (run.to <= target.alongMeters) continue;
      surfaceRuns.push({ ...run, from: Math.max(run.from, target.alongMeters) + shift, to: run.to + shift });
    }
  }

  return {
    geometry,
    instructions,
    distanceMeters: connectorDistance + tailDistance,
    durationSeconds: connectorDuration + tailDuration,
    ...(speedLimits === undefined ? {} : { speedLimits }),
    ...(surfaceRuns === undefined ? {} : { surfaceRuns }),
    joinIndex,
    connectorMeters: connectorDistance,
  };
}

// ---------------------------------------------------------------------------
// Measures the caller hands to `chooseRejoin`

/** Seconds along the planned line between two points, from its own instructions. */
export function plannedSecondsBetween(planned: PlannedRoute): (fromMeters: number, toMeters: number) => number {
  const chain = chainage(planned.geometry);
  const total = chain.at(-1) ?? 0;
  const indexed = planned.instructions.filter((instruction) => instruction.geometryIndex !== undefined);
  // Seconds at each instruction start; linear by distance inside an instruction.
  const marks: { at: number; seconds: number; rate: number }[] = [];
  let seconds = 0;
  indexed.forEach((instruction, index) => {
    const at = chain[instruction.geometryIndex as number] ?? total;
    const end = chain[(indexed[index + 1]?.geometryIndex as number | undefined) ?? planned.geometry.length - 1] ?? total;
    const length = end - at;
    marks.push({ at, seconds, rate: length > 0 ? instruction.durationSeconds / length : 0 });
    seconds += instruction.durationSeconds;
  });
  const fallbackRate = total > 0 ? planned.durationSeconds / total : 0;
  const at = (meters: number): number => {
    if (marks.length === 0) return meters * fallbackRate;
    let mark = marks[0] as { at: number; seconds: number; rate: number };
    for (const candidate of marks) if (candidate.at <= meters) mark = candidate;
    return mark.seconds + Math.max(0, meters - mark.at) * mark.rate;
  };
  return (fromMeters, toMeters) => Math.max(0, at(toMeters) - at(fromMeters));
}

/** Dirt and gravel metres on the planned line between two points, from its surface runs. */
export function dirtMetersBetween(runs: readonly SurfaceRunSpan[]): (fromMeters: number, toMeters: number) => number {
  return (fromMeters, toMeters) => runs.reduce((sum, run) => {
    if (run.kind !== "dirt" && run.kind !== "gravel") return sum;
    return sum + Math.max(0, Math.min(run.to, toMeters) - Math.max(run.from, fromMeters));
  }, 0);
}

/**
 * Bend metres (road-bends-v1) on the planned line between two points, measured
 * from the line's shape alone. A ride in progress no longer holds the engine's
 * road classes, so every stretch is read as a road that can earn; planned
 * turns are suppressed so a junction corner is never counted as a bend.
 */
export function bendMetersBetween(planned: PlannedRoute): (fromMeters: number, toMeters: number) => number {
  const chain = chainage(planned.geometry);
  return (fromMeters, toMeters) => {
    if (!(toMeters - fromMeters > 30)) return 0;
    const start = pointAlong(planned.geometry, chain, fromMeters);
    const end = pointAlong(planned.geometry, chain, toMeters);
    // The stretch as its own line: the start point, the whole vertices inside, the end point.
    const slice: Coordinate[] = [];
    const sliceIndexOf = new Map<number, number>();
    const add = (point: Coordinate, vertex?: number): void => {
      const last = slice.at(-1);
      if (last === undefined || haversine(last, point) > 0.01) slice.push(point);
      if (vertex !== undefined) sliceIndexOf.set(vertex, slice.length - 1);
    };
    add(start.coordinate);
    for (let index = start.segmentIndex + 1; index <= end.segmentIndex; index += 1) add(planned.geometry[index] as Coordinate, index);
    add(end.coordinate);
    if (slice.length < 3) return 0;
    const meters = chainage(slice).at(-1) ?? 0;
    const junctions = planned.instructions.flatMap((instruction) => {
      const index = instruction.geometryIndex === undefined ? undefined : sliceIndexOf.get(instruction.geometryIndex);
      if (index === undefined) return [];
      return instruction.maneuver !== undefined && instruction.maneuver !== "straight" ? [index] : [];
    });
    const measured = measureRoadBends(slice, [{ meters, roadClass: "tertiary", urbanDensity: "rural" }], junctions);
    return measured?.bendMeters ?? 0;
  };
}

// ---------------------------------------------------------------------------
// 4. A stop on the way: leave the planned line before it, rejoin after it

/** Where to leave the line for a stop and where to come back: this much of its distance off the line. */
const STOP_LEAD_PER_OFF_METER = 1.5;
export const STOP_LEAD_MIN_METERS = 800;
export const STOP_LEAD_MAX_METERS = 8_000;
/** The wider pair tried next to the close one. */
const STOP_WIDE_LEAD = 3;
/** Closer than this to the rider there is no planned road worth keeping first. */
const STOP_MIN_HEAD_METERS = 200;

export interface StopWindowOptions {
  /** The rider, in metres along the line. */
  readonly fromAlongMeters: number;
  /** The next time the line goes by the stop. */
  readonly stopAlongMeters: number;
  readonly stopOffMeters: number;
  /** The stops still to visit, in metres along the line: none may be skipped. */
  readonly keptAlongMeters: readonly number[];
  readonly turnAlongMeters: readonly number[];
  readonly blockedRings: readonly (readonly Coordinate[])[];
}

export interface StopWindow {
  /** Where to leave the line, the closest first. Null leaves from where the rider is. */
  readonly exits: readonly (LinePoint | null)[];
  /** Where to come back onto it, the closest first. */
  readonly rejoins: readonly LinePoint[];
}

/** The places to leave the planned line for a stop and to come back onto it, never on a planned turn. */
export function stopWindow(line: readonly Coordinate[], options: StopWindowOptions): StopWindow {
  const chain = chainage(line);
  const total = chain.at(-1) ?? 0;
  const { fromAlongMeters: from, stopAlongMeters: at } = options;
  const floor = Math.max(from, ...options.keptAlongMeters.filter((along) => along <= at));
  const ceiling = Math.min(total - REJOIN_FINISH_CLEARANCE_METERS, ...options.keptAlongMeters.filter((along) => along > at));
  const lead = Math.min(STOP_LEAD_MAX_METERS, Math.max(STOP_LEAD_MIN_METERS, options.stopOffMeters * STOP_LEAD_PER_OFF_METER));
  const leads = [lead, Math.min(STOP_LEAD_MAX_METERS * STOP_WIDE_LEAD, lead * STOP_WIDE_LEAD)];
  const turns = [...options.turnAlongMeters].sort((a, b) => a - b);
  const blocked = (point: LinePoint): boolean => options.blockedRings.some((ring) => insideRing(point.coordinate, ring));

  const exits: (LinePoint | null)[] = [];
  for (const meters of leads) {
    // A stop still to visit is never skipped: with one ahead, leave the line after it, not from here.
    let along = Math.max(floor, at - meters);
    for (const turn of [...turns].reverse()) {
      if (Math.abs(along - turn) < REJOIN_TURN_CLEARANCE_METERS) along = turn - REJOIN_TURN_CLEARANCE_METERS;
    }
    const fromHere = floor === from && along < from + STOP_MIN_HEAD_METERS;
    const point = fromHere ? null : pointAlong(line, chain, Math.max(floor, along));
    if (point !== null && blocked(point)) continue;
    if (exits.some((existing) => (existing?.alongMeters ?? from) - (point?.alongMeters ?? from) < 200)) continue;
    exits.push(point);
  }

  const rejoins: LinePoint[] = [];
  for (const meters of leads) {
    let along = Math.min(ceiling, Math.max(from, at) + meters);
    for (const turn of turns) {
      if (Math.abs(along - turn) < REJOIN_TURN_CLEARANCE_METERS) along = turn + REJOIN_TURN_CLEARANCE_METERS;
    }
    if (along > ceiling || along <= Math.max(from, at)) continue;
    const point = pointAlong(line, chain, along);
    if (blocked(point) || rejoins.some((existing) => along - existing.alongMeters < 200)) continue;
    rejoins.push(point);
  }
  return { exits, rejoins };
}

/** Whether a leg turns back on itself, by its words or its shape. */
export function legTurnsBack(leg: ConnectorRoute): boolean {
  if ((leg.instructions ?? []).some((instruction) =>
    instruction.maneuver === "uturn" || /u-?turn/i.test(instruction.text) || instruction.type === "uturn")) return true;
  for (let index = 2; index < leg.geometry.length; index += 1) {
    const [a, b, c] = leg.geometry.slice(index - 2, index + 1) as [Coordinate, Coordinate, Coordinate];
    if (haversine(a, b) < 1 || haversine(b, c) < 1) continue;
    if (angleBetween(bearingOf(a, b), bearingOf(b, c)) > REVERSAL_DEGREES) return true;
  }
  return false;
}

/** The planned route between two points on it, with its own turns, limits and surfaces. Null when it has no length. */
export function sliceRoute(planned: PlannedRoute, from: LinePoint, to: LinePoint): ConnectorRoute | null {
  if (!(to.alongMeters - from.alongMeters > 1)) return null;
  const line = planned.geometry;
  const chain = chainage(line);
  const firstVertex = from.segmentIndex + (from.fraction >= 1 ? 2 : 1);
  const geometry = [from.coordinate, ...line.slice(firstVertex, to.segmentIndex + 1), to.coordinate];
  const lastIndex = geometry.length - 1;
  const indexOf = (vertex: number): number => Math.min(lastIndex, Math.max(0, vertex - firstVertex + 1));

  const instructions: RouteInstruction[] = [];
  for (const [index, instruction] of planned.instructions.entries()) {
    if (instruction.geometryIndex === undefined || isFinishInstruction(instruction)) continue;
    const start = chain[instruction.geometryIndex] as number;
    const end = chain[planned.instructions[index + 1]?.geometryIndex ?? line.length - 1] as number;
    const ridden = Math.min(end, to.alongMeters) - Math.max(start, from.alongMeters);
    const announced = start >= from.alongMeters && start < to.alongMeters;
    if (ridden <= 0 && !announced) continue;
    const share = end > start ? Math.max(0, ridden) / (end - start) : announced ? 1 : 0;
    const part = {
      distanceMeters: instruction.distanceMeters * share,
      durationSeconds: instruction.durationSeconds * share,
      geometryIndex: announced ? indexOf(instruction.geometryIndex) : 0,
    };
    // A turn already behind the rider is only the road they are on now.
    instructions.push(announced ? { ...instruction, ...part } : {
      text: instruction.roadName === undefined ? "Continue" : `Continue on ${instruction.roadName}`,
      type: "depart",
      ...(instruction.roadName === undefined ? {} : { roadName: instruction.roadName }),
      ...part,
    });
  }
  if (instructions.length === 0) return null;
  return {
    geometry,
    instructions,
    distanceMeters: instructions.reduce((sum, instruction) => sum + instruction.distanceMeters, 0),
    durationSeconds: instructions.reduce((sum, instruction) => sum + instruction.durationSeconds, 0),
    ...(planned.speedLimits === undefined ? {} : {
      speedLimits: planned.speedLimits
        .filter((span) => (chain[span.toIndex] ?? 0) > from.alongMeters && (chain[span.fromIndex] ?? 0) < to.alongMeters)
        .map((span) => ({ ...span, fromIndex: indexOf(span.fromIndex), toIndex: indexOf(span.toIndex) }))
        .filter((span) => span.toIndex > span.fromIndex),
    }),
    ...(planned.surfaceRuns === undefined ? {} : {
      surfaceRuns: planned.surfaceRuns
        .filter((run) => run.to > from.alongMeters && run.from < to.alongMeters)
        .map((run) => ({
          ...run,
          from: Math.max(run.from, from.alongMeters) - from.alongMeters,
          to: Math.min(run.to, to.alongMeters) - from.alongMeters,
        })),
    }),
  };
}

/** A leg that starts this far from where the last one ended is not the same way. */
const LEG_JOIN_TOLERANCE_METERS = 30;

/**
 * Two legs ridden one after the other. The second starts where the first ends;
 * `keepGoing` means there is no stop between them, so the second's opening
 * "head out" is only more of the road the rider is already on.
 */
export function joinLegs(first: ConnectorRoute, second: ConnectorRoute, keepGoing: boolean): ConnectorRoute | null {
  const before = (first.instructions ?? []).filter((instruction) => !isFinishInstruction(instruction));
  const after = second.instructions ?? [];
  const last = before.at(-1);
  const opening = after[0];
  if (last === undefined || opening === undefined || first.geometry.length < 2 || second.geometry.length < 2) return null;
  if ([...before, ...after].some((instruction) => instruction.geometryIndex === undefined)) return null;
  const end = first.geometry[first.geometry.length - 1] as Coordinate;
  if (haversine(end, second.geometry[0] as Coordinate) > LEG_JOIN_TOLERANCE_METERS) return null;
  const offset = first.geometry.length - 1;
  const moved = after.map((instruction) => ({ ...instruction, geometryIndex: (instruction.geometryIndex as number) + offset }));
  const instructions = keepGoing
    ? [
        ...before.slice(0, -1),
        {
          ...last,
          distanceMeters: last.distanceMeters + opening.distanceMeters,
          durationSeconds: last.durationSeconds + opening.durationSeconds,
        },
        ...moved.slice(1),
      ]
    : [...before, ...moved];
  const firstMeters = chainage(first.geometry).at(-1) as number;
  return {
    geometry: [...first.geometry, ...second.geometry.slice(1)],
    instructions,
    distanceMeters: first.distanceMeters + second.distanceMeters,
    durationSeconds: first.durationSeconds + second.durationSeconds,
    ...(first.speedLimits === undefined && second.speedLimits === undefined ? {} : {
      speedLimits: [
        ...(first.speedLimits ?? []),
        ...(second.speedLimits ?? []).map((span) => ({ ...span, fromIndex: span.fromIndex + offset, toIndex: span.toIndex + offset })),
      ],
    }),
    ...(first.surfaceRuns === undefined && second.surfaceRuns === undefined ? {} : {
      surfaceRuns: [
        ...(first.surfaceRuns ?? []),
        ...(second.surfaceRuns ?? []).map((run) => ({ ...run, from: run.from + firstMeters, to: run.to + firstMeters })),
      ],
    }),
  };
}

/** The words of a stop the rider added: `navigation-route.ts` reads them back into "Arrive at Wawa". */
const STOP_WORDS = /^Arrive at (.+)$/;

export function stopInstruction(label: string, geometryIndex: number): RouteInstruction {
  return { text: `Arrive at ${label}`, type: "via", roadName: label, geometryIndex, distanceMeters: 0, durationSeconds: 0 };
}

/** The name of a stop the rider added, or null for every other instruction. */
export function addedStopLabel(instruction: Pick<RouteInstruction, "text" | "type">): string | null {
  return instruction.type === "via" ? STOP_WORDS.exec(instruction.text)?.[1] ?? null : null;
}
