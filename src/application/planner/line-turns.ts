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
export const TRACK_TURNS_BACK = "The route turns back";
/** A real turnaround runs back over its own road this far, and this near to it: from the tip on, or it is a block ridden round. */
const BACK_METERS = [15, 30, 60, 100, 150] as const;
const BACK_APART_METERS = 12;
/** Where the router says U-turn too, a shorter one counts, and so do two recordings that sit further apart. */
const BACK_CONFIRMED = [{ metres: [15, 30], apart: BACK_APART_METERS }, { metres: [60, 100, 150], apart: 25 }] as const;
/** Two turnarounds this close undo each other: one bad fix, or a wobble at a stop. */
const BACK_AND_ON_METERS = 400;
/** The matcher's own detour ends where its two ways stop lying on each other. */
const SPUR_APART_METERS = 10;
/** At a narrow fork the two ways lie together this far past the junction. */
const SPUR_BASE_METERS = 30;
/** The line has to bend this much where the matcher overshot, or there is no turn there. */
const REAL_BEND_DEGREES = 35;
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
function turnsBackAt({ line, along }: Measured, at: number, metres: readonly number[], apart: number): boolean {
  const tip = pointAt(line, along, at);
  const room = Math.min(at, along.at(-1)! - at);
  // The ends of the ride may cut the longer looks short, never the first real one.
  if (room < Math.min(60, metres.at(-1)!)) return false;
  return metres.every((meters) => {
    if (room < meters) return true;
    const [before, after] = [pointAt(line, along, at - meters), pointAt(line, along, at + meters)];
    return haversine(before, after) <= apart && haversine(tip, before) > meters * 0.6;
  });
}

/** Every place the rider's own line doubles back. */
function turnarounds(rider: Measured): readonly number[] {
  const out: number[] = [];
  for (let index = 1; index < rider.line.length - 1; index += 1) {
    const at = rider.along[index]!;
    if (at - (out.at(-1) ?? -Infinity) > 60 && turnsBackAt(rider, at, BACK_METERS, BACK_APART_METERS)) out.push(at);
  }
  // Back and on again at once goes nowhere: neither is a turnaround.
  return out.filter((at, index) => !(at - (out[index - 1] ?? -Infinity) < BACK_AND_ON_METERS || (out[index + 1] ?? Infinity) - at < BACK_AND_ON_METERS));
}

/** How far the matcher's path lies on itself either side of its U-turn: the side trip it made up. */
function spurAround(path: Measured, at: number): number {
  const room = Math.min(at, path.along.at(-1)! - at);
  let reach = 0;
  for (let meters = 5; meters <= room; meters += 5) {
    if (haversine(pointAt(path.line, path.along, at - meters), pointAt(path.line, path.along, at + meters)) > SPUR_APART_METERS) break;
    reach = meters;
  }
  return reach;
}

/** Degrees the line bends at `at`, clockwise. */
function bendAt({ line, along }: Measured, at: number): number {
  const here = pointAt(line, along, at);
  const heading = (from: Coordinate, to: Coordinate): number =>
    (Math.atan2((to.lon - from.lon) * Math.cos((here.lat * Math.PI) / 180), to.lat - from.lat) * 180) / Math.PI;
  return ((heading(here, pointAt(line, along, at + LOOK_METERS)) - heading(pointAt(line, along, at - LOOK_METERS), here) + 540) % 360) - 180;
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

/** Walks the two lines together. The path is no road from a point in `breaks` to the next one. */
function walkTogether(rider: Measured, path: Measured, breaks: readonly number[] = []): Walk {
  const pathTotal = path.along.at(-1)!;
  const riderTotal = rider.along.at(-1)!;
  const pairs: { readonly path: number; readonly rider: number }[] = [];
  const gapEnds: number[] = [];
  let last = { path: 0, rider: 0 };
  let missed = 0;
  for (let at = 0; at <= pathTotal; at += STEP_METERS) {
    if (breaks.includes(segmentAt(path.along, at))) continue;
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
  /** The router's own line along it, for a line short enough to be one road. */
  readonly road?: readonly Coordinate[] | undefined;
}

/** The router's turns moved onto the rider's own line, or `null` when they cannot be trusted there. */
export function turnsAlongLine(
  line: readonly Coordinate[],
  matched: { readonly geometry: readonly Coordinate[]; readonly instructions: readonly RouteInstruction[]; readonly breaks?: readonly number[] | undefined },
): LineTurns | null {
  if (line.length < 2 || matched.geometry.length < 2 || matched.instructions.length === 0) return null;
  const rider: Measured = { line, along: cumulative(line) };
  const path: Measured = { line: matched.geometry, along: cumulative(matched.geometry) };
  const total = rider.along.at(-1)!;
  if (total === 0) return null;
  const walk = walkTogether(rider, path, matched.breaks);
  if (walk.missed > total * MAX_MISSED_SHARE) return null;
  const { pairs, gapEnds } = walk;

  const kept: { readonly at: number; readonly turn: RouteInstruction }[] = [];
  const own = turnarounds(rider);
  const back: number[] = [];
  const isBack = (turn: RouteInstruction): boolean => turn.maneuver === "uturn" || /^make a u-?turn\b/i.test(turn.text);
  const places = matched.instructions.flatMap((turn) => {
    const at = turn.geometryIndex === undefined ? undefined : path.along[turn.geometryIndex];
    return at === undefined || turn.type === "finish" || turn.type === "via" ? [] : [{ turn, at }];
  });
  let pair = 0;
  const near = (pathAt: number): { readonly from: number; readonly to: number } => {
    while (pair < pairs.length - 1 && pairs[pair + 1]!.path <= pathAt) pair += 1;
    return { from: Math.max(kept.at(-1)?.at ?? 0, (pairs[pair]?.rider ?? 0) - LOOK_METERS), to: (pairs[pair + 1]?.rider ?? total) + LOOK_METERS };
  };
  // The matcher's own side trips, each with the road it came back to. None of their turns are the ride's.
  const spurs = places.filter(({ turn }) => isBack(turn)).flatMap(({ at }) => {
    const { from, to } = near(at);
    const tip = pointAt(path.line, path.along, at);
    const ridden = rider.along.find((place, index) => index > 0 && place >= from - STEP_REACH_METERS && place <= to + STEP_REACH_METERS
      && haversine(rider.line[index]!, tip) <= STEP_METERS && BACK_CONFIRMED.some(({ metres, apart }) => turnsBackAt(rider, place, metres, apart)));
    if (ridden !== undefined) { back.push(ridden); return []; }
    const reach = spurAround(path, at);
    return [{ from: at - reach - 5, to: at + reach + 5, base: at + reach }];
  });
  pair = 0;
  for (const { turn, at: pathAt } of places) {
    if (isBack(turn)) continue;
    const spur = spurs.find(({ from, to }) => pathAt >= from && pathAt <= to);
    // Where it overshot a corner, the way back in names the road the ride really takes there.
    if (spur !== undefined && pathAt < spur.base - SPUR_BASE_METERS) continue;
    const { from, to } = near(pathAt);
    const at = placeOn(
      rider, pointAt(path.line, path.along, pathAt),
      spur === undefined ? pointAt(path.line, path.along, pathAt - LOOK_METERS) : null, pointAt(path.line, path.along, pathAt + LOOK_METERS),
      LOOK_METERS, from, to,
    );
    if (at === null) continue;
    const bend = spur === undefined ? null : bendAt(rider, at);
    if (bend !== null && Math.abs(bend) < REAL_BEND_DEGREES) continue;
    const side = bend === null ? null : bend < 0 ? "left" : "right";
    kept.push({
      at: Math.max(kept.at(-1)?.at ?? 0, cornerNear(rider, at)),
      turn: side === null ? turn : { ...turn, type: "turn", maneuver: side, text: `Turn ${side}${turn.roadName ? ` onto ${turn.roadName}` : ""}` },
    });
  }
  // The line's own turnaround, unless the router's turns already take the rider through it.
  for (const at of own) if (!back.some((known) => Math.abs(known - at) <= STEP_REACH_METERS) && !kept.some((entry) => Math.abs(entry.at - at) <= LOOK_METERS && entry.turn.type !== "continue")) back.push(at);
  for (const at of back) kept.push({ at, turn: { text: TRACK_TURNS_BACK, type: "turn", maneuver: "uturn", distanceMeters: 0, durationSeconds: 0 } });
  if (kept.length === 0) return null;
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
