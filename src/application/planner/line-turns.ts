/**
 * Turns for a line that came without any: a friend's GPX, a ready-made ride.
 *
 * The router map-matches the line and answers with its own path and turns. That
 * path is not the ride: it can dip into a side road and back where the line only
 * brushed past. So a turn is kept only where the router's path and the rider's
 * line run together just before and just after it, in riding order. Where the
 * router leaves the line (a game-land road, a trail it does not route) no turn is
 * known, and the card says to follow the line until the two meet again. A ride
 * that is mostly like that gets no turns at all.
 */

import { haversine, pointToSegmentDistanceMeters } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import { MAX_ROUTE_INSTRUCTIONS, type RouteEvidence, type RouteInstruction } from "@/domain/route/types";

/** How far the two lines may sit apart and still be the same road. */
const SAME_ROAD_METERS = 25;
/** How far before and after a turn the two lines are compared. */
const LOOK_METERS = 40;
/** The two lines are walked together in steps this long. */
const STEP_METERS = 50;
/** How far along the rider's line one step may look for the router's path. */
const STEP_REACH_METERS = 150;
/** A stretch without the router this long is said on the card. */
const SAID_GAP_METERS = 300;
/** The share of the ride the router may miss before its turns are not worth showing. */
const MAX_MISSED_SHARE = 0.15;
/** The share it may miss before its road facts do not describe the ride. */
const MAX_UNKNOWN_SHARE = 0.5;
/** Said where the router knows no turns: "Continue on the line on the map". */
export const UNROUTED_ROAD = "the line on the map";
/** Said where the ride itself doubles back. It is what the track does, not a promise that a U-turn is allowed there. */
export const TRACK_TURNS_BACK = "The track turns back";
/** A real turnaround runs back over its own road this far, and this near to it. */
const BACK_METERS = [60, 100, 150] as const;
const BACK_APART_METERS = 12;
/** Two recordings of one road can sit further apart: enough only where the router says U-turn too. */
const BACK_APART_CONFIRMED_METERS = 25;
/** A turn this close to a corner of the line sits on it; otherwise the line gets a point there. */
const SAME_POINT_METERS = 10;

function cumulative(line: readonly Coordinate[]): readonly number[] {
  const out = [0];
  for (let index = 1; index < line.length; index += 1) out.push(out[index - 1]! + haversine(line[index - 1]!, line[index]!));
  return out;
}

/** The index of the segment holding `meters`. */
function segmentAt(along: readonly number[], meters: number): number {
  let low = 0;
  let high = along.length - 2;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (along[middle]! <= meters) low = middle;
    else high = middle - 1;
  }
  return low;
}

function pointAt(line: readonly Coordinate[], along: readonly number[], meters: number): Coordinate {
  const at = Math.max(0, Math.min(along.at(-1)!, meters));
  const index = segmentAt(along, at);
  const length = along[index + 1]! - along[index]!;
  const share = length === 0 ? 0 : (at - along[index]!) / length;
  const from = line[index]!;
  const to = line[index + 1]!;
  return { lon: from.lon + (to.lon - from.lon) * share, lat: from.lat + (to.lat - from.lat) * share };
}

/** Where on the segment the point lands, 0 to 1. */
function shareAlong(point: Coordinate, from: Coordinate, to: Coordinate): number {
  const east = Math.cos((point.lat * Math.PI) / 180);
  const dx = (to.lon - from.lon) * east;
  const dy = to.lat - from.lat;
  const square = dx * dx + dy * dy;
  if (square === 0) return 0;
  return Math.max(0, Math.min(1, ((point.lon - from.lon) * east * dx + (point.lat - from.lat) * dy) / square));
}

/** One line with its running distance. */
interface Measured {
  readonly line: readonly Coordinate[];
  readonly along: readonly number[];
}

/** `at`, moved onto a point of the line when one is right there. */
function cornerNear({ along }: Measured, at: number): number {
  const index = segmentAt(along, at);
  const nearest = at - along[index]! <= along[index + 1]! - at ? along[index]! : along[index + 1]!;
  return Math.abs(nearest - at) <= SAME_POINT_METERS ? nearest : at;
}

/** Whether the line runs back over itself from `at`. A hairpin's two legs spread; a turnaround's do not. */
function turnsBackAt({ line, along }: Measured, at: number, apart: number): boolean {
  const tip = pointAt(line, along, at);
  return at >= BACK_METERS[0] && along.at(-1)! - at >= BACK_METERS[0] && BACK_METERS.every((meters) => {
    if (at < meters || along.at(-1)! - at < meters) return true;
    const [before, after] = [pointAt(line, along, at - meters), pointAt(line, along, at + meters)];
    return haversine(before, after) <= apart && haversine(tip, before) > meters * 0.6;
  });
}

/** Every place the rider's own line doubles back. */
function turnarounds(rider: Measured): readonly number[] {
  const out: number[] = [];
  for (let index = 1; index < rider.line.length - 1; index += 1) {
    const at = rider.along[index]!;
    if (at - (out.at(-1) ?? -Infinity) > BACK_METERS[0] && turnsBackAt(rider, at, BACK_APART_METERS)) out.push(at);
  }
  return out;
}

/**
 * The first place between `from` and `to` metres where the rider's line passes
 * `point` and runs the same way as the path does before and after it. Null when
 * there is none.
 */
function placeOn(
  rider: Measured, point: Coordinate, before: Coordinate | null, after: Coordinate | null, look: number, from: number, to: number,
): number | null {
  const { line, along } = rider;
  const total = along.at(-1)!;
  let best: { readonly at: number; readonly off: number } | null = null;
  for (let index = segmentAt(along, from); index < line.length - 1 && along[index]! <= to; index += 1) {
    const start = line[index]!;
    const end = line[index + 1]!;
    const off = pointToSegmentDistanceMeters(point, start, end);
    if (off > SAME_ROAD_METERS) continue;
    const at = along[index]! + shareAlong(point, start, end) * (along[index + 1]! - along[index]!);
    if (at < from || at > to) continue;
    // The first pass that fits, at its closest; a later one is the road ridden again.
    if (best !== null && at > best.at + 2 * look) break;
    if (best !== null && off >= best.off) continue;
    const sameBefore = before === null || at < look || haversine(pointAt(line, along, at - look), before) <= SAME_ROAD_METERS;
    const sameAfter = after === null || at > total - look || haversine(pointAt(line, along, at + look), after) <= SAME_ROAD_METERS;
    if (sameBefore && sameAfter) best = { at, off };
  }
  return best === null ? null : best.at;
}

interface Walk {
  /** Distances, on each line, where the two are together. */
  readonly pairs: readonly { readonly path: number; readonly rider: number }[];
  /** Where on the rider's line each stretch the router missed ends. */
  readonly gapEnds: readonly number[];
  /** Metres of the rider's line the router's path never ran along. */
  readonly missed: number;
}

/** Walks the two lines together. */
function walkTogether(rider: Measured, path: Measured): Walk {
  const pathTotal = path.along.at(-1)!;
  const riderTotal = rider.along.at(-1)!;
  const pairs: { readonly path: number; readonly rider: number }[] = [];
  const gapEnds: number[] = [];
  let last = { path: 0, rider: 0 };
  let missed = 0;
  for (let at = 0; at <= pathTotal; at += STEP_METERS) {
    const here = pointAt(path.line, path.along, at);
    const ahead = at + LOOK_METERS / 2 > pathTotal ? null : pointAt(path.line, path.along, at + LOOK_METERS / 2);
    const reach = last.rider + (at - last.path) * 1.5 + STEP_REACH_METERS;
    const found = placeOn(rider, here, null, ahead, LOOK_METERS / 2, last.rider, reach);
    if (found === null) continue;
    const gap = found - last.rider;
    if (gap > STEP_REACH_METERS) missed += gap;
    if (gap > SAID_GAP_METERS) gapEnds.push(found);
    last = { path: at, rider: found };
    pairs.push(last);
  }
  missed += riderTotal - last.rider;
  return { pairs, gapEnds, missed };
}

/** What the router says about its path: `[from point, to point, value]` runs under each name. */
export type PathDetails = Readonly<Record<string, readonly (readonly [number, number, string | number | boolean | null])[] | undefined>>;

/** The rider's line with the router's road facts on it. */
export interface RoadsAlong {
  readonly geometry: readonly Coordinate[];
  readonly details: PathDetails;
  /** The same ride with every bend of its roads: a thin GPX cuts the corners. */
  readonly road: readonly Coordinate[];
}

/**
 * The router's road facts (surface, road class) moved onto the rider's own line.
 * A stretch the two do not share carries no fact, so it reads as unknown, never as
 * the road the router took instead. `null` when that is most of the ride.
 */
export function detailsAlongLine(
  line: readonly Coordinate[], matched: { readonly geometry: readonly Coordinate[]; readonly details: PathDetails },
): RoadsAlong | null {
  if (line.length < 2 || matched.geometry.length < 2) return null;
  const rider: Measured = { line, along: cumulative(line) };
  const path: Measured = { line: matched.geometry, along: cumulative(matched.geometry) };
  const total = rider.along.at(-1)!;
  if (total === 0) return null;
  const { pairs, missed } = walkTogether(rider, path);
  const first = pairs[0];
  if (first === undefined || missed > total * MAX_UNKNOWN_SHARE) return null;

  // The ride cut into stretches, each with the path segment it runs along.
  const stretches: { readonly to: number; readonly segment: number | null }[] = [];
  const add = (from: number, to: number, pathAt: number): void => {
    if (to > from) stretches.push({ to, segment: to - from > STEP_REACH_METERS ? null : segmentAt(path.along, pathAt) });
  };
  add(0, first.rider, first.path);
  pairs.forEach((pair, index) => {
    // The middle of a step: its ends can sit on the crossing road.
    add(pair.rider, pairs[index + 1]?.rider ?? total, Math.min(pair.path + STEP_METERS / 2, path.along.at(-1)!));
  });

  const road: Coordinate[] = [];
  pairs.forEach((pair, index) => {
    road.push(pointAt(path.line, path.along, pair.path));
    const next = pairs[index + 1];
    if (next === undefined) return;
    // Only where the two never parted: a side road the matcher dipped into is not ridden.
    const [own, along, from, to] = next.path - pair.path <= STEP_METERS
      ? [path.line, path.along, pair.path, next.path] as const : [line, rider.along, pair.rider, next.rider] as const;
    for (let at = segmentAt(along, from) + 1; at < own.length && along[at]! < to; at += 1) if (along[at]! > from) road.push(own[at]!);
  });

  const geometry: Coordinate[] = [line[0]!];
  const segments: (number | null)[] = [];
  let vertex = 1;
  for (const { to, segment } of stretches) {
    for (; vertex < line.length && rider.along[vertex]! < to; vertex += 1) {
      geometry.push(line[vertex]!);
      segments.push(segment);
    }
    geometry.push(pointAt(line, rider.along, to));
    segments.push(segment);
  }

  const details: Record<string, [number, number, string | number | boolean | null][]> = {};
  for (const [name, runs] of Object.entries(matched.details)) {
    const values = new Map<number, string | number | boolean | null>();
    for (const [from, to, value] of runs ?? []) for (let segment = from; segment < to; segment += 1) values.set(segment, value);
    const moved: [number, number, string | number | boolean | null][] = [];
    segments.forEach((segment, index) => {
      const value = segment === null ? null : values.get(segment) ?? null;
      const last = moved.at(-1);
      if (last !== undefined && last[2] === value) last[1] = index + 1;
      else moved.push([index, index + 1, value]);
    });
    details[name] = moved;
  }
  return { geometry, details, road };
}

/** The rider's line with a point at every turn, and the turns on those points. */
export interface LineTurns {
  readonly line: readonly Coordinate[];
  readonly instructions: readonly RouteInstruction[];
}

/** Everything one match says about a line that came bare. */
export interface LineFacts {
  readonly turns: LineTurns | null;
  /** Surface, bends and road facts, measured on the rider's own line. */
  readonly evidence: RouteEvidence | null;
}

/** The router's turns moved onto the rider's own line, or `null` when they cannot be trusted there. */
export function turnsAlongLine(
  line: readonly Coordinate[],
  matched: { readonly geometry: readonly Coordinate[]; readonly instructions: readonly RouteInstruction[] },
): LineTurns | null {
  if (line.length < 2 || matched.geometry.length < 2 || matched.instructions.length === 0) return null;
  const rider: Measured = { line, along: cumulative(line) };
  const path: Measured = { line: matched.geometry, along: cumulative(matched.geometry) };
  const total = rider.along.at(-1)!;
  if (total === 0) return null;
  const walk = walkTogether(rider, path);
  if (walk.missed > total * MAX_MISSED_SHARE) return null;
  const { pairs, gapEnds } = walk;

  const kept: { readonly at: number; readonly turn: RouteInstruction }[] = [];
  const back = [...turnarounds(rider)];
  let pair = 0;
  for (const turn of matched.instructions) {
    if (turn.geometryIndex === undefined || turn.type === "finish" || turn.type === "via") continue;
    const pathAt = path.along[turn.geometryIndex];
    if (pathAt === undefined) continue;
    while (pair < pairs.length - 1 && pairs[pair + 1]!.path <= pathAt) pair += 1;
    const from = Math.max(kept.at(-1)?.at ?? 0, (pairs[pair]?.rider ?? 0) - LOOK_METERS);
    const to = (pairs[pair + 1]?.rider ?? total) + LOOK_METERS;
    // A matcher's U-turn is mostly its own detour: it counts only where the rider's own line doubles back too.
    if (turn.maneuver === "uturn" || /^make a u-?turn\b/i.test(turn.text)) {
      const near = rider.along.find((at, index) => index > 0 && at >= from - STEP_REACH_METERS && at <= to + STEP_REACH_METERS
        && haversine(rider.line[index]!, path.line[turn.geometryIndex!]!) <= STEP_METERS && turnsBackAt(rider, at, BACK_APART_CONFIRMED_METERS));
      if (near !== undefined && !back.some((at) => Math.abs(at - near) <= STEP_REACH_METERS)) back.push(near);
      continue;
    }
    const at = placeOn(
      rider, path.line[turn.geometryIndex]!,
      pointAt(path.line, path.along, pathAt - LOOK_METERS), pointAt(path.line, path.along, pathAt + LOOK_METERS),
      LOOK_METERS, from, to,
    );
    if (at !== null) kept.push({ at: Math.max(kept.at(-1)?.at ?? 0, cornerNear(rider, at)), turn });
  }
  if (kept.length === 0) return null;
  for (const at of back) kept.push({ at, turn: { text: TRACK_TURNS_BACK, type: "turn", maneuver: "uturn", distanceMeters: 0, durationSeconds: 0 } });
  for (const at of gapEnds) {
    kept.push({ at, turn: { text: `Continue on ${UNROUTED_ROAD}`, type: "continue", roadName: UNROUTED_ROAD, distanceMeters: 0, durationSeconds: 0 } });
  }
  kept.sort((left, right) => left.at - right.at);
  // Distances add up from the start, so the list always begins there.
  if (kept[0]!.at > SAME_ROAD_METERS) {
    kept.unshift({ at: 0, turn: { text: "Continue", type: "continue", distanceMeters: 0, durationSeconds: 0 } });
  } else kept[0] = { at: 0, turn: kept[0]!.turn };
  // Too many to keep: the turns matter more than "Continue onto …".
  const chosen = kept.length < MAX_ROUTE_INSTRUCTIONS ? kept
    : kept.filter(({ turn }, index) => index === 0 || turn.type !== "continue" || turn.roadName === UNROUTED_ROAD);
  if (chosen.length >= MAX_ROUTE_INSTRUCTIONS) return null;

  // Every turn sits on a point of the line: a thin GPX has none at most corners,
  // and rerouting joins lines at points.
  const points: Coordinate[] = [];
  const instructions: RouteInstruction[] = [];
  const pace = matched.instructions.reduce((sum, turn) => sum + turn.durationSeconds, 0) / Math.max(1, path.along.at(-1)!);
  let vertex = 0;
  let addedAt = -Infinity;
  chosen.forEach(({ at, turn }, index) => {
    while (vertex < line.length && rider.along[vertex]! <= at) points.push(line[vertex++]!);
    // Two turns can share a point, on a corner or on one added just before.
    const lastAt = Math.max(vertex === 0 ? -Infinity : rider.along[vertex - 1]!, addedAt);
    if (at > lastAt) {
      points.push(pointAt(line, rider.along, at));
      addedAt = at;
    }
    const distanceMeters = (chosen[index + 1]?.at ?? total) - at;
    instructions.push({ ...turn, geometryIndex: points.length - 1, distanceMeters, durationSeconds: distanceMeters * pace });
  });
  points.push(...line.slice(vertex));
  instructions.push({
    text: "Arrive at destination", type: "finish", distanceMeters: 0, durationSeconds: 0, geometryIndex: points.length - 1,
  });
  return { line: points, instructions };
}
