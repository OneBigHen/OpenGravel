/**
 * The way around a closed or forbidden stretch of a ready-made ride.
 *
 * The ride is somebody's own line, so only the shut stretch is replaced: it
 * leaves the line before it, the router finds the way with the rider's bike and
 * its usual road checks, and it comes back onto the line after it. The new line
 * is checked as a whole before it is offered, and nothing changes until the
 * rider picks it. No way around is an answer too.
 */

import type { CatalogEntry } from "@/application/explore/catalog";
import { stoppingNotices, type LineBlock, type LineCheck } from "@/application/route-intelligence/line-check";
import { wayBetween } from "@/application/ride-session/guided-reroute";
import { angleBetween, bearingOf, chainage, legTurnsBack, nearestAlong, pointAlong, type LinePoint } from "@/application/ride-session/rejoin-splice";
import { buildRerouteRequest } from "@/application/ride-session/reroute";
import { ringsOffMarkedRoads } from "@/application/persistence/marked-road-repository";
import { currentRiderReportRings } from "@/application/persistence/rider-report-repository";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate, RideIntent } from "@/domain/ride/types";
import { profileFor } from "@/infrastructure/routing/graphhopper/profiles";

import { MAX_PROVIDER_AVOID_RINGS, type ProviderCandidate, type ProviderRouteRequest } from "./route-provider";

/** The router is asked for a way from this far before the shut stretch to this far after it, then from further. */
const REACHES: readonly number[] = [1_200, 4_000];
/** Its road may come back from further along: the ride is looked at this much beyond, so it is met at the first junction. */
const BEYOND_METERS = 8_000;
/** The new road is on the ride this close to it. */
const ON_LINE_METERS = 20;
/** Leaving or meeting the ride sharper than this is turning back, not turning off. */
const TURN_BACK_DEGREES = 150;
/** Shut stretches closer than this are gone around in one go. */
const TOGETHER_METERS = 1_000;
/** Each one asks the router several times: a ride with more is a ride to plan anew. */
export const MAX_WAYS_AROUND = 4;
/** A way around longer than this is another ride. */
const MAX_ADDED_METERS = 40_000;

export interface WayAround {
  readonly line: readonly Coordinate[];
  readonly addedMeters: number;
  readonly addedSeconds: number;
  /** The new road, to be shown on the map. */
  readonly detours: readonly (readonly Coordinate[])[];
}

export interface WayAroundDependencies {
  readonly provider: {
    beginAttempt(identity: { readonly rideId: string; readonly rideRevision: number; readonly planningGeneration: number }): void;
    candidates(request: ProviderRouteRequest, signal: AbortSignal): Promise<{ readonly candidates: readonly ProviderCandidate[] }>;
  };
  /** The road check on the finished line; `null` when nobody answered. */
  readonly check: (line: readonly Coordinate[]) => Promise<LineCheck | null>;
}

function together(blocks: readonly LineBlock[]): readonly LineBlock[] {
  const out: LineBlock[] = [];
  for (const block of blocks) {
    const last = out.at(-1);
    if (last !== undefined && block.fromMeters - last.toMeters < TOGETHER_METERS) {
      out[out.length - 1] = { fromMeters: last.fromMeters, toMeters: Math.max(last.toMeters, block.toMeters), avoid: [...last.avoid, ...block.avoid] };
    } else out.push(block);
  }
  return out;
}

interface Replacement {
  readonly from: LinePoint;
  readonly to: LinePoint;
  readonly road: readonly Coordinate[];
  readonly meters: number;
  readonly seconds: number;
}

/** The first direction `road` really goes in, or the last one when read from its end. */
function directionOf(road: readonly Coordinate[], end: "start" | "finish"): number | null {
  const points = end === "start" ? road : [...road].reverse();
  const far = points.find((point) => haversine(points[0]!, point) >= 5);
  return far === undefined ? null : end === "start" ? bearingOf(points[0]!, far) : bearingOf(far, points[0]!);
}

/**
 * The router is asked between two points, but its road leaves the ride where it
 * first has to and meets it again where it first can: usually junctions nearer
 * the closure, so only the part that is off the ride is kept.
 */
function trimmed(candidate: ProviderCandidate, line: readonly Coordinate[], chain: readonly number[], block: LineBlock, before: number, after: number): Replacement | null {
  const road = candidate.geometry;
  const alongIn = (point: Coordinate, from: number, to: number): LinePoint | null => {
    const at = pointAlong(line, chain, nearestAlong(line, chain, point, from, to));
    return haversine(at.coordinate, point) <= ON_LINE_METERS ? at : null;
  };
  let leaves = -1;
  let from: LinePoint | null = null;
  let to: LinePoint | null = null;
  for (let index = 0; index < road.length; index += 1) {
    const back = alongIn(road[index]!, before, block.fromMeters);
    if (back !== null) { leaves = index; from = back; continue; }
    if (from === null) continue;
    const ahead = alongIn(road[index]!, block.toMeters, after);
    if (ahead === null) continue;
    to = ahead;
    const kept = [from.coordinate, ...road.slice(leaves, index + 1), to.coordinate];
    const [leaving, meeting] = [directionOf(kept, "start"), directionOf(kept, "finish")];
    const rides = (at: LinePoint): number => bearingOf(line[at.segmentIndex]!, line[at.segmentIndex + 1]!);
    if (leaving === null || meeting === null || angleBetween(leaving, rides(from)) > TURN_BACK_DEGREES || angleBetween(meeting, rides(to)) > TURN_BACK_DEGREES) return null;
    const meters = chainage(kept).at(-1)!;
    if (legTurnsBack({ geometry: kept, distanceMeters: meters, durationSeconds: 0 })) return null;
    return { from, to, road: kept, meters, seconds: candidate.distanceMeters > 0 ? candidate.durationSeconds * meters / candidate.distanceMeters : 0 };
  }
  return null;
}

/** `null`: no way around was found that passes every check. */
export async function findWayAround(
  input: { readonly line: readonly Coordinate[]; readonly blocks: readonly LineBlock[]; readonly intent: RideIntent; readonly signal: AbortSignal },
  { provider, check }: WayAroundDependencies,
): Promise<WayAround | null> {
  const { line, signal } = input;
  const blocks = together(input.blocks);
  if (line.length < 2 || blocks.length === 0 || blocks.length > MAX_WAYS_AROUND) return null;
  const built = await buildRerouteRequest(
    { currentPosition: line[0]!, authoredIntent: { ...input.intent, roadSpans: [] }, remainingStopIds: [], completedStopIds: [] },
    { requestId: "ride-around", includeAlternatives: false, profileFor, extraAvoidRings: currentRiderReportRings(), resolveGeometry: () => Promise.resolve(null) },
  );
  if (!built.ok) return null;
  const chain = chainage(line);
  const total = chain.at(-1)!;
  const marks = ringsOffMarkedRoads({ places: [line[0]!, line.at(-1)!], ownLine: line });
  provider.beginAttempt({ rideId: "ride-around", rideRevision: 1, planningGeneration: 1 });

  /** One stretch, left and met again `reach` metres away on each side. */
  async function replace(index: number, reach: number, alsoOff: readonly (readonly Coordinate[])[]): Promise<Replacement | null> {
    const block = blocks[index]!;
    // Never back past the closure before, or on past the one after.
    const earliest = ((blocks[index - 1]?.toMeters ?? -block.fromMeters) + block.fromMeters) / 2;
    const latest = ((blocks[index + 1]?.fromMeters ?? 2 * total - block.toMeters) + block.toMeters) / 2;
    const [from, to] = [pointAlong(line, chain, Math.max(block.fromMeters - reach, earliest)), pointAlong(line, chain, Math.min(block.toMeters + reach, latest))];
    if (from.alongMeters >= block.fromMeters || to.alongMeters <= block.toMeters) return null;
    const request = wayBetween(built.ok ? built.request : null!, `${index}-${reach}`, from.coordinate, to.coordinate);
    const answer = await provider.candidates({
      ...request,
      originHeadingDegrees: bearingOf(line[from.segmentIndex]!, line[from.segmentIndex + 1]!),
      avoidPolygons: [...[...request.avoidPolygons, ...alsoOff].slice(0, MAX_PROVIDER_AVOID_RINGS - block.avoid.length), ...block.avoid],
    }, signal).catch(() => null);
    const candidate = answer?.candidates.find((entry) => entry.providerMetadata?.["bestRide"] === true) ?? answer?.candidates[0];
    const found = candidate === undefined ? null : trimmed(candidate, line, chain, block,
      Math.max(earliest, from.alongMeters - BEYOND_METERS), Math.min(latest, to.alongMeters + BEYOND_METERS));
    return found === null || found.meters - (found.to.alongMeters - found.from.alongMeters) > MAX_ADDED_METERS ? null : found;
  }

  const chosen = await Promise.all(blocks.map(async (_, index) => {
    // A way over a road the rider would rather not ride beats none past a closed one.
    for (const alsoOff of marks.length === 0 ? [marks] : [marks, []]) {
      for (const reach of REACHES) {
        const found = await replace(index, reach, alsoOff);
        if (found !== null || signal.aborted) return found;
      }
    }
    return null;
  }));
  if (signal.aborted || chosen.some((entry) => entry === null)) return null;

  const whole: Coordinate[] = [];
  let next = 0;
  let addedMeters = 0;
  let addedSeconds = 0;
  for (const entry of chosen as readonly Replacement[]) {
    const { from, to, road, meters, seconds } = entry;
    whole.push(...line.slice(next, from.segmentIndex + 1), ...road);
    next = to.segmentIndex + 1;
    const extra = meters - (to.alongMeters - from.alongMeters);
    addedMeters += extra;
    // Nobody timed the stretch left out, so it is taken at the new road's pace.
    addedSeconds += meters > 0 ? extra * seconds / meters : 0;
  }
  whole.push(...line.slice(next));
  const checked = await check(whole);
  if (checked === null || stoppingNotices(checked).length > 0) return null;
  return { line: whole, addedMeters, addedSeconds, detours: (chosen as readonly Replacement[]).map(({ road }) => road) };
}

/** The same ride on the way around: its line, miles and time move by exactly the detour. */
export function entryAround(entry: CatalogEntry, around: WayAround): CatalogEntry {
  return {
    ...entry,
    geometry: around.line,
    distanceKm: entry.distanceKm === null ? null : entry.distanceKm + around.addedMeters / 1000,
    ...(entry.estimatedTimeMinutes === undefined ? {} : { estimatedTimeMinutes: entry.estimatedTimeMinutes + around.addedSeconds / 60 }),
  };
}

