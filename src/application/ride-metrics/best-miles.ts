/**
 * The best miles of a ride that was ridden: the part its rider would talk about,
 * marked on the road they really took, so they can keep it, send only that, or
 * build another ride around it.
 *
 * It never reaches the ends of the ride or the rider's home. That is a rule of
 * the stretch itself, not a switch: what is not in it cannot be shared by it.
 */

import { cutLine, fewerPoints, heldAgainst, MIN_KEPT_METERS, stretchOn, stretchWorthKeeping, UNNAMED_STRETCH } from "@/application/planner/keep-stretch";
import { SAME_ROAD_METERS } from "@/application/planner/road-under";
import { chainage } from "@/application/ride-session/rejoin-splice";
import type { SurfaceRunSpan } from "@/application/ride-session/surface-ahead";
import { haversine, pointToSegmentDistanceMeters } from "@/domain/geometry/analysis";
import type { RoadSpanId } from "@/domain/ride/ids";
import type { Coordinate } from "@/domain/ride/types";
import type { RouteInstruction } from "@/domain/route/types";
import { HIDE_ZONE_METERS } from "@/domain/sharing/privacy";

/** Points of a trace closer together than this are one place: a red light, a gas stop. */
const RIDDEN_POINT_METERS = 12;
/** Either end can be moved this much farther out. */
const REACH_METERS = 8_000;
/** A ride with this much of it unpaved was ridden for that. */
const LOOSE_SHARE = 0.2;
/** As far as a share hides an end, and as far again as the road may lie beside the ridden line. */
const CLEAR_METERS = HIDE_ZONE_METERS + SAME_ROAD_METERS;
/** The road as ridden and as planned are the same length to within this. */
const SAME_LENGTH_SHARE = 0.15;
/** A trace cuts corners and drifts, so a road is ridden with this much of it, not all of it. */
const RIDDEN_SHARE = 0.9;

/** A trace as the road it went along, without the dots a stop leaves behind. */
export function riddenLine(trace: readonly Coordinate[]): readonly Coordinate[] {
  const first = trace[0];
  if (first === undefined) return [];
  const line: Coordinate[] = [first];
  for (const point of trace) if (haversine(line.at(-1)!, point) >= RIDDEN_POINT_METERS) line.push(point);
  // It ends where the rider did, however short the last bit was.
  const end = trace.at(-1)!;
  if (haversine(line.at(-1)!, end) > 0) line.push(end);
  return line;
}

/** Kept with a recording: metres along its {@link riddenLine}. */
export interface BestMiles {
  /** The road it is mostly on; `null` when nobody knows. */
  readonly name: string | null;
  readonly fromMeters: number;
  readonly toMeters: number;
}

/** The ride that was planned, as the ride screen still holds it when the ride ends. */
export interface RiddenPlan {
  readonly line: readonly Coordinate[];
  readonly instructions?: readonly RouteInstruction[] | undefined;
  /** In metres along `line`. */
  readonly surfaceRuns?: readonly SurfaceRunSpan[] | undefined;
}

/** The plan's best road, when it was really ridden: it has a name and a known surface, which a trace alone does not. */
function bestOfPlan(line: readonly Coordinate[], plan: RiddenPlan): BestMiles | null {
  if (plan.line.length < 3) return null;
  const chain = chainage(plan.line);
  const total = chain.at(-1)!;
  const runs = (plan.surfaceRuns ?? []).map(({ kind, from, to }) => ({ kind, from: from / total, to: to / total }));
  const loose = runs.reduce((sum, { kind, from, to }) => (kind === "gravel" || kind === "dirt" ? sum + to - from : sum), 0);
  const best = stretchWorthKeeping({ line: plan.line, instructions: plan.instructions, surfaceRuns: runs, taste: loose >= LOOSE_SHARE ? "mixed" : "curvy" });
  if (best === null) return null;
  const road = cutLine(plan.line, chain, best.fromMeters, best.toMeters);
  const on = stretchOn(line, road);
  const meters = best.toMeters - best.fromMeters;
  if (on === null || Math.abs(on.toMeters - on.fromMeters - meters) > meters * SAME_LENGTH_SHARE) return null;
  const ridden = heldAgainst({ id: "span_ridden" as RoadSpanId, direction: "forward", anchorRefs: [road[0]!, road.at(-1)!] }, road, line);
  return ridden.coveredMeters >= ridden.totalMeters * RIDDEN_SHARE ? { ...on, name: best.name === UNNAMED_STRETCH ? null : best.name } : null;
}

/** The best miles of a trace, found once when the ride ends; `null` for a ride too short to have any. */
export function bestMilesOf(trace: readonly Coordinate[], plan: RiddenPlan | null): BestMiles | null {
  const line = riddenLine(trace);
  if (line.length < 3) return null;
  const planned = plan === null ? null : bestOfPlan(line, plan);
  if (planned !== null) return planned;
  // A trace says where it bends, and nothing about its names or its surface.
  const own = stretchWorthKeeping({ line, taste: "curvy" });
  return own === null ? null : { fromMeters: own.fromMeters, toMeters: own.toMeters, name: null };
}

/** The best miles as the rider can move them, along the line they rode. */
export interface MilesToKeep {
  readonly line: readonly Coordinate[];
  readonly chain: readonly number[];
  readonly name: string | null;
  readonly fromMeters: number;
  readonly toMeters: number;
  /** How far out each end may go: never to where the ride began or ended, nor past the rider's home. */
  readonly leastMeters: number;
  readonly mostMeters: number;
}

const usable = (best: BestMiles | null | undefined, total: number): best is BestMiles => best != null
  && Number.isFinite(best.fromMeters) && Number.isFinite(best.toMeters) && best.fromMeters >= 0 && best.toMeters > best.fromMeters && best.toMeters <= total + 1
  && (best.name === null || typeof best.name === "string");

/** What of a ride can be kept and shared; `null` when nothing of it is far enough from its ends. */
export function milesToKeep(trace: readonly Coordinate[], best: BestMiles | null | undefined, homes: readonly Coordinate[] = []): MilesToKeep | null {
  const line = riddenLine(trace);
  if (line.length < 3) return null;
  const chain = chainage(line);
  const found = usable(best, chain.at(-1)!) ? best : bestMilesOf(trace, null);
  if (found === null) return null;
  // The parts of the ride that stay clear of every place that is the rider's own.
  const own = [line[0]!, line.at(-1)!, ...homes];
  const parts: { from: number; to: number }[] = [];
  let open = false;
  // Piece by piece, not point by point: two fixes far apart can have the rider's home between them.
  for (let index = 1; index < line.length; index += 1) {
    const clear = own.every((place) => pointToSegmentDistanceMeters(place, line[index - 1]!, line[index]!) >= CLEAR_METERS);
    if (clear && open) parts[parts.length - 1]!.to = chain[index]!;
    else if (clear) parts.push({ from: chain[index - 1]!, to: chain[index]! });
    open = clear;
  }
  const shared = (part: { from: number; to: number }): number => Math.min(part.to, found.toMeters) - Math.max(part.from, found.fromMeters);
  const part = parts.reduce<{ from: number; to: number } | null>((most, each) => (most === null || shared(each) > shared(most) ? each : most), null);
  if (part === null || shared(part) < MIN_KEPT_METERS) return null;
  const [fromMeters, toMeters] = [Math.max(part.from, found.fromMeters), Math.min(part.to, found.toMeters)];
  return { line, chain, name: found.name, fromMeters, toMeters, leastMeters: Math.max(part.from, fromMeters - REACH_METERS), mostMeters: Math.min(part.to, toMeters + REACH_METERS) };
}

/** One end moved, never past the other or out of reach. */
export function moveMiles(miles: MilesToKeep, end: "from" | "to", at: number): MilesToKeep {
  return end === "from" ? { ...miles, fromMeters: Math.max(miles.leastMeters, Math.min(at, miles.toMeters - MIN_KEPT_METERS)) }
    : { ...miles, toMeters: Math.min(miles.mostMeters, Math.max(at, miles.fromMeters + MIN_KEPT_METERS)) };
}

/** Just those miles, in few enough points to send whole. */
export function milesLine(miles: MilesToKeep): readonly Coordinate[] {
  return fewerPoints(cutLine(miles.line, miles.chain, miles.fromMeters, miles.toMeters));
}
