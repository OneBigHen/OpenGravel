/**
 * "Keep this stretch": the road a rider rides for, held on to while everything
 * around it changes.
 *
 * A kept stretch is the ride's own line between two places, in the direction it
 * is ridden, stored with the ride as a `must` road span. A name or two points
 * would not do: roads change names and cross themselves. Every ride shown is
 * held against that line, and a new plan has to go along it or say it cannot.
 */

import { chainage, nearestAlong, pointAlong } from "@/application/ride-session/rejoin-splice";
import { shortRoad } from "@/application/planner/ride-set";
import type { RoadTaste } from "@/application/planner/ride-set";
import { haversine, pointToSegmentDistanceMeters } from "@/domain/geometry/analysis";
import { measureRoadBends } from "@/domain/geometry/road-bends";
import { DEFAULT_SPAN_EVALUATION_POLICY, evaluateRoadSpan, isKeptStretch, metersRidden } from "@/domain/road/spans";
import type { Coordinate, RideIntent, RoadSpanConstraint } from "@/domain/ride/types";
import type { RouteInstruction } from "@/domain/route/types";

const METERS_PER_MILE = 1609.344;
/** Shorter than this is a road passed through, not one ridden for. */
export const MIN_KEPT_METERS = 0.5 * METERS_PER_MILE;
/** A suggestion is a stretch to remember, not half the ride. */
const MIN_SUGGESTED_METERS = 1.5 * METERS_PER_MILE;
const MAX_SUGGESTED_METERS = 12 * METERS_PER_MILE;
/** What a suggestion must hold of what the rider asked for. */
const MIN_BEND_METERS = 600;
const MIN_LOOSE_METERS = 0.75 * METERS_PER_MILE;
/** The server takes this many places in one request. */
const MAX_PLACES = 8;
/** With more stops than this of the rider's own there is no room left to hold a kept road by. */
export const MOST_STOPS_WITH_KEPT = MAX_PLACES - 2;
/** Points of a drawn line can be this far apart on a straight road. */
const END_REACH_METERS = 1_000;
/** One place about this often keeps the router on the road between them. */
const PLACE_EVERY_METERS = 1_500;

/** A stretch of a ride, in metres along its drawn line. */
export interface KeepableStretch {
  readonly fromMeters: number;
  readonly toMeters: number;
  /** "Mountain Rd", or what it is when no road has a name. */
  readonly name: string;
}

interface SurfaceRunShare { readonly kind: string; readonly from: number; readonly to: number }

export interface RoadPiece { readonly name: string; readonly from: number; readonly to: number }

const plainName = (name: string | undefined): string => (name ?? "").replace(/\s*\(.*?\)/g, "").split(/[;,]/)[0]?.trim() ?? "";

/** The roads of a ride in the order it takes them, each once per time it is ridden. */
export function piecesOf(chain: readonly number[], instructions: readonly RouteInstruction[] | undefined): readonly RoadPiece[] {
  const total = chain.at(-1) ?? 0;
  const starts = (instructions ?? []).flatMap((step) => {
    const at = step.geometryIndex === undefined ? undefined : chain[step.geometryIndex];
    return at === undefined ? [] : [{ at, name: plainName(step.roadName) }];
  });
  const pieces: RoadPiece[] = [];
  for (const [index, { at, name }] of starts.entries()) {
    const to = starts[index + 1]?.at ?? total;
    const last = pieces.at(-1);
    if (!(to > at)) continue;
    // "Keep left" on the same road is still that road.
    if (last !== undefined && last.name === name) pieces[pieces.length - 1] = { ...last, to };
    else pieces.push({ name, from: at, to });
  }
  return pieces;
}

/** As many points as one request carries for a kept road (`MAX_PROVIDER_SPAN_CORRIDOR_POINTS`). */
const MAX_STRETCH_POINTS = 256;

/** The same road in few enough points to send whole: the ones its shape needs, straight pieces thinned first. */
export function fewerPoints(line: readonly Coordinate[], most = MAX_STRETCH_POINTS): readonly Coordinate[] {
  if (line.length <= most) return line;
  // Keep splitting where the line is farthest from what is kept so far.
  const kept = new Set([0, line.length - 1]);
  const farthest = (from: number, to: number): { readonly from: number; readonly to: number; readonly at: number; readonly off: number } => {
    let [at, off] = [-1, -1];
    for (let index = from + 1; index < to; index += 1) {
      const away = pointToSegmentDistanceMeters(line[index]!, line[from]!, line[to]!);
      if (away > off) [at, off] = [index, away];
    }
    return { from, to, at, off };
  };
  const open = [farthest(0, line.length - 1)];
  while (kept.size < most) {
    const next = open.reduce((best, piece, index) => (piece.off > (open[best]?.off ?? -1) ? index : best), 0);
    const [piece] = open.splice(next, 1);
    if (piece === undefined || piece.at < 0) break;
    kept.add(piece.at);
    open.push(farthest(piece.from, piece.at), farthest(piece.at, piece.to));
  }
  return line.filter((_, index) => kept.has(index));
}

/** The part of `line` between two distances along it, ends included. */
export function cutLine(line: readonly Coordinate[], chain: readonly number[], fromMeters: number, toMeters: number): readonly Coordinate[] {
  const [start, end] = [pointAlong(line, chain, fromMeters), pointAlong(line, chain, toMeters)];
  const inside = line.filter((_, index) => chain[index]! > start.alongMeters + 0.5 && chain[index]! < end.alongMeters - 0.5);
  return [start.coordinate, ...inside, end.coordinate].map(({ lon, lat }) => ({ lon, lat }));
}

const looseBetween = (runs: readonly SurfaceRunShare[] | undefined, total: number, from: number, to: number): number =>
  (runs ?? []).reduce((sum, run) => (run.kind !== "gravel" && run.kind !== "dirt" ? sum
    : sum + Math.max(0, Math.min(to, run.to * total) - Math.max(from, run.from * total))), 0);

function bendsBetween(line: readonly Coordinate[], chain: readonly number[], from: number, to: number): number {
  const slice = cutLine(line, chain, from, to);
  const meters = chainage(slice).at(-1) ?? 0;
  return measureRoadBends(slice, [{ meters, roadClass: "tertiary", urbanDensity: "rural" }])?.bendMeters ?? 0;
}

/** The road the stretch is mostly on. */
export function stretchName(chain: readonly number[], instructions: readonly RouteInstruction[] | undefined, fromMeters: number, toMeters: number): string | null {
  const meters = new Map<string, number>();
  for (const piece of piecesOf(chain, instructions)) {
    const on = Math.min(toMeters, piece.to) - Math.max(fromMeters, piece.from);
    if (on > 0 && piece.name !== "") meters.set(piece.name, (meters.get(piece.name) ?? 0) + on);
  }
  const most = [...meters].sort((a, b) => b[1] - a[1])[0];
  return most === undefined ? null : shortRoad(most[0]);
}

/** What a stretch is called when no road along it has a name. */
export const UNNAMED_STRETCH = "this stretch";
/** With no one road standing out, this much of the ride is offered. */
const WINDOW_METERS = 5 * METERS_PER_MILE;
/** Shorter rides have nothing to choose from: the whole ride is the stretch. */
const LEAST_RIDE_METERS = 2 * WINDOW_METERS;

/**
 * The part of a ride its rider would talk about afterwards: the most of what
 * they asked for, on one named road where one stands out, else in one five-mile
 * stretch. `null` only for a ride too short to have a part.
 */
export function stretchWorthKeeping(input: {
  readonly line: readonly Coordinate[];
  readonly instructions?: readonly RouteInstruction[] | undefined;
  readonly surfaceRuns?: readonly SurfaceRunShare[] | undefined;
  readonly taste: RoadTaste;
}): KeepableStretch | null {
  const { line, instructions, surfaceRuns, taste } = input;
  if (line.length < 3) return null;
  const chain = chainage(line);
  const total = chain.at(-1)!;
  if (total < LEAST_RIDE_METERS) return null;
  const roads = piecesOf(chain, instructions)
    .filter(({ name, from, to }) => name !== "" && !/^(ramp|exit)\b/i.test(name) && to - from >= MIN_SUGGESTED_METERS && to - from <= Math.min(MAX_SUGGESTED_METERS, total * 0.6));
  // A name is only looked up for the one that is offered.
  const windows = Array.from({ length: Math.floor((total - WINDOW_METERS) / (WINDOW_METERS / 2)) + 1 }, (_, index) => ({ name: "", from: (index * WINDOW_METERS) / 2, to: (index * WINDOW_METERS) / 2 + WINDOW_METERS }));
  const best = (pieces: readonly RoadPiece[], least: number, worth: (from: number, to: number) => number): KeepableStretch | null => {
    const ranked = pieces.map((piece) => ({ piece, value: worth(piece.from, piece.to) })).filter(({ value }) => value >= least).sort((a, b) => b.value - a.value)[0];
    return ranked === undefined ? null : { fromMeters: ranked.piece.from, toMeters: ranked.piece.to,
      name: ranked.piece.name === "" ? stretchName(chain, instructions, ranked.piece.from, ranked.piece.to) ?? UNNAMED_STRETCH : shortRoad(ranked.piece.name) };
  };
  const loose = (from: number, to: number): number => looseBetween(surfaceRuns, total, from, to);
  const bends = (from: number, to: number): number => bendsBetween(line, chain, from, to);
  return (taste === "curvy" ? null : best(roads, MIN_LOOSE_METERS, loose) ?? best(windows, MIN_LOOSE_METERS, loose))
    ?? best(roads, MIN_BEND_METERS, bends) ?? best(windows, 0, bends);
}

/** Where along `line` a stretch cut from it (or from one like it) lies; `null` when it does not go that way. */
export function stretchOn(line: readonly Coordinate[], stretch: readonly Coordinate[]): { readonly fromMeters: number; readonly toMeters: number } | null {
  if (line.length < 2 || stretch.length < 2) return null;
  const chain = chainage(line);
  const total = chain.at(-1)!;
  const meters = lengthOf(stretch);
  const [start, end] = [stretch[0]!, stretch.at(-1)!];
  // A ride can pass one end twice: only the pass with the other end the right distance on is this stretch.
  let best: { readonly at: number; readonly off: number } | null = null;
  for (const [index, point] of line.entries()) {
    const at = chain[index]!;
    const nearStart = haversine(point, start);
    if (nearStart > END_REACH_METERS || at + meters > total + END_REACH_METERS) continue;
    const off = nearStart + haversine(pointAlong(line, chain, at + meters).coordinate, end);
    if (best === null || off < best.off) best = { at, off };
  }
  if (best === null || best.off > 2 * END_REACH_METERS) return null;
  const fromMeters = nearestAlong(line, chain, start, best.at - END_REACH_METERS, best.at + END_REACH_METERS);
  const toMeters = nearestAlong(line, chain, end, fromMeters + meters - 2 * END_REACH_METERS, fromMeters + meters + 2 * END_REACH_METERS);
  return toMeters > fromMeters ? { fromMeters, toMeters } : null;
}

/** Places along a stretch, both ends included, near enough together that no other road is shorter between them. */
export function placesAlong(stretch: readonly Coordinate[], most: number): readonly Coordinate[] {
  const chain = chainage(stretch);
  const total = chain.at(-1) ?? 0;
  const count = Math.max(2, Math.min(most, Math.ceil(total / PLACE_EVERY_METERS) + 1));
  return Array.from({ length: count }, (_, index) => {
    const { lon, lat } = pointAlong(stretch, chain, (total * index) / (count - 1)).coordinate;
    return { lon, lat };
  });
}

/** The road spans a loop request carries, as far as this needs them. */
interface KeptInRequest {
  readonly mode: "must" | "prefer" | "avoid";
  readonly direction: "forward" | "reverse" | "either";
  readonly anchors: readonly Coordinate[];
  readonly corridor?: readonly Coordinate[];
}

const lengthOf = (points: readonly Coordinate[]): number => points.reduce((sum, point, index) => (index === 0 ? 0 : sum + haversine(points[index - 1]!, point)), 0);

/**
 * The places a loop has to go through: the rider's stops in their own order, and
 * each kept stretch as places along it, put in where it takes the loop least out
 * of its way. A stretch is never split by a stop.
 */
export function throughKept(origin: Coordinate, stops: readonly Coordinate[], spans: readonly KeptInRequest[]): readonly Coordinate[] {
  const kept = spans.filter(({ mode, anchors }) => mode === "must" && anchors.length >= 2);
  if (kept.length === 0) return [...stops];
  const each = Math.floor((MAX_PLACES - stops.length) / kept.length);
  if (each < 2) return [...stops];
  let groups: readonly (readonly Coordinate[])[] = stops.map((stop) => [stop]);
  for (const span of kept) {
    const forward = placesAlong(span.corridor !== undefined && span.corridor.length >= 2 ? span.corridor : span.anchors, each);
    const places = span.direction === "reverse" ? [...forward].reverse() : forward;
    const orders = Array.from({ length: groups.length + 1 }, (_, at) => [...groups.slice(0, at), places, ...groups.slice(at)]);
    groups = orders.reduce((best, order) => (lengthOf([origin, ...order.flat(), origin]) < lengthOf([origin, ...best.flat(), origin]) ? order : best));
  }
  return groups.flat();
}

/** How a ride stands to a kept stretch. */
export interface KeptVerdict {
  /** All of it, the way the rider rides it; some of it; none worth the name; or it cannot be told. */
  readonly verdict: "kept" | "partly" | "lost" | "unknown";
  readonly coveredMeters: number;
  readonly totalMeters: number;
}

/** Fine enough for a road, coarse enough for three rides at once on a phone. */
const COMPARE_POLICY = { ...DEFAULT_SPAN_EVALUATION_POLICY, coverageSampleMeters: 40 };
/** Crossing a road, or a corner of it, is not riding it. */
const PARTLY_SHARE = 0.15;

export function heldAgainst(span: Pick<RoadSpanConstraint, "id" | "direction" | "anchorRefs">, stretch: readonly Coordinate[] | null, line: readonly Coordinate[]): KeptVerdict {
  if (stretch === null || stretch.length < 2 || line.length < 2) return { verdict: "unknown", coveredMeters: 0, totalMeters: 0 };
  const totalMeters = lengthOf(stretch);
  const { status, coveredMeters } = evaluateRoadSpan({ id: span.id, mode: "must", direction: span.direction, anchorRefs: span.anchorRefs, geometry: stretch }, { geometry: line }, COMPARE_POLICY);
  const verdict = status === "satisfied" ? "kept"
    // Its roads are there, but which way they are ridden cannot be read: never called kept, nor anything else.
    : status === "unavailable" ? "unknown"
    : coveredMeters / totalMeters >= PARTLY_SHARE ? "partly" : "lost";
  return { verdict, coveredMeters, totalMeters };
}

/** What a new way to ride on costs of the kept road that was still ahead: all of what was left, or part of it. */
export type KeptLoss = "all" | "part";

/** Less than this is a corner of it, or two measurements that differ. */
const LOST_METERS = 400;
const LOST_SHARE = 0.05;

/**
 * `null` when the new way rides as much of it, there was none of it left, or it
 * cannot be told. Only riding it the way it is kept counts, before and after:
 * the way back over a road already ridden is not that road still to come. What
 * is lost is held against what was left, not against the whole road.
 */
export function keptLoss(span: Pick<RoadSpanConstraint, "direction">, stretch: readonly Coordinate[] | null, ahead: readonly Coordinate[], now: readonly Coordinate[]): KeptLoss | null {
  if (stretch === null || stretch.length < 2 || ahead.length < 2 || now.length < 2) return null;
  const [left, still] = [metersRidden(stretch, span.direction, ahead, COMPARE_POLICY), metersRidden(stretch, span.direction, now, COMPARE_POLICY)];
  if (left - still < Math.max(LOST_METERS, left * LOST_SHARE)) return null;
  return still < left * PARTLY_SHARE ? "all" : "part";
}

/** The stretch the rider keeps in this ride, if any. */
export function keptIn(intent: Pick<RideIntent, "roadSpans">): RoadSpanConstraint | null {
  return intent.roadSpans.find(isKeptStretch) ?? null;
}

