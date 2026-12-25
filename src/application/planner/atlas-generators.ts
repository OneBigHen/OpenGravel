/**
 * Bounded Gravel Atlas probes. The atlas is a source of route-shaping prizes;
 * the provider and the canonical planner gate remain authoritative for the
 * returned road. Each probe is one provider call so the family runner owns
 * ordering, cancellation and the shared call budget.
 */

import { atlasDirtLoopSequences, loopDirtTarget } from "./atlas-dirt-loops";
import { deadEndSpurRuleApplies, deadEndSpursOf } from "./dead-end-spur-eligibility";
import type { DeadEndSpur } from "@/domain/geometry/dead-end-spurs";
import { isUsableEvidence } from "@/domain/evidence/types";
import { haversine } from "@/domain/geometry/analysis";
import { distanceToLineMeters } from "@/domain/road/spans";
import type { Coordinate } from "@/domain/ride/types";
import { routeSimilarity } from "@/domain/route/diversity";
import type { RouteEvidence } from "@/domain/route/types";
import { indexRoute, lineOverlap, type RouteIndex } from "@/application/roads/route-overlap";
import type { GravelAtlasCorridor } from "@/application/roads/gravel-atlas";
import {
  searchCorridorPrizeLoops,
  type CorridorPrize,
} from "./corridor-prize-loop";
import type {
  ProviderCandidate,
  ProviderRoadSpan,
  ProviderRouteRequest,
  RouteCandidateProvider,
} from "./route-provider";

/**
 * The probe contract the atlas generators are built on. It was shared with the
 * deleted fun-route generator family; only the atlas family remains, so the few
 * declarations it needs live here.
 */
export type FunGeneratorId = string;
export type FunGeneratorAllocation = "fixed";

/** Hard caps for one family run. */
export interface FunGeneratorBudget {
  readonly maxProviderCalls: number;
  readonly deadlineMs: number;
}

export const MAX_FUN_GENERATOR_CALLS = 8;
export const MAX_FUN_GENERATOR_DEADLINE_MS = 30_000;
export const MAX_PROPOSALS_PER_GENERATOR = 4;

/** The measured facts a generated route is reported with. */
export interface FunRouteMeasurement {
  readonly fingerprint: string;
  readonly durationSeconds: number;
  readonly distanceMeters: number;
  readonly bendShare: number | null;
  readonly curvatureUnit: number | null;
  readonly backroadShare: number | null;
  readonly longestBendRunMeters: number | null;
}

/** An eligible production route the generators are measured against. */
export interface ProductionRoute {
  readonly id: string;
  readonly geometry: readonly Coordinate[];
  readonly measurement: FunRouteMeasurement;
}

/** Everything a generator may read when it proposes probes. Pure data. */
export interface FunGeneratorContext {
  readonly request: ProviderRouteRequest;
  readonly production: readonly ProductionRoute[];
  /** The pace to plan tours at while there is no production route to measure it from. */
  readonly paceMetersPerSecond?: number;
  readonly atlasCorridors?: readonly GravelAtlasCorridor[];
}

export interface FunProbeForecast {
  readonly curvatureUnit: number | null;
  readonly addedSeconds: number | null;
}

export type FunProviderCall = (request: ProviderRouteRequest) => Promise<ProviderCandidate | null>;

export interface FunProbeExecution {
  readonly sourceIds?: readonly string[];
  readonly candidate: ProviderCandidate | null;
  readonly adherence: number | null;
  readonly note: string;
}

export interface FunProbe {
  readonly id: string;
  readonly generator: FunGeneratorId;
  readonly maxProviderCalls: number;
  readonly sourceIds: readonly string[];
  readonly forecast: FunProbeForecast;
  readonly execute: (call: FunProviderCall) => Promise<FunProbeExecution>;
}

export interface FunCandidateGenerator {
  readonly id: FunGeneratorId;
  propose(context: FunGeneratorContext): readonly FunProbe[];
}

export type FunCandidateVerdict =
  | { readonly eligible: true; readonly measurement: FunRouteMeasurement }
  | { readonly eligible: false; readonly codes: readonly string[] };
export type FunCandidateVerifier = (candidate: ProviderCandidate) => Promise<FunCandidateVerdict>;

export type FunProbeStatus =
  | "new"
  | "duplicate"
  | "ineligible"
  | "no-route"
  | "failed"
  | "skipped-budget"
  | "skipped-deadline";

export interface FunProbeReport {
  readonly probeId: string;
  readonly generator: FunGeneratorId;
  readonly sourceIds: readonly string[];
  readonly status: FunProbeStatus;
  readonly providerCalls: number;
  readonly elapsedMs: number;
  readonly note: string;
  readonly adherence: number | null;
  readonly ineligibleCodes?: readonly string[];
  readonly duplicateOf?: string;
  readonly overlap?: number;
  readonly measurement?: FunRouteMeasurement;
}

/** An eligible, non-duplicate generated route, with provenance. */
export interface GeneratedFunCandidate {
  readonly probeId: string;
  readonly generator: FunGeneratorId;
  readonly sourceIds: readonly string[];
  readonly adherence: number | null;
  readonly candidate: ProviderCandidate;
  readonly measurement: FunRouteMeasurement;
}

export interface FunGeneratorReport {
  readonly allocation: FunGeneratorAllocation;
  readonly budget: FunGeneratorBudget;
  readonly providerCallsUsed: number;
  readonly elapsedMs: number;
  readonly proposals: Readonly<Partial<Record<FunGeneratorId, number>>>;
  readonly probes: readonly FunProbeReport[];
  readonly pool: readonly GeneratedFunCandidate[];
}

export interface RunFunGeneratorsInput {
  readonly context: FunGeneratorContext;
  readonly generators: readonly FunCandidateGenerator[];
  readonly provider: RouteCandidateProvider;
  readonly budget: FunGeneratorBudget;
  readonly allocation: FunGeneratorAllocation;
  readonly verify: FunCandidateVerifier;
  readonly signal: AbortSignal;
  readonly duplicateSimilarityThreshold: number;
  /** Stop at the first probe, in order, whose route is good: do not wait for the ones after it. */
  readonly firstOnly?: boolean;
  readonly now?: () => number;
}

/**
 * Reads the measured facts a generated route is compared with. Unknown stays
 * `null`; the keys are the ones engine road evidence writes.
 */
export function funRouteMeasurement(route: {
  readonly fingerprint: string;
  readonly durationSeconds: number;
  readonly distanceMeters: number;
  readonly evidence: RouteEvidence;
}): FunRouteMeasurement {
  let bendShare: number | null = null;
  let curvatureUnit: number | null = null;
  let longestBendRunMeters: number | null = null;
  const curvature = route.evidence["curvature"];
  if (curvature !== undefined && isUsableEvidence(curvature) && typeof curvature.value === "object" && curvature.value !== null) {
    const value = curvature.value as Record<string, unknown>;
    const curvy = value["curvyMeters"];
    const total = value["totalMeters"];
    const unit = value["unit"];
    const longest = value["longestRunMeters"];
    if (typeof curvy === "number" && typeof total === "number" && Number.isFinite(curvy) && total > 0) {
      bendShare = clamp01(curvy / total);
    }
    if (typeof unit === "number" && Number.isFinite(unit)) curvatureUnit = clamp01(unit);
    if (typeof longest === "number" && Number.isFinite(longest) && longest >= 0) longestBendRunMeters = longest;
  }
  let backroadShare: number | null = null;
  const roadClass = route.evidence["roadClassMix"];
  if (roadClass !== undefined && isUsableEvidence(roadClass) && typeof roadClass.value === "number" && Number.isFinite(roadClass.value)) {
    backroadShare = clamp01(roadClass.value);
  }
  return {
    fingerprint: route.fingerprint,
    durationSeconds: route.durationSeconds,
    distanceMeters: route.distanceMeters,
    bendShare,
    curvatureUnit,
    backroadShare,
    longestBendRunMeters,
  };
}

export const ATLAS_GENERATOR_IDS = ["gravel-prize", "backroad-stitch"] as const;
export type AtlasGeneratorId = (typeof ATLAS_GENERATOR_IDS)[number];

const MAX_ATLAS_CORRIDORS = 12;
const MAX_ATLAS_PROPOSALS = 2;
/** Router calls one tour search may spend on finding a tour that fits. */
const MAX_CALLS_PER_LOOP_SEARCH = 4;
/** How many repeat asks get gravel roads of their own before the search has nothing near left. */
const MAX_TOUR_REPEATS = 4;
const MAX_CORRIDERS_PER_SEQUENCE = 3;
const MAX_SPAN_ANCHORS = 8;
const MAX_SPAN_CORRIDOR_POINTS = 256;
const MIN_CORRIDOR_ADHERENCE = 0.5;
const MIN_LEGAL_CONFIDENCE = 0.65;
const MAX_DETOUR_FACTOR = 1.35;
const CONNECTOR_STRETCH = 1.5;
const DEFAULT_SPEED_METERS_PER_SECOND = 15;
/** Dirt is ridden slowly; the profile caps gravel near 45 km/h and real riding is slower. */
const DIRT_SPEED_METERS_PER_SECOND = 8;
/** Plan to use at most this share of the time cap: the estimate is straight-line. */
const ESTIMATE_SAFETY = 1;
/** Attempts a probe may spend: the full sequence, then one without its weakest corridor. */
const MAX_ATTEMPTS_PER_PROBE = 2;
/** A corridor is a reasonable detour only when both ends are this near the fastest route. */
const MAX_APPROACH_METERS = 8_000;
const MAX_LOOP_APPROACH_METERS = 10_000;
const MAX_FITS = 24;
const DIRT_SURFACES = new Set([
  "gravel",
  "fine_gravel",
  "compacted",
  "dirt",
  "ground",
  "unpaved",
  "earth",
]);

interface SelectedSequence {
  readonly corridors: readonly GravelAtlasCorridor[];
  readonly estimatedSeconds: number;
  readonly connectorMeters: number;
  readonly prize: number;
  readonly key: string;
  /** Estimated extra seconds per corridor over the fastest route (point-to-point only). */
  readonly detourSeconds?: readonly number[];
  /** The fastest route's seconds, the base those detours add to. */
  readonly baseSeconds?: number;
}

interface AtlasPlan {
  /**
   * Ranked alternatives, best first. A probe tries the first and, if it
   * overruns the time cap, learns how badly its estimate was off and tries the
   * best alternative that would still fit at that error.
   */
  readonly alternatives: readonly SelectedSequence[];
  readonly attempts: number;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function validCoordinate(point: Coordinate | undefined): point is Coordinate {
  return point !== undefined && Number.isFinite(point.lon) && Number.isFinite(point.lat);
}

function validLine(line: readonly Coordinate[]): boolean {
  return line.length >= 2 && line.every((point) => validCoordinate(point));
}

function copy(point: Coordinate): Coordinate {
  return { lon: point.lon, lat: point.lat };
}

function sampleLine(line: readonly Coordinate[], maximum: number): readonly Coordinate[] {
  if (line.length <= maximum) return line.map(copy);
  const points: Coordinate[] = [];
  for (let slot = 0; slot < maximum; slot += 1) {
    const index = Math.round((slot * (line.length - 1)) / (maximum - 1));
    const point = line[index];
    if (point !== undefined && (points.at(-1)?.lon !== point.lon || points.at(-1)?.lat !== point.lat)) {
      points.push(copy(point));
    }
  }
  return points;
}

function corridorAnchors(line: readonly Coordinate[]): readonly Coordinate[] {
  return sampleLine(line, MAX_SPAN_ANCHORS);
}

function sourceScore(corridor: GravelAtlasCorridor, kind: AtlasGeneratorId): number {
  const length = Math.max(1, corridor.lengthMeters);
  const legal = clamp01(corridor.legalConfidence);
  const quality = clamp01(corridor.quality);
  const franco = corridor.francoScore <= 1
    ? clamp01(corridor.francoScore)
    : clamp01(corridor.francoScore / 1_000);
  const bend = clamp01(corridor.bendShare);
  if (kind === "gravel-prize") {
    const continuity = clamp01(corridor.longestDirtRunMeters / length);
    return quality * legal * length * (0.5 + franco) * (0.7 + bend) * (0.6 + continuity);
  }
  return quality * legal * length * (0.5 + franco) * (0.7 + bend);
}

function requestHasAuthoredGeometry(request: ProviderRouteRequest): boolean {
  return (
    request.stops.length > 0 ||
    request.shaping.length > 0 ||
    request.sketch !== undefined ||
    (request.roadSpans?.length ?? 0) > 0
  );
}

function dirtMode(request: ProviderRouteRequest): boolean {
  return request.options.surfacePreference === "dirt-preferred" ||
    request.options.bike?.category === "dual-sport" || loopDirtTarget(request) > 0;
}

function roughTrackAllowed(request: ProviderRouteRequest): boolean {
  return request.options.bike?.category === "dual-sport" &&
    request.options.bike.roughTracks === "allow";
}

function gradeFromKey(key: string): number | null {
  const match = /(?:grade)?([1-5])$/i.exec(key.trim());
  return match === null ? null : Number(match[1]);
}

function corridorAllowed(
  corridor: GravelAtlasCorridor,
  request: ProviderRouteRequest,
  kind: AtlasGeneratorId,
): boolean {
  if (!validLine(corridor.geometry)) return false;
  if (!(corridor.lengthMeters > 0) || corridor.legalConfidence < MIN_LEGAL_CONFIDENCE) return false;
  if (!corridor.access.legal || corridor.access.sandShare > 0) return false;
  if (corridor.seasonal.closed || corridor.seasonal.seasonalClosed) return false;
  // A dead end means riding the corridor and turning round: not a way through.
  if (corridor.entryLinks === 0 || corridor.exitLinks === 0) return false;
  // The router could not ride it at about its own length: never route toward it.
  if (corridor.routable === false) return false;
  if (kind === "gravel-prize" && corridor.kind !== "dirt") return false;
  if (kind === "backroad-stitch" && corridor.kind !== "backroad") return false;
  if (kind === "gravel-prize" && !dirtMode(request)) return false;
  if (kind === "backroad-stitch" && request.options.roadCharacter !== "curvy" && request.options.roadCharacter !== "backroads") return false;

  const maxGrade = corridor.maxTrackGrade ?? 0;
  if (maxGrade >= 5) return false;
  if (maxGrade >= 3 && !roughTrackAllowed(request)) return false;
  if (Object.entries(corridor.gradeMix).some(([key, meters]) => {
    const grade = gradeFromKey(key);
    return meters > 0 && grade !== null && grade >= 3 && !roughTrackAllowed(request);
  })) return false;
  if (Object.entries(corridor.gradeMix).some(([key, meters]) => {
    const grade = gradeFromKey(key);
    return meters > 0 && grade === 5;
  })) return false;
  if (request.options.bike?.roughTracks === "avoid" && maxGrade >= 3) return false;
  if (request.options.bike?.category === "street" || request.options.bike?.category === "touring") {
    if (maxGrade >= 3) return false;
  }
  return true;
}

function fastestProductionSeconds(context: FunGeneratorContext): number | null {
  const durations = context.production
    .map((route) => route.measurement.durationSeconds)
    .filter((duration) => Number.isFinite(duration) && duration > 0);
  if (durations.length === 0) return null;
  return Math.min(...durations);
}

function speedProxy(context: FunGeneratorContext): number {
  const routes = context.production.filter((route) =>
    route.measurement.durationSeconds > 0 && route.measurement.distanceMeters > 0,
  );
  if (routes.length === 0) return context.paceMetersPerSecond ?? DEFAULT_SPEED_METERS_PER_SECOND;
  const speed = Math.min(...routes.map((route) => route.measurement.distanceMeters / route.measurement.durationSeconds));
  return Math.max(8, Math.min(30, speed));
}

function reversed(corridor: GravelAtlasCorridor): GravelAtlasCorridor {
  return { ...corridor, geometry: [...corridor.geometry].reverse() };
}

/** Straight-line connector metres through the corridors, in order, ending at the finish. */
function connectorMeters(
  request: ProviderRouteRequest,
  corridors: readonly GravelAtlasCorridor[],
): number {
  let total = 0;
  let from = request.origin;
  for (const corridor of corridors) {
    const first = corridor.geometry[0];
    const last = corridor.geometry.at(-1);
    if (!validCoordinate(first) || !validCoordinate(last)) return Number.POSITIVE_INFINITY;
    total += haversine(from, first);
    from = last;
  }
  total += haversine(from, request.destination);
  return total;
}

/**
 * Estimated seconds for origin, corridors in order, finish. Connectors are
 * stretched (roads are not straight) and dirt is ridden slower than the
 * connectors, so the estimate errs long rather than short.
 */
function estimateSeconds(
  request: ProviderRouteRequest,
  corridors: readonly GravelAtlasCorridor[],
  speed: number,
): number {
  const dirtSpeed = Math.min(speed, DIRT_SPEED_METERS_PER_SECOND);
  const corridorSeconds = corridors.reduce(
    (sum, corridor) => sum + corridor.lengthMeters / (corridor.kind === "dirt" ? dirtSpeed : speed),
    0,
  );
  return (connectorMeters(request, corridors) * CONNECTOR_STRETCH) / speed + corridorSeconds;
}

/** The orientation of a reversible corridor that costs the least connector distance. */
function cheaperOrientation(
  corridor: GravelAtlasCorridor,
  request: ProviderRouteRequest,
): GravelAtlasCorridor {
  if (!corridor.reversible) return corridor;
  const flipped = reversed(corridor);
  return connectorMeters(request, [flipped]) < connectorMeters(request, [corridor]) ? flipped : corridor;
}

function sequenceKey(corridors: readonly GravelAtlasCorridor[]): string {
  return corridors.map((corridor) => corridor.id).join(">");
}

/** The fastest production route, as the spine every detour is measured against. */
interface Spine {
  readonly points: readonly Coordinate[];
  readonly cumulative: readonly number[];
  readonly index: RouteIndex;
  readonly seconds: number;
}

function spineOf(context: FunGeneratorContext): Spine | null {
  let best: ProductionRouteLike | null = null;
  for (const route of context.production) {
    if (route.geometry.length < 2 || !(route.measurement.durationSeconds > 0)) continue;
    if (best === null || route.measurement.durationSeconds < best.measurement.durationSeconds) best = route;
  }
  if (best === null) return null;
  const cumulative: number[] = [0];
  for (let at = 1; at < best.geometry.length; at += 1) {
    cumulative.push(cumulative[at - 1]! + haversine(best.geometry[at - 1]!, best.geometry[at]!));
  }
  return { points: best.geometry, cumulative, index: indexRoute(best.geometry, MAX_LOOP_APPROACH_METERS), seconds: best.measurement.durationSeconds };
}

type ProductionRouteLike = FunGeneratorContext["production"][number];

function nearestVertex(spine: Spine, point: Coordinate): number {
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let at = 0; at < spine.points.length; at += 1) {
    const distance = haversine(spine.points[at]!, point);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = at;
    }
  }
  return best;
}

interface SpineFit {
  /** Oriented along the direction of travel. */
  readonly corridor: GravelAtlasCorridor;
  readonly entryIndex: number;
  readonly exitIndex: number;
  readonly detourSeconds: number;
}

/**
 * How a corridor fits as a detour from the fastest route: both ends near it,
 * entered before it is left. The detour is the approach out and back at
 * connector speed plus the corridor at dirt speed, less the stretch of the
 * fastest route it replaces. Measured against a real route, so rivers and
 * ridges the straight line ignores are mostly priced in.
 */
function fitToSpine(corridor: GravelAtlasCorridor, spine: Spine, speed: number, maxApproach: number): SpineFit | null {
  const first = corridor.geometry[0];
  const last = corridor.geometry.at(-1);
  if (!validCoordinate(first) || !validCoordinate(last)) return null;
  if (spine.index.probe(first) > maxApproach || spine.index.probe(last) > maxApproach) return null;
  let oriented = corridor;
  let entry = nearestVertex(spine, first);
  let exit = nearestVertex(spine, last);
  if (exit < entry) {
    if (!corridor.reversible) return null;
    oriented = reversed(corridor);
    [entry, exit] = [exit, entry];
  }
  const approach = spine.index.probe(first) + spine.index.probe(last);
  const saved = spine.cumulative[exit]! - spine.cumulative[entry]!;
  const dirtSpeed = Math.min(speed, DIRT_SPEED_METERS_PER_SECOND);
  const corridorSeconds = corridor.lengthMeters / (corridor.kind === "dirt" ? dirtSpeed : speed);
  const detour = (approach * CONNECTOR_STRETCH) / speed + corridorSeconds - saved / speed;
  return { corridor: oriented, entryIndex: entry, exitIndex: exit, detourSeconds: Math.max(0, detour) };
}

/** Allowed corridors that fit the fastest route within the detour budget, best prize first. */
function selectAlongSpine(
  corridors: readonly GravelAtlasCorridor[],
  request: ProviderRouteRequest,
  context: FunGeneratorContext,
  kind: AtlasGeneratorId,
): readonly SpineFit[] {
  const spine = spineOf(context);
  if (spine === null) return [];
  const speed = speedProxy(context);
  const extraBudget = spine.seconds * (MAX_DETOUR_FACTOR - 1) * ESTIMATE_SAFETY;
  return corridors
    .filter((corridor) => corridorAllowed(corridor, request, kind))
    .flatMap((corridor) => {
      const fit = fitToSpine(corridor, spine, speed, MAX_APPROACH_METERS);
      return fit === null || fit.detourSeconds > extraBudget ? [] : [fit];
    })
    .sort((left, right) =>
      sourceScore(right.corridor, kind) - sourceScore(left.corridor, kind) ||
      left.detourSeconds - right.detourSeconds ||
      left.corridor.id.localeCompare(right.corridor.id),
    )
    .slice(0, MAX_FITS);
}

/**
 * Every corridor set along the fastest route, best prize first: increasing position, no
 * overlap, total detour inside the budget. Small enough to enumerate.
 */
function sequencesAlongSpine(
  fits: readonly SpineFit[],
  context: FunGeneratorContext,
  kind: AtlasGeneratorId,
): readonly SelectedSequence[] {
  const spine = spineOf(context);
  if (spine === null) return [];
  const budget = spine.seconds * (MAX_DETOUR_FACTOR - 1) * ESTIMATE_SAFETY;
  const ordered = [...fits].sort((left, right) => left.entryIndex - right.entryIndex || left.exitIndex - right.exitIndex);
  const found: SelectedSequence[] = [];
  const extend = (chosen: readonly SpineFit[], from: number): void => {
    if (chosen.length > 0) {
      const detour = chosen.reduce((sum, fit) => sum + fit.detourSeconds, 0);
      const corridors = chosen.map((fit) => fit.corridor);
      found.push({
        corridors,
        estimatedSeconds: spine.seconds + detour,
        connectorMeters: 0,
        prize: sequencePrize(corridors, kind),
        key: sequenceKey(corridors),
        detourSeconds: chosen.map((fit) => fit.detourSeconds),
        baseSeconds: spine.seconds,
      });
    }
    if (chosen.length >= MAX_CORRIDERS_PER_SEQUENCE) return;
    for (let at = from; at < ordered.length; at += 1) {
      const fit = ordered[at]!;
      const previous = chosen.at(-1);
      if (previous !== undefined && fit.entryIndex < previous.exitIndex) continue;
      const detour = chosen.reduce((sum, item) => sum + item.detourSeconds, 0) + fit.detourSeconds;
      if (detour > budget) continue;
      extend([...chosen, fit], at + 1);
    }
  };
  extend([], 0);
  return found.sort(
    (left, right) => right.prize - left.prize || left.estimatedSeconds - right.estimatedSeconds || left.key.localeCompare(right.key),
  );
}

function selectReachable(
  corridors: readonly GravelAtlasCorridor[],
  request: ProviderRouteRequest,
  context: FunGeneratorContext,
  kind: AtlasGeneratorId,
): readonly GravelAtlasCorridor[] {
  const fastest = fastestProductionSeconds(context);
  const speed = speedProxy(context);
  const loop = request.discovery !== undefined;
  const upperSeconds = loop
    ? Math.max(60, (request.discovery!.targetMinutes + request.discovery!.toleranceMinutes) * 60)
    : fastest === null ? null : fastest * MAX_DETOUR_FACTOR;
  if (upperSeconds === null) return [];
  return corridors
    .filter((corridor) => corridorAllowed(corridor, request, kind))
    .map((corridor) => cheaperOrientation(corridor, request))
    .map((corridor) => ({ corridor, seconds: estimateSeconds(request, [corridor], speed) }))
    .filter(({ seconds }) => seconds <= upperSeconds * ESTIMATE_SAFETY + 1e-6)
    .sort((left, right) =>
      sourceScore(right.corridor, kind) - sourceScore(left.corridor, kind) ||
      left.seconds - right.seconds ||
      left.corridor.id.localeCompare(right.corridor.id),
    )
    .slice(0, MAX_ATLAS_CORRIDORS)
    .map(({ corridor }) => corridor);
}

function sequencePrize(corridors: readonly GravelAtlasCorridor[], kind: AtlasGeneratorId): number {
  return corridors.reduce((sum, corridor) => sum + sourceScore(corridor, kind), 0);
}

function sequenceCandidates(
  corridors: readonly GravelAtlasCorridor[],
  request: ProviderRouteRequest,
  context: FunGeneratorContext,
  kind: AtlasGeneratorId,
): readonly SelectedSequence[] {
  const fastest = fastestProductionSeconds(context);
  const speed = speedProxy(context);
  const loop = request.discovery !== undefined;
  const upperSeconds = loop
    ? Math.max(60, (request.discovery!.targetMinutes + request.discovery!.toleranceMinutes) * 60)
    : fastest === null ? null : fastest * MAX_DETOUR_FACTOR;
  if (upperSeconds === null) return [];

  if (loop) {
    const prizes: CorridorPrize[] = corridors.map((corridor) => ({
      id: corridor.id,
      entry: corridor.geometry[0]!,
      exit: corridor.geometry.at(-1)!,
      traversalSeconds: corridor.lengthMeters / (corridor.kind === "dirt" ? Math.min(speed, DIRT_SPEED_METERS_PER_SECOND) : speed),
      utility: clamp01(sourceScore(corridor, kind) / Math.max(corridor.lengthMeters, 1)),
      groupId: corridor.id,
    }));
    const found = searchCorridorPrizeLoops({
      origin: request.origin,
      budgetSeconds: upperSeconds,
      prizes,
      estimateConnectorSeconds: (from, to) => haversine(from, to) * CONNECTOR_STRETCH / speed,
      options: { maxPrizes: MAX_CORRIDERS_PER_SEQUENCE, maxResults: MAX_ATLAS_PROPOSALS, minimumPrizeUtility: 0, maxConnectorShare: 0.75 },
    });
    const byId = new Map(corridors.map((corridor) => [corridor.id, corridor]));
    return found
      .map((result): SelectedSequence | null => {
        const chosen = result.prizeIds.flatMap((id) => {
          const corridor = byId.get(id);
          return corridor === undefined ? [] : [corridor];
        });
        if (chosen.length === 0) return null;
        return {
          corridors: chosen,
          estimatedSeconds: result.estimatedSeconds,
          connectorMeters: result.connectorSeconds * speed,
          prize: sequencePrize(chosen, kind),
          key: sequenceKey(chosen),
        };
      })
      .filter((sequence): sequence is SelectedSequence => sequence !== null);
  }

  type BeamState = { corridors: readonly GravelAtlasCorridor[]; estimatedSeconds: number };
  let beam: BeamState[] = [{ corridors: [], estimatedSeconds: 0 }];
  const completed: SelectedSequence[] = [];
  for (let depth = 0; depth < MAX_CORRIDERS_PER_SEQUENCE; depth += 1) {
    const next: BeamState[] = [];
    for (const state of beam) {
      for (const corridor of corridors) {
        if (state.corridors.some((item) => item.id === corridor.id)) continue;
        const withCorridor = [...state.corridors, corridor];
        const seconds = estimateSeconds(request, withCorridor, speed);
        if (seconds > upperSeconds * ESTIMATE_SAFETY + 1e-6) continue;
        next.push({ corridors: withCorridor, estimatedSeconds: seconds });
      }
    }
    next.sort((left, right) => {
      const leftScore = sequencePrize(left.corridors, kind) - left.estimatedSeconds * 0.01;
      const rightScore = sequencePrize(right.corridors, kind) - right.estimatedSeconds * 0.01;
      return rightScore - leftScore || left.estimatedSeconds - right.estimatedSeconds || sequenceKey(left.corridors).localeCompare(sequenceKey(right.corridors));
    });
    beam = next.slice(0, MAX_ATLAS_CORRIDORS);
    for (const state of beam) {
      if (state.corridors.length === 0) continue;
      completed.push({
        corridors: state.corridors,
        estimatedSeconds: state.estimatedSeconds,
        connectorMeters: connectorMeters(request, state.corridors),
        prize: sequencePrize(state.corridors, kind),
        key: sequenceKey(state.corridors),
      });
    }
  }
  const ranked = completed.sort(
    (left, right) => right.prize - left.prize || left.estimatedSeconds - right.estimatedSeconds || left.key.localeCompare(right.key),
  );
  // Distinct proposals use disjoint corridors, so a second probe is a real
  // alternative rather than the first one plus a tail.
  const chosen: SelectedSequence[] = [];
  const used = new Set<string>();
  for (const sequence of ranked) {
    if (sequence.corridors.some((corridor) => used.has(corridor.id))) continue;
    chosen.push(sequence);
    for (const corridor of sequence.corridors) used.add(corridor.id);
    if (chosen.length >= MAX_ATLAS_PROPOSALS) break;
  }
  return chosen;
}

/** The sequence without its weakest corridor: the cheaper second attempt. */
function narrowed(sequence: SelectedSequence, request: ProviderRouteRequest, speed: number, kind: AtlasGeneratorId): SelectedSequence | null {
  if (sequence.corridors.length < 2) return null;
  const weakest = [...sequence.corridors].sort((left, right) => sourceScore(left, kind) - sourceScore(right, kind))[0]!;
  const rest = sequence.corridors.filter((corridor) => corridor.id !== weakest.id);
  const keep = sequence.corridors.map((corridor) => corridor.id !== weakest.id);
  const detours = sequence.detourSeconds?.filter((_, at) => keep[at] === true);
  return {
    corridors: rest,
    ...(detours === undefined || sequence.baseSeconds === undefined ? {} : { detourSeconds: detours, baseSeconds: sequence.baseSeconds }),
    estimatedSeconds: detours === undefined || sequence.baseSeconds === undefined
      ? estimateSeconds(request, rest, speed)
      : sequence.baseSeconds + detours.reduce((sum, value) => sum + value, 0),
    connectorMeters: connectorMeters(request, rest),
    prize: sequencePrize(rest, kind),
    key: sequenceKey(rest),
  };
}

function spansForSequence(corridors: readonly GravelAtlasCorridor[]): readonly ProviderRoadSpan[] {
  return corridors.map((corridor) => ({
    id: `atlas:${corridor.id}`,
    mode: "must",
    direction: "forward",
    anchors: corridorAnchors(corridor.geometry),
    corridor: sampleLine(corridor.geometry, MAX_SPAN_CORRIDOR_POINTS),
    corridorToleranceMeters: 80,
    looseEnds: true,
  }));
}

function requestForSequence(
  request: ProviderRouteRequest,
  sequence: SelectedSequence,
): ProviderRouteRequest {
  const isLoop = request.discovery !== undefined;
  const withoutDiscovery = { ...request };
  delete (withoutDiscovery as { discovery?: unknown }).discovery;
  return {
    ...withoutDiscovery,
    destination: isLoop ? request.origin : request.destination,
    roadSpans: spansForSequence(sequence.corridors),
    options: { ...request.options, includeAlternatives: false },
  };
}

function corridorAdherence(route: readonly Coordinate[], corridors: readonly GravelAtlasCorridor[]): number | null {
  if (route.length < 2) return null;
  const index = indexRoute(route);
  let ridden = 0;
  let total = 0;
  for (const corridor of corridors) {
    const overlap = lineOverlap(index, corridor.geometry, 50);
    ridden += overlap.riddenMeters;
    total += overlap.lineMeters;
  }
  return total > 0 ? clamp01(ridden / total) : null;
}

/** Gravel and dirt share of a route's measured road surfaces; null when unknown or sandy. */
export function observedUnpavedShare(candidate: ProviderCandidate): number | null {
  const summary = candidate.roadSummary;
  if (summary === undefined || !(summary.totalMeters > 0)) return null;
  const keys = Object.entries(summary.surfaceByRoadClassMeters);
  if (keys.length === 0) return null;
  const sand = keys.some(([key, meters]) => key.split("|")[0]?.toLowerCase() === "sand" && meters > 0);
  if (sand) return null;
  const missing = keys.reduce((sum, [key, meters]) => sum + (key.split("|")[0]?.toLowerCase() === "missing" ? meters : 0), 0);
  const known = summary.totalMeters - missing;
  if (!(known > 0)) return null;
  const unpaved = keys.reduce((sum, [key, meters]) => {
    const surface = key.split("|")[0]?.toLowerCase() ?? "";
    return sum + (DIRT_SURFACES.has(surface) ? meters : 0);
  }, 0);
  return clamp01(unpaved / summary.totalMeters);
}

function knownUnsafeRoad(candidate: ProviderCandidate): boolean {
  return candidate.roadSummary?.roadRuns?.some((run) =>
    run.carAccess === false ||
    run.roadAccess?.toLowerCase() === "private" ||
    run.surface.toLowerCase() === "sand",
  ) ?? false;
}

function withMetadata(
  generatorId: AtlasGeneratorId,
  candidate: ProviderCandidate,
  sequence: SelectedSequence,
  observed: number,
  fastestSeconds: number | null,
): ProviderCandidate {
  return {
    ...candidate,
    providerMetadata: {
      ...candidate.providerMetadata,
      atlasGenerator: generatorId,
      atlasCorridorIds: JSON.stringify(sequence.corridors.map((corridor) => corridor.id)),
      observedUnpavedShare: observed,
      ...(fastestSeconds === null
        ? {}
        : { addedMinutes: Number(((candidate.durationSeconds - fastestSeconds) / 60).toFixed(2)) }),
      atlasEstimatedSeconds: Math.round(sequence.estimatedSeconds),
    },
  };
}

/**
 * Atlas roads the router could only ride as an out-and-back (a gate or a
 * missing link the atlas does not know about). They stay that way, so the
 * server remembers them across plans, for a day, and later tours leave them
 * out. Bounded; the oldest are forgotten first.
 */
const SPUR_ROADS = new Map<string, number>();
const SPUR_ROADS_LIMIT = 4_096;
const SPUR_ROAD_MEMORY_MS = 24 * 60 * 60 * 1000;
function rememberSpurRoad(id: string, now = Date.now()): void {
  SPUR_ROADS.delete(id);
  SPUR_ROADS.set(id, now);
  if (SPUR_ROADS.size > SPUR_ROADS_LIMIT) SPUR_ROADS.delete(SPUR_ROADS.keys().next().value as string);
}
function knownSpurRoad(id: string, now = Date.now()): boolean {
  const at = SPUR_ROADS.get(id);
  if (at === undefined) return false;
  if (now - at <= SPUR_ROAD_MEMORY_MS) return true;
  SPUR_ROADS.delete(id);
  return false;
}
/** Test seam: forget every remembered out-and-back road. */
export function forgetSpurRoads(): void {
  SPUR_ROADS.clear();
}

/** The point `meters` along a line (clamped to its ends). */
function pointAlong(line: readonly Coordinate[], meters: number): Coordinate {
  let walked = 0;
  for (let index = 1; index < line.length; index += 1) {
    const a = line[index - 1]!, b = line[index]!;
    const step = haversine(a, b);
    if (walked + step >= meters && step > 0) {
      const t = (meters - walked) / step;
      return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
    }
    walked += step;
  }
  return line.at(-1)!;
}

/**
 * True when one of the route's out-and-back stretches runs on this atlas road:
 * the turnaround and the stretch halfway back both lie on it. A turnaround on
 * a nearby connector or parallel road does not count against the road.
 */
function retracesCorridor(route: readonly Coordinate[], spurs: readonly DeadEndSpur[], corridor: GravelAtlasCorridor): boolean {
  return spurs.some(spur =>
    distanceToLineMeters(spur.turnaround, corridor.geometry) <= 60 &&
    distanceToLineMeters(pointAlong(route, spur.turnaroundMeters - spur.oneWayMeters / 2), corridor.geometry) <= 60);
}

/** Why an attempt failed in a way a narrower sequence might fix. */
const RETRYABLE_NOTES = new Set(["time-cap", "low-adherence", "no-path"]);

function evaluateAnswer(
  id: AtlasGeneratorId,
  answer: ProviderCandidate | null,
  sequence: SelectedSequence,
  fastestSeconds: number | null,
  request: ProviderRouteRequest,
): FunProbeExecution {
  if (answer === null) return { candidate: null, adherence: null, note: "no-path" };
  if (knownUnsafeRoad(answer)) return { candidate: null, adherence: null, note: "unsafe-road" };
  const observed = observedUnpavedShare(answer);
  if (observed === null) {
    const hasSand = Object.keys(answer.roadSummary?.surfaceByRoadClassMeters ?? {}).some((key) => key.startsWith("sand|"));
    return { candidate: null, adherence: null, note: hasSand ? "sand-route" : "missing-unpaved-evidence" };
  }
  const adherence = corridorAdherence(answer.geometry, sequence.corridors);
  if (adherence === null || adherence < MIN_CORRIDOR_ADHERENCE) {
    return { candidate: null, adherence, note: "low-adherence" };
  }
  if (request.discovery !== undefined) {
    const maximum = (request.discovery.targetMinutes + request.discovery.toleranceMinutes) * 60;
    const minimum = Math.max(0, request.discovery.targetMinutes - request.discovery.toleranceMinutes) * 60;
    if (answer.durationSeconds > maximum + 1e-6) return { candidate: null, adherence, note: "time-cap" };
    if (answer.durationSeconds + 1e-6 < minimum) return { candidate: null, adherence, note: "loop-shortfall" };
  } else if (fastestSeconds === null || answer.durationSeconds > fastestSeconds * MAX_DETOUR_FACTOR + 1e-6) {
    return { candidate: null, adherence, note: "time-cap" };
  }
  return { candidate: withMetadata(id, answer, sequence, observed, fastestSeconds), adherence, note: "ok" };
}

function makeProbe(
  id: AtlasGeneratorId,
  plan: AtlasPlan,
  fastestSeconds: number | null,
  request: ProviderRouteRequest,
): FunProbe {
  const widest = plan.alternatives[0]!;
  return {
    id: `${id}:${widest.key}`,
    generator: id,
    maxProviderCalls: plan.attempts,
    sourceIds: widest.corridors.flatMap((corridor) => corridor.sourceIds.length > 0 ? corridor.sourceIds : [corridor.id]),
    forecast: {
      curvatureUnit: clamp01(widest.corridors.reduce((sum, corridor) => sum + corridor.francoScore, 0) / Math.max(widest.corridors.length, 1)),
      addedSeconds: fastestSeconds === null ? null : Math.max(0, widest.estimatedSeconds - fastestSeconds),
    },
    async execute(call) {
      let last: FunProbeExecution = { candidate: null, adherence: null, note: "no-path" };
      let sequence: SelectedSequence | undefined = widest;
      const tried = new Set<string>();
      const banned = new Set<string>();
      const usesBanned = (candidate: SelectedSequence): boolean => candidate.corridors.some(corridor => banned.has(corridor.id));
      let errorFactor = 1;
      for (let attempt = 0; attempt < plan.attempts && sequence !== undefined; attempt += 1) {
        tried.add(sequence.key);
        const answer = await call(requestForSequence(request, sequence));
        last = {
          ...evaluateAnswer(id, answer, sequence, fastestSeconds, request),
          sourceIds: sequence.corridors.flatMap(corridor => corridor.sourceIds.length > 0 ? corridor.sourceIds : [corridor.id]),
        };
        if (last.candidate !== null && answer !== null && deadEndSpurRuleApplies(request)) {
          // The planner refuses a ride that goes down a dead-end road and back.
          // Drop the atlas roads that end at the turnaround and try the
          // next-best tour without them, instead of spending the probe on it.
          const spurs = deadEndSpursOf(answer.geometry);
          if (spurs.length > 0) {
            for (const corridor of sequence.corridors) if (retracesCorridor(answer.geometry, spurs, corridor)) { banned.add(corridor.id); rememberSpurRoad(corridor.id); }
            last = { candidate: null, adherence: last.adherence, note: "dead-end-spur", ...(last.sourceIds === undefined ? {} : { sourceIds: last.sourceIds }) };
            const previousEstimate: number = sequence.estimatedSeconds;
            const far = (candidate: SelectedSequence): number => Number(Math.abs(candidate.estimatedSeconds - previousEstimate) > previousEstimate * 0.25);
            sequence = plan.alternatives
              .filter(candidate => !tried.has(candidate.key) && !usesBanned(candidate))
              // Next-best tour of about the same length: its time was right.
              .sort((a, b) => far(a) - far(b) || b.prize - a.prize)[0];
            continue;
          }
        }
        if (last.candidate !== null) return last;
        if (id === "gravel-prize" && loopDirtTarget(request) > 0 && request.discovery !== undefined && (last.note === "time-cap" || last.note === "loop-shortfall") && answer !== null) {
          const wantedEstimate: number = sequence.estimatedSeconds * request.discovery.targetMinutes * 60 / answer.durationSeconds;
          const longer = last.note === "loop-shortfall";
          const previousEstimate: number = sequence.estimatedSeconds;
          const untried = plan.alternatives.filter(candidate => !tried.has(candidate.key) && !usesBanned(candidate));
          const directed: SelectedSequence[] = untried.filter(candidate => longer ? candidate.estimatedSeconds > previousEstimate : candidate.estimatedSeconds < previousEstimate);
          // Estimates miss river crossings and useful dirt on connectors. If
          // no larger/smaller tour remains, explore the nearest untried one.
          sequence = (directed.length > 0 ? directed : untried)
            .sort((a, b) => Math.abs(a.estimatedSeconds - wantedEstimate) - Math.abs(b.estimatedSeconds - wantedEstimate) || b.prize - a.prize)[0];
          continue;
        }
        if (!RETRYABLE_NOTES.has(last.note)) return last;
        // How far past its estimate did the router put this sequence? Plan the
        // next attempt as if the same error applies to its estimate too.
        const base: number | undefined = sequence.baseSeconds;
        if (last.note === "time-cap" && answer !== null && base !== undefined) {
          const estimated = Math.max(60, sequence.estimatedSeconds - base);
          errorFactor = Math.max(errorFactor, Math.min(6, (answer.durationSeconds - base) / estimated));
        }
        const cap: number = (base ?? fastestSeconds ?? 0) * MAX_DETOUR_FACTOR * 0.97;
        sequence = plan.alternatives.find((candidate) => {
          if (tried.has(candidate.key) || usesBanned(candidate)) return false;
          if (candidate.baseSeconds === undefined) return true;
          return candidate.baseSeconds + (candidate.estimatedSeconds - candidate.baseSeconds) * errorFactor <= cap;
        });
      }
      return last;
    },
  };
}

function buildPlans(
  id: AtlasGeneratorId,
  context: FunGeneratorContext,
  corridors: readonly GravelAtlasCorridor[],
  loopCalls: number,
): readonly AtlasPlan[] {
  if (requestHasAuthoredGeometry(context.request)) return [];
  const fastest = fastestProductionSeconds(context);
  if (fastest === null && context.request.discovery === undefined) return [];
  const speed = speedProxy(context);
  if (context.request.discovery !== undefined && id === "gravel-prize" && loopDirtTarget(context.request) > 0) {
    const allowed = corridors.filter(c => corridorAllowed(c, context.request, id) && !knownSpurRoad(c.id));
    let alternatives = atlasDirtLoopSequences(context.request, allowed, speed);
    // "Try another loop": leave out the gravel roads the asks before this one
    // led with. Where those are all there is, at least string them differently.
    const used = new Set<string>();
    for (let repeat = 0; repeat < Math.min(context.request.discovery.variation ?? 0, MAX_TOUR_REPEATS) && alternatives.length > 0; repeat += 1) {
      const led = new Set(alternatives[0]!.corridors.map(corridor => corridor.id));
      for (const id of led) used.add(id);
      const fresh = atlasDirtLoopSequences(context.request, allowed.filter(corridor => !used.has(corridor.id)), speed);
      alternatives = fresh.length > 0 ? fresh : alternatives.filter(tour => tour.corridors.length !== led.size || tour.corridors.some(corridor => !led.has(corridor.id)));
    }
    if (alternatives.length === 0) return [];
    // Calls for a second search: it goes for the best tour that shares no road with the first.
    const others = loopCalls <= MAX_CALLS_PER_LOOP_SEARCH ? [] : alternatives.filter(tour => !tour.corridors.some(c => alternatives[0]!.corridors.some(first => first.id === c.id)));
    return [alternatives, others].filter(tours => tours.length > 0).map(tours => ({ alternatives: tours, attempts: Math.min(loopCalls, MAX_CALLS_PER_LOOP_SEARCH) }));
  }
  if (context.request.discovery !== undefined) {
    const proposed = sequenceCandidates(selectReachable(corridors, context.request, context, id), context.request, context, id);
    return proposed.map((widest) => {
      const second = narrowed(widest, context.request, speed, id);
      const alternatives = second === null ? [widest] : [widest, second];
      return { alternatives, attempts: Math.min(MAX_ATTEMPTS_PER_PROBE, alternatives.length) };
    });
  }
  const ranked = sequencesAlongSpine(selectAlongSpine(corridors, context.request, context, id), context, id);
  const plans: AtlasPlan[] = [];
  const used = new Set<string>();
  for (const head of ranked) {
    if (plans.length >= MAX_ATLAS_PROPOSALS) break;
    if (head.corridors.some((corridor) => used.has(corridor.id))) continue;
    // Alternatives for this probe never reuse the corridors another probe leads with.
    const alternatives = [head, ...ranked.filter((other) => other !== head && !other.corridors.some((corridor) => used.has(corridor.id)))].slice(0, 8);
    for (const corridor of head.corridors) used.add(corridor.id);
    plans.push({ alternatives, attempts: Math.min(MAX_ATTEMPTS_PER_PROBE, alternatives.length) });
  }
  return plans;
}

function generatorFor(
  id: AtlasGeneratorId,
  supplied: readonly GravelAtlasCorridor[],
  loopCalls: number,
): FunCandidateGenerator {
  return {
    id,
    propose(context) {
      const corridors = supplied.length > 0 ? supplied : context.atlasCorridors ?? [];
      const fastest = fastestProductionSeconds(context);
      if (fastest === null && context.request.discovery === undefined) return [];
      return buildPlans(id, context, corridors, loopCalls)
        .slice(0, MAX_ATLAS_PROPOSALS)
        .map((plan) => makeProbe(id, plan, fastest, context.request));
    },
  };
}

class BudgetExhausted extends Error {
  constructor() {
    super("fun-generator-budget-exhausted");
  }
}

function clampBudget(budget: FunGeneratorBudget): FunGeneratorBudget {
  const calls = Number.isSafeInteger(budget.maxProviderCalls) ? budget.maxProviderCalls : 0;
  const deadline = Number.isFinite(budget.deadlineMs) ? budget.deadlineMs : 0;
  return {
    maxProviderCalls: Math.max(0, Math.min(MAX_FUN_GENERATOR_CALLS, calls)),
    deadlineMs: Math.max(0, Math.min(MAX_FUN_GENERATOR_DEADLINE_MS, deadline)),
  };
}

/** Round-robin across generators, each in its own best-first order. */
function fixedOrder(proposals: readonly FunProbe[]): FunProbe[] {
  const queues = new Map<FunGeneratorId, FunProbe[]>();
  for (const probe of proposals) {
    const queue = queues.get(probe.generator) ?? [];
    queue.push(probe);
    queues.set(probe.generator, queue);
  }
  const ordered: FunProbe[] = [];
  for (let round = 0; ordered.length < proposals.length; round += 1) {
    for (const queue of queues.values()) {
      const probe = queue[round];
      if (probe !== undefined) ordered.push(probe);
    }
  }
  return ordered;
}

function deadlineSignal(parent: AbortSignal, ms: number): { readonly signal: AbortSignal; readonly dispose: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("fun-generator-deadline")), Math.max(0, ms));
  const onAbort = (): void => controller.abort(parent.reason);
  if (parent.aborted) controller.abort(parent.reason);
  else parent.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      parent.removeEventListener("abort", onAbort);
    },
  };
}

/**
 * Runs one atlas family once. Never throws for a provider or generator failure;
 * only a caller abort rejects. Every proposed probe is reported, including the
 * ones the budget or deadline never let run.
 */
export async function runFunGenerators(input: RunFunGeneratorsInput): Promise<FunGeneratorReport> {
  if (input.signal.aborted) throw input.signal.reason;
  const now = input.now ?? (() => Date.now());
  const budget = clampBudget(input.budget);
  const started = now();
  const enough = new AbortController();
  const run = deadlineSignal(AbortSignal.any([input.signal, enough.signal]), budget.deadlineMs);

  const proposals: FunProbe[] = [];
  const proposalCounts: Partial<Record<FunGeneratorId, number>> = {};
  const seenIds = new Set<string>();
  for (const generator of input.generators) {
    let proposed: readonly FunProbe[] = [];
    try {
      proposed = generator.propose(input.context);
    } catch {
      proposed = [];
    }
    const accepted = proposed
      .filter((probe) => probe.generator === generator.id && !seenIds.has(probe.id))
      .slice(0, MAX_PROPOSALS_PER_GENERATOR);
    for (const probe of accepted) seenIds.add(probe.id);
    proposalCounts[generator.id] = accepted.length;
    proposals.push(...accepted);
  }

  let callsUsed = 0;
  const reports: FunProbeReport[] = [];
  const pool: GeneratedFunCandidate[] = [];
  const compareAgainst: { id: string; geometry: readonly Coordinate[] }[] = input.context.production.map((route) => ({
    id: route.id,
    geometry: route.geometry,
  }));

  let remaining = fixedOrder(proposals);

  // One probe with its own reserved calls. It never throws for its own failure.
  const runProbe = async (pick: FunProbe) => {
    let probeCalls = 0;
    let reserved = pick.maxProviderCalls;
    const call: FunProviderCall = async (request) => {
      if (reserved <= 0 || callsUsed >= budget.maxProviderCalls) throw new BudgetExhausted();
      reserved -= 1;
      callsUsed += 1;
      probeCalls += 1;
      const answer = await input.provider.candidates(
        { ...request, options: { ...request.options, includeAlternatives: false } },
        run.signal,
      );
      return answer.candidates[0] ?? null;
    };
    const probeStart = now();
    const execution = await pick.execute(call).catch((error: unknown): FunProbeExecution => ({
      candidate: null,
      adherence: null,
      note: enough.signal.aborted ? "not-needed" : run.signal.aborted ? "deadline" : error instanceof BudgetExhausted ? "budget" : "provider-failed",
    }));
    return { pick, execution, probeCalls, probeStart };
  };

  try {
    while (remaining.length > 0) {
      if (input.signal.aborted) throw input.signal.reason;
      if (run.signal.aborted) break;
      // Every probe the calls left can pay for in full goes out at once: the
      // rider waits for the slowest, not for all of them. What they did not
      // spend pays for the next round.
      let left = budget.maxProviderCalls - callsUsed;
      const round = remaining.filter((probe) => {
        if (probe.maxProviderCalls > left) return false;
        left -= probe.maxProviderCalls;
        return true;
      });
      if (round.length === 0) break;
      remaining = remaining.filter((probe) => !round.includes(probe));

      for (const started of round.map(runProbe)) {
        const { pick, execution, probeCalls, probeStart } = await started;
        if (input.signal.aborted) throw input.signal.reason;
        const base = {
          probeId: pick.id,
          generator: pick.generator,
          sourceIds: execution.sourceIds ?? pick.sourceIds,
          providerCalls: probeCalls,
          adherence: execution.adherence,
          note: execution.note,
        };
        if (execution.candidate === null) {
          reports.push({
            ...base,
            status: execution.note === "provider-failed" || execution.note === "deadline" ? "failed" : "no-route",
            elapsedMs: now() - probeStart,
          });
          continue;
        }
        const verdict = await input.verify(execution.candidate);
        if (!verdict.eligible) {
          reports.push({ ...base, status: "ineligible", ineligibleCodes: verdict.codes, elapsedMs: now() - probeStart });
          continue;
        }
        let duplicate: { id: string; overlap: number } | null = null;
        for (const other of compareAgainst) {
          const similarity = routeSimilarity(
            { id: 0, geometry: execution.candidate.geometry, score: { total: 0 } },
            { id: 1, geometry: other.geometry, score: { total: 0 } },
          );
          if (similarity.mode !== "unknown" && similarity.overlap >= input.duplicateSimilarityThreshold) {
            duplicate = { id: other.id, overlap: similarity.overlap };
            break;
          }
        }
        if (duplicate !== null) {
          reports.push({
            ...base,
            status: "duplicate",
            duplicateOf: duplicate.id,
            overlap: duplicate.overlap,
            measurement: verdict.measurement,
            elapsedMs: now() - probeStart,
          });
          continue;
        }
        reports.push({ ...base, status: "new", measurement: verdict.measurement, elapsedMs: now() - probeStart });
        pool.push({
          probeId: pick.id,
          generator: pick.generator,
          sourceIds: base.sourceIds,
          adherence: execution.adherence,
          candidate: execution.candidate,
          measurement: verdict.measurement,
        });
        compareAgainst.push({ id: pick.id, geometry: execution.candidate.geometry });
        if (input.firstOnly === true) enough.abort();
      }
      if (enough.signal.aborted) break;
    }
  } finally {
    run.dispose();
  }

  const deadlineHit = run.signal.aborted && !input.signal.aborted && !enough.signal.aborted;
  for (const probe of remaining) {
    reports.push({
      probeId: probe.id,
      generator: probe.generator,
      sourceIds: probe.sourceIds,
      status: deadlineHit ? "skipped-deadline" : "skipped-budget",
      providerCalls: 0,
      elapsedMs: 0,
      note: deadlineHit ? "deadline" : "budget",
      adherence: null,
    });
  }

  return {
    allocation: input.allocation,
    budget,
    providerCallsUsed: callsUsed,
    elapsedMs: now() - started,
    proposals: proposalCounts,
    probes: reports,
    pool,
  };
}

/** Build the atlas generators; registration in the existing family is caller-owned. */
export function createAtlasGenerators(
  corridors: readonly GravelAtlasCorridor[],
  loopCalls = 2,
): readonly FunCandidateGenerator[] {
  return ATLAS_GENERATOR_IDS.map((id) => generatorFor(id, corridors, loopCalls));
}
