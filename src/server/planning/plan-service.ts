import { fixedRequest, followRideRequest, rideWithStops, type RideWithStops, type WayThrough } from "@/application/planner/keep-ride";
import { countDeadEndSpurs } from "@/domain/geometry/dead-end-spurs";
import { rideWithoutDeadEnds } from "@/domain/sketch/follow-line";
import { planHike } from "./hike-plan";
import { geometryFunRecommendation } from "@/application/planner/geometry-fun";
import type { GoodMilesMode } from "@/domain/route/good-miles";
import { loopDirtTarget } from "@/application/planner/atlas-dirt-loops";
import { createAtlasGenerators, observedUnpavedShare } from "@/application/planner/atlas-generators";
import { corridorsInReachableEllipse, type GravelAtlasPort } from "@/application/roads/gravel-atlas";
import { gravelAtlasFromEnv } from "@/server/roads/gravel-atlas";
import type { PrizeIndexPort, PrizeKind } from "@/application/roads/prize-index";
import { prizeIndexFromEnv } from "@/server/roads/prize-index";
import { angleBetween, prizeLoopHeadings, roundTripOpenness, roundTripPoints, roundTripReaches, spreadHeadings } from "@/application/planner/prize-loop-headings";
import { prizeTripDetours } from "@/application/planner/prize-trip-detours";
import { prizeRoundTripDistanceMeters } from "@/infrastructure/routing/graphhopper/request-builder";
import type { LoopHeadingPreference } from "@/application/planner/loop-heading";
import { riderRoadEligibility } from "@/application/planner/rider-road-eligibility";
import { deadEndSpurEligibility } from "@/application/planner/dead-end-spur-eligibility";
import { approachBlocksFor, blockedRoadOverlap, finalApproachMessage, finalApproachTargets, movedStartMessage, openStartTargets } from "@/application/planner/final-approach";
import { DIRT_SWEEP_CALLS, MAX_DIRT_SWEEP_CALLS, searchRiderEnvelope } from "@/application/planner/rider-mode-search";
import { BALANCED_DETOUR_CAP, searchBalancedEnvelope, startBalancedSweeps, sweepsApply, type BalancedSweep } from "@/application/planner/balanced-search";
import { CURVY_SWEEP, searchCurvyEnvelope } from "@/application/planner/curvy-search";
import { rideBudgetFactor } from "@/application/planner/ride-budget";
import {
  pickRide,
  ridePickMode,
  runWave,
  seeksDirt,
  waveApplies,
  waveCandidates,
  waveMembers,
  waveTrials,
  type LongerRide,
  type WaveCandidate,
  type WaveTrial,
} from "@/application/planner/ride-search";
import { refineRiderTraffic } from "@/application/planner/rider-live-traffic";
import { riderTrafficSampler } from "./rider-traffic";
/**
 * The server-side route-plan service (23-API-CONTRACTS §2–§3, §14;
 * 17-IMPLEMENTATION-PLAN Task 2.4a, goal: "server builds the provider request
 * and calls GraphHopper"; Tasks 3.1–3.3 wire the real pipeline and roles).
 *
 * One call: validate bounded input, ask the deployment's `RouteCandidateProvider`
 * for candidates through the bounded lanes of `06 §4` (one lane when the caller
 * asked for no alternatives), run the canonical `runCandidatePipeline` over the
 * answers (normalize → hard eligibility → enrich → deterministic score →
 * diversity → roles), and map the survivors into the wire bundle. Hard
 * eligibility happens **before** scoring (06 §7), so a candidate that cannot
 * legally be ridden never reaches the wire with a rank, and a near-duplicate
 * never reaches a rider-visible card (06 §14). One stub remains and is marked as
 * such: the evidence map (Wave 7); the score and the roles are real.
 *
 * Failure handling is the other half of the contract. Every failure leaves the
 * service as the §3 error object, and `message` is always OpenGravel copy: a raw
 * provider message, stack or router address is diagnostics for the server log,
 * never for a client (OGV-D-162, 13 §12–§13). A lane that fails or times out is a
 * §29 diagnostic rather than a plan failure, and only a caller cancellation ends
 * the attempt without an answer (06 §28).
 */

import { requestRoadAssessments } from "./road-assessments";
import { memoizedKnownRoadEvidence } from "./known-road-evidence";
import { boundedRouteProvider } from "@/infrastructure/routing/concurrency";
import {
  ROAD_AUTHORITY_DEADLINE_MS,
  ROAD_AUTHORITY_SETTLE_MS,
  type RoadAuthorityCoordinator,
  type RoadAuthorityVerdict,
} from "@/application/route-intelligence/coordinator";
import { closedBridgeSpotsFromEnv, roadAuthorityFromEnv } from "./road-authority";
import {
  createFallbackRouteProvider,
  engineCoverage,
  type CoverageBox,
} from "@/infrastructure/routing/graphhopper/fallback-provider";
import { createValhallaRouter, type ValhallaRouter } from "@/infrastructure/routing/valhalla/router";
import { leavesCoverage, planBasicRide } from "./basic-plan";
import { newRouteCandidateId } from "@/domain/route/ids";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import { PA_NJ_ROUTE_POLICY_VNEXT_1 } from "@/domain/route/policy";
import { bindRoles } from "@/domain/route/roles";
import { deepFreeze } from "@/domain/util/freeze";
import { createGraphHopperProvider } from "@/infrastructure/routing/graphhopper/provider";
import { DEFAULT_GRAPHHOPPER_URL, graphHopperUrlFromEnv } from "@/infrastructure/routing/graphhopper/config";
import { profileImpliesNonPavedSurface } from "@/infrastructure/routing/graphhopper/profiles";
import { GraphHopperProviderError } from "@/infrastructure/routing/graphhopper/response-parser";
import type {
  ProviderCandidate,
  ProviderRouteRequest,
  RouteCandidateProvider,
} from "@/application/planner/route-provider";
import type {
  RoutePlanBundleWire,
  RoutePlanCandidate,
  RoutePlanDiagnosticsWire,
  RoutePlanIdentityWire,
  RoutePlanOptionsWire,
} from "@/application/planner/ports/route-plan-contract";
import {
  isLaneUnavailable,
  prizeLoopLanes,
  resolveLanes,
  runLanes,
  type CandidateLane,
  type LaneDiagnostic,
} from "@/application/planner/candidate-lanes";

/** Character lanes at or above which a plan asks each lane for one path first. */
const FAST_FIRST_MIN_LANES = 3;
/** Engine seeds (directions) a loop's first answer tries: the whole set. */
const FIRST_ANSWER_LOOP_SEEDS = 3;
/**
 * The rider envelope search's own budget. It no longer borrows an experiment's
 * settings: two router calls and twelve seconds, the values the planner used.
 */
const RIDER_SEARCH_CALLS = 2;
const RIDER_SEARCH_DEADLINE_MS = 12_000;
/** A loop's curve searches started beside its lanes get a lane's own time. */
const EARLY_SWEEP_DEADLINE_MS = 20_000;
/** "11 mi of dirt road if you ride 39 min longer." */
function longerRideMessage(ride: LongerRide, mode: GoodMilesMode): string {
  const miles = ride.goodMeters / 1609.344;
  const minutes = Math.max(1, Math.round(ride.extraSeconds / 60));
  const time = minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 === 0 ? "" : ` ${minutes % 60} min`}`;
  return `${miles < 10 ? miles.toFixed(1) : Math.round(miles)} mi of ${mode === "dirt" ? "dirt road" : "bends"} if you ride ${time} longer.`;
}

/** Said on the ride itself: tolls are avoided unless the rider allowed them. */
const HAS_TOLL = { code: "toll-on-route", message: "Has a toll" } as const;
/** A Mixed loop's gravel lead has at least this much of it, and replaces a pick that has less. */
const MIXED_LOOP_MIN_GRAVEL_METERS = 1_600;
/** The dirt-loop atlas probes' own deadline. */
const ATLAS_DEADLINE_MS = 12_000;
/** Tours looked for beside the lanes: a rider waits no longer for them than for a slow plan. */
const EARLY_TOUR_DEADLINE_MS = 8_000;
/** How fast loops through gravel country really ride, for tours planned before any loop is measured (12 towns, 2026-12-23: best of 10 to 15). */
const EARLY_TOUR_PACE_METERS_PER_SECOND = 12;

/** The alternatives pass after fast-first converged on one ride. */

const ALTERNATIVES_LANE = (profile: string): CandidateLane => ({
  id: "alternatives",
  profile,
  purpose: "engine alternatives when the character lanes converged on one ride",
  maxCalls: 1,
  deadlineMs: 20_000,
});
import {
  runCandidatePipeline,
  type PipelineCandidate,
  type PipelineDiagnostic,
} from "@/application/planner/pipeline";
import type { ConstraintContext } from "@/domain/route/eligibility";
import type { RouteWarning } from "@/domain/route/types";
import { engineRoadEvidence, engineUrbanFrictionEvidence } from "@/application/roads/engine-road-evidence";
import type { KnownRoadsPort } from "@/application/roads/known-roads";
import { knownRoadsFromEnv } from "@/server/roads/known-roads-db";
import type { PipelineIntent } from "@/domain/route/intent";
import {
  evaluateRoadSpans,
  type ResolvedRoadSpan,
  type SpanEvaluation,
} from "@/domain/road/spans";
import { asRoadSpanId } from "@/domain/ride/ids";
import {
  FIXTURE_NOTE,
  FIXTURE_PROVIDER_ID,
  fixturePlanModeFromEnv,
  loadFixtureCandidates,
  type FixturePlanMode,
} from "./fixture-candidates";
import { parseRoutePlanRequestBody, type ValidationIssue } from "./validation";
import {
  funRouteMeasurement,
  runFunGenerators,
  type FunCandidateVerifier,
  type FunGeneratorReport,
  type ProductionRoute,
} from "@/application/planner/atlas-generators";

/**
 * Lets every other request in before the next long sum. One process answers the
 * whole site, and a rider opening the Library may not wait for somebody's loop.
 */
const breathe = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

/** The deployment's scoring policy; its version is the default bundle version. */
export const ROUTE_POLICY = PA_NJ_ROUTE_POLICY_VNEXT_1;

/** Compatibility export; the canonical default lives with GraphHopper config. */
export { DEFAULT_GRAPHHOPPER_URL };

/** Versions reported when the deployment does not declare its own. */
export const DEFAULT_PLAN_VERSIONS: PlanServiceVersions = {
  routePolicy: ROUTE_POLICY.version,
  graph: "unknown",
  evidence: "unknown",
};

/** Versions that participate in the planning identity (02 §13). */
export interface PlanServiceVersions {
  readonly routePolicy: string;
  readonly graph: string;
  readonly evidence: string;
}

/** One request to plan one attempt. */
export interface PlanRideInput {
  readonly identity: RoutePlanIdentityWire;
  readonly request: ProviderRouteRequest;
  readonly options?: RoutePlanOptionsWire;
}

/** The §3 error object; `details` is optional and never carries provider text. */
export interface PlanServiceError {
  readonly code: string;
  readonly message: string;
  readonly recoverable: boolean;
  readonly details?: Readonly<Record<string, unknown>>;
}

export type PlanServiceResult =
  | {
      readonly ok: true;
      readonly identity: RoutePlanIdentityWire;
      readonly bundle: RoutePlanBundleWire;
      readonly diagnostics: RoutePlanDiagnosticsWire;
    }
  | { readonly ok: false; readonly error: PlanServiceError };

export interface PlanServiceDeps {
  /** Injected provider; the deployment's GraphHopper adapter is the default. */
  readonly provider?: RouteCandidateProvider;
  readonly versions?: PlanServiceVersions;
  readonly now?: () => string;
  readonly signal?: AbortSignal;
  /**
   * Environment the deployment gate reads (`OGV_ROUTE_PLAN_FIXTURE`). Injectable
   * so a test can exercise both paths without mutating the process.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * The rated curvy-road and Gravel Atlas catalogues (M3, OGV-D-264). The
   * deployment's SQLite files by default; empty when they are not configured.
   */
  readonly knownRoads?: KnownRoadsPort;
  readonly gravelAtlas?: GravelAtlasPort;
  /** Where the good roads lie, for a Curvy or Dirt loop's directions (`prize-loop-headings`) and a trip's detours (`prize-trip-detours`). */
  readonly prizeIndex?: PrizeIndexPort;
  /**
   * Road authority (route intelligence RI-1): closures and legal access. The
   * deployment's coordinator by default, `null` when `OGV_ROAD_AUTHORITY` is off.
   */
  readonly roadAuthority?: RoadAuthorityCoordinator | null;
  /**
   * Basic routing (Valhalla) for rides our graph cannot answer. On by default
   * for the deployment provider; `null` turns it off. Off when a provider is
   * injected or the planning fixture is active, unless a router is injected too.
   */
  readonly basicRouter?: ValhallaRouter | null;
  /** The GraphHopper graph's coverage box; the router's own `/info` by default. */
  readonly coverage?: () => Promise<CoverageBox | null>;
}

/**
 * Copy for every failure class the browser may see. Generic `Error` messages
 * are contractor-controlled text, so they never reach this table's replacement.
 */
const ERROR_COPY: Readonly<Record<string, string>> = {
  "no-route": "No route was found for this ride.",
  "outside-coverage": "Part of this ride is outside the routing coverage.",
  validation: "This ride could not be planned as asked.",
  "constraint-conflict": "Your constraints leave no eligible route.",
  "provider-timeout": "The routing service did not answer in time.",
  "provider-unavailable": "The routing service could not be reached.",
  network: "The routing service could not be reached.",
  cancelled: "The planning request was cancelled.",
  "missing-input": "The planning request was incomplete.",
};

/** 13 §12 codes a provider failure may name; anything else is an outage. */
const TAXONOMY_CODES: ReadonlySet<string> = new Set(Object.keys(ERROR_COPY));

/** Codes a later call with different conditions could succeed at. */
const RECOVERABLE_CODES: ReadonlySet<string> = new Set([
  "provider-timeout",
  "provider-unavailable",
  "network",
  "constraint-conflict",
]);

/** The generic code for a failure the service cannot classify. */
const UNKNOWN_FAILURE_CODE = "provider-unavailable";

function planError(
  code: string,
  message: string,
  recoverable: boolean,
  details?: Readonly<Record<string, unknown>>,
): PlanServiceError {
  return details === undefined
    ? { code, message, recoverable }
    : { code, message, recoverable, details };
}

function copyCoordinate(coordinate: Coordinate): Coordinate {
  return { lon: coordinate.lon, lat: coordinate.lat };
}

/**
 * A loop is planned as a round trip back to the origin (OGV-D-155), so the
 * server can prove trip shape from the resolved request without the authored
 * intent; the tolerance matches the domain's loop endpoint snap.
 */
const LOOP_ENDPOINT_TOLERANCE_METERS = 25;

/**
 * Eligibility failure codes that mean the answer broke a **rider constraint**
 * rather than the engine. An avoid area or an explicit blocking flag is the
 * rider's rule, so a plan that dropped every candidate for one of these is a
 * `constraint-conflict`, not an outage.
 */
const CONSTRAINT_ELIGIBILITY_CODES: ReadonlySet<string> = new Set([
  "avoid-area-violated",
  "self-loop-endpoint-snap-failure",
  "blocking-flag",
]);

/**
 * The eligibility failures a **road span** caused (Task 4.3b). They are kept
 * apart from the avoid-area set because the rider-facing consequence names the
 * span count rather than the generic constraint sentence.
 */
/** Failures an authoritative road source caused: the road is shut, not the rider's rule. */
const ROAD_AUTHORITY_ELIGIBILITY_CODES: ReadonlySet<string> = new Set([
  "road-closed",
  "access-prohibited",
]);

const SPAN_ELIGIBILITY_CODES: ReadonlySet<string> = new Set([
  "required-span-unsatisfied",
  "required-span-unavailable",
  "avoid-span-violated",
]);

function pipelineIntentFromRequest(request: ProviderRouteRequest): PipelineIntent {
  const closesLoop =
    haversine(request.origin, request.destination) <= LOOP_ENDPOINT_TOLERANCE_METERS;
  return {
    shape: closesLoop ? "loop" : "destination",
    // The request carries rider-facing scoring context because provider profiles
    // cannot reconstruct road character or personal familiarity.
    // Legacy adventure requests infer dirt (OGV-D-209). A dual-sport profile
    // without explicit surface is ambiguous and retains the mixed default.
    // A client that sends its surface preference is believed (OGV-D-262);
    // an older one is still inferred from the adventure profile.
    // A client that sends its road character is believed too (OGV-D-263).
    ...(request.options.roadCharacter !== undefined
      ? { roadCharacter: request.options.roadCharacter }
      : {}),
    noveltyPreference: request.options.noveltyPreference ?? "balanced",
    ...(request.options.surfacePreference !== undefined
      ? { surface: { preference: request.options.surfacePreference } }
      : profileImpliesNonPavedSurface(request.profile, request.options.bike?.category)
        ? { surface: { preference: "dirt-preferred" as const } }
        : {}),
  };
}

/**
 * Resolves the request's avoid rings and road spans into constraint context.
 *
 * The builder flattens an area's rings (holes included) into one list
 * (OGV-D-156), so the original grouping is gone: each ring becomes its own
 * avoid area and a route must avoid every one of them. Road spans resolve to
 * identity here and are **measured per candidate** by {@link spanEvaluationsFor}:
 * a span's verdict depends on the route that came back, so it cannot live in a
 * request-wide context.
 */
function constraintContextFromRequest(request: ProviderRouteRequest): ConstraintContext {
  return {
    avoidAreas: request.avoidPolygons.map((ring, index) => ({
      id: `request-avoid-${index}`,
      rings: [ring],
    })),
    roadSpans: (request.roadSpans ?? []).map((span) => ({
      id: span.id,
      mode: span.mode,
    })),
  };
}

/**
 * The request's road spans as the domain engine measures them: the resolved
 * anchors and corridor travel with the declaration, exactly as the client
 * itself stores them. A span the request carried is always measured; a span
 * whose geometry was never resolved evaluates to `unavailable`, which is the
 * honest verdict and never a fabricated pass.
 */
function resolvedSpans(request: ProviderRouteRequest): readonly ResolvedRoadSpan[] {
  return (request.roadSpans ?? []).map((span) => ({
    id: asRoadSpanId(span.id),
    mode: span.mode,
    direction: span.direction,
    anchorRefs: span.anchors,
    geometry: span.corridor ?? [],
  }));
}

/** Every span's measured verdict against one returned candidate line. */
function spanEvaluationsFor(
  request: ProviderRouteRequest,
  geometry: readonly Coordinate[],
): readonly SpanEvaluation[] {
  return evaluateRoadSpans(resolvedSpans(request), { geometry });
}

/**
 * Normalizes an empty pipeline result into the §3 error object. A drop caused by
 * a rider constraint is a `constraint-conflict`; anything else (malformed
 * geometry, unusable metrics, no candidates at all) is a broken engine answer.
 */
function pipelineFailure(input: {
  readonly diagnostics: readonly PipelineDiagnostic[];
  readonly providerId: string;
  readonly candidateCount: number;
  /** How many road spans this request carried, for the span-specific copy. */
  readonly spanCount: number;
  /** The named roads that blocked every candidate ("Hawk Mountain Rd is closed: ..."), when a source named them. */
  readonly roadReasons?: readonly string[];
  /** A loop has no destination to step back from: its copy says so. */
  readonly loop?: boolean;
}): PlanServiceError {
  const constraintDropped = input.diagnostics.some(
    (entry) =>
      entry.code === "ineligible" &&
      entry.eligibilityCode !== undefined &&
      CONSTRAINT_ELIGIBILITY_CODES.has(entry.eligibilityCode),
  );
  const spanDropped = input.diagnostics.some(
    (entry) =>
      entry.code === "ineligible" &&
      entry.eligibilityCode !== undefined &&
      SPAN_ELIGIBILITY_CODES.has(entry.eligibilityCode),
  );
  const details = {
    providerId: input.providerId,
    candidateCount: input.candidateCount,
    dropped: input.diagnostics.length,
  };
  const closedDropped = input.diagnostics.some(
    (entry) =>
      entry.code === "ineligible" &&
      entry.eligibilityCode !== undefined &&
      ROAD_AUTHORITY_ELIGIBILITY_CODES.has(entry.eligibilityCode),
  );
  // A span-caused conflict names the span count and nothing about the engine: the
  // rider authored the spans, so the count is the fact they can act on (04 §17).
  if (spanDropped && input.spanCount > 0) {
    return planError(
      "constraint-conflict",
      noSpanRouteCopy(input.spanCount),
      true,
      { ...details, spanCount: input.spanCount },
    );
  }
  if (closedDropped && !constraintDropped) {
    // Say which road and why: "try another point" hides that the destination
    // itself sits behind a shut or off-limits road (owner, Hawk Mountain).
    const reasons = (input.roadReasons ?? []).slice(0, 2);
    return planError(
      "no-route",
      reasons.length === 0
        ? "Every route found uses a road that is closed or off-limits to motorcycles right now."
        : input.loop === true
          ? `Every loop we found from here is blocked. ${reasons.join(" ")} Try another length or start.`
          : `Every route to this destination is blocked. ${reasons.join(" ")} Pick a point before it, or another destination.`,
      true,
      { ...details, roadBlocked: true, ...(reasons.length === 0 ? {} : { roadReasons: reasons }) },
    );
  }
  if (constraintDropped) {
    return planError(
      "constraint-conflict",
      requiredCopy("constraint-conflict"),
      true,
      details,
    );
  }
  return planError(
    UNKNOWN_FAILURE_CODE,
    "No usable route came back for this ride.",
    true,
    details,
  );
}

/**
 * The sentence a span-caused conflict carries. It names the rider's own spans in
 * aggregate — never a span id, a provider name or a matching tolerance
 * (04 §17 forbids exposing tolerance to the rider).
 */
function noSpanRouteCopy(spanCount: number): string {
  return `No eligible route honors your ${spanCount} road span${spanCount === 1 ? "" : "s"}.`;
}

/**
 * Binds wire identity to one pipeline-approved candidate. The pipeline is pure
 * and owns no randomness and no store, so the candidate id is minted here and
 * the geometry travels inline (`RoutePlanCandidate`), which is exactly what the
 * server can prove (OGV-D-179).
 */
function toRoutePlanCandidate(candidate: PipelineCandidate): RoutePlanCandidate {
  return {
    id: newRouteCandidateId(),
    provider: candidate.provider,
    geometry: candidate.geometry.map(copyCoordinate),
    distanceMeters: candidate.distanceMeters,
    durationSeconds: candidate.durationSeconds,
    ...(candidate.instructions === undefined ? {} : { instructions: candidate.instructions }),
    ...(candidate.speedLimits === undefined ? {} : { speedLimits: candidate.speedLimits }),
    eligibility: candidate.eligibility,
    evidence: candidate.evidence,
    score: candidate.score,
    warnings: candidate.warnings,
    fingerprint: candidate.fingerprint,
  };
}

/** Normalizes any provider rejection into the §3 error object. */
function normalizePlanFailure(error: unknown, aborted: boolean): PlanServiceError {
  if (aborted) {
    // A caller cancellation is not an outage and not a route answer: the
    // browser asked to stop, and it must never be told the router failed
    // (06 §28, OGV-D-164/OGV-D-172).
    return planError("cancelled", requiredCopy("cancelled"), false);
  }
  if (error instanceof GraphHopperProviderError) {
    // The adapter's own message is OpenGravel copy by construction (OGV-D-162).
    return planError(error.code, error.message, error.recoverable);
  }
  if (typeof error === "object" && error !== null) {
    const code: unknown = (error as { readonly code?: unknown }).code;
    if (typeof code === "string" && TAXONOMY_CODES.has(code)) {
      return planError(code, requiredCopy(code), RECOVERABLE_CODES.has(code));
    }
    const status: unknown = (error as { readonly httpStatus?: unknown }).httpStatus;
    if (typeof status === "number" && status >= 500) {
      return planError(UNKNOWN_FAILURE_CODE, requiredCopy(UNKNOWN_FAILURE_CODE), true);
    }
  }
  return planError(UNKNOWN_FAILURE_CODE, requiredCopy(UNKNOWN_FAILURE_CODE), true);
}

function requiredCopy(code: string): string {
  return ERROR_COPY[code] ?? "This ride could not be planned.";
}

function validationFailure(issues: readonly ValidationIssue[]): PlanServiceError {
  const code = issues[0]?.code ?? "validation";
  return planError(
    code === "missing-input" ? "missing-input" : "validation",
    code === "missing-input"
      ? requiredCopy("missing-input")
      : requiredCopy("validation"),
    false,
    { issues },
  );
}

/** GraphHopper's hosted Directions API (the fallback, WORK-ORDER §1.2). */
export const HOSTED_GRAPHHOPPER_URL = "https://graphhopper.com/api/1";
/** Hosted calls per day; the free plan stops at 500 credits. */
const DEFAULT_HOSTED_DAILY_BUDGET = 400;

let sharedProvider: { readonly key: string; readonly provider: RouteCandidateProvider } | null = null;

/**
 * The deployment provider, built from the environment (23 §1, §12).
 *
 * With `GRAPHHOPPER_API_KEY` set, our own graph is wrapped in the hosted
 * fallback. The provider is shared across requests, because the fallback keeps
 * the day's hosted budget and the cached coverage box.
 */
export function graphHopperProviderFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): RouteCandidateProvider {
  const baseUrl = graphHopperUrlFromEnv(env);
  const apiKey = env["GRAPHHOPPER_API_KEY"]?.trim() ?? "";
  const budget = Number(env["GRAPHHOPPER_HOSTED_DAILY_BUDGET"] ?? DEFAULT_HOSTED_DAILY_BUDGET);
  const riderModesEnabled = env["OGV_RIDER_MODES"] !== "off";
  const closedSpots = closedBridgeSpotsFromEnv(env);
  const cacheKey = `${baseUrl}|${apiKey}|${budget}|${riderModesEnabled}|${closedSpots === undefined ? "" : "bridges"}`;
  if (sharedProvider?.key === cacheKey) return sharedProvider.provider;
  const primary = createGraphHopperProvider({
    baseUrl, riderModesEnabled, shareIdenticalRequests: true, ...(closedSpots === undefined ? {} : { closedSpots }),
  });
  const provider = apiKey.length === 0
    ? primary
    : createFallbackRouteProvider({
        primary,
        hosted: createGraphHopperProvider({ baseUrl: HOSTED_GRAPHHOPPER_URL, hosted: { apiKey }, riderModesEnabled }),
        coverage: engineCoverage({ baseUrl }),
        dailyBudget: Number.isFinite(budget) && budget >= 0 ? budget : DEFAULT_HOSTED_DAILY_BUDGET,
      });
  sharedProvider = { key: cacheKey, provider };
  return provider;
}

/**
 * The diagnostics for one attempt.
 *
 * The fixture path always states what answered, so a fixture answer is labeled
 * as one wherever the bundle is read (Task 2.4b). A live attempt reports every
 * lane that produced no answer at all in `optionalProvidersUnavailable`, as
 * `laneId:profile` machine tokens: the wire has no lane channel yet, and a lane
 * outage is exactly the §3 "optional provider unavailable" case (`OGV-D-210`).
 */
function diagnosticsFor(input: {
  readonly fixtureActive: boolean;
  readonly lanes: readonly LaneDiagnostic<PlanServiceError>[];
}): RoutePlanDiagnosticsWire {
  if (input.fixtureActive) {
    return {
      optionalProvidersUnavailable: [],
      providers: [{ providerId: FIXTURE_PROVIDER_ID, outcome: "ok", note: FIXTURE_NOTE }],
    };
  }
  return {
    optionalProvidersUnavailable: input.lanes
      .filter(isLaneUnavailable)
      .map((lane) => `${lane.laneId}:${lane.profile}`),
  };
}

/**
 * The fixture's plan answer, normalized into the §3 error object.
 *
 * `details` carries only stable machine tokens: the fixture's own failure
 * reason (never a file path, never a parse message) is what a client may see.
 */
function fixtureFailure(reason: string): PlanServiceError {
  if (reason === "cancelled") {
    return planError("cancelled", requiredCopy("cancelled"), false);
  }
  return planError("provider-unavailable", requiredCopy("provider-unavailable"), true, {
    providerId: FIXTURE_PROVIDER_ID,
    reason,
  });
}

/**
 * The candidate source for one attempt: bounded lanes over one provider.
 *
 * Fixture mode is a **test seam**, so it is deliberately narrow: it applies only
 * when the environment asks for it *and* the caller injected no provider. An
 * injected provider always wins, which keeps this seam out of every unit test
 * and out of any deployment that wires its own router.
 *
 * A live attempt runs the lanes `resolveLanes` offered (`06 §4`): the baseline
 * lane alone when alternatives were not requested, otherwise the capability- and
 * intent-filtered set. A lane that fails or times out is a diagnostic, and only
 * a caller cancellation rejects (`06 §28–§29`).
 */
async function candidateSource(input: {
  readonly fixture: FixturePlanMode | null;
  readonly provider: RouteCandidateProvider;
  readonly request: ProviderRouteRequest;
  readonly intent: PipelineIntent;
  readonly includeAlternatives: boolean;
  readonly signal: AbortSignal;
  /** The alternatives pass after a fast-first attempt: exactly these lanes. */
  readonly lanesOverride?: readonly CandidateLane[];
  /** Asked of the dirt-seeking profile's lane only; the others look for good roads of any surface. */
  readonly dirtLane?: { readonly share: number; readonly prize?: LoopPrize };
}): Promise<
  | {
      readonly ok: true;
      readonly candidates: readonly ProviderCandidate[];
      readonly lanes: readonly LaneDiagnostic<PlanServiceError>[];
      /** The lanes asked for single paths; alternatives may still be worth a pass. */
      readonly fastFirst?: boolean;
    }
  | { readonly ok: false; readonly error: PlanServiceError }
> {
  if (input.fixture !== null) {
    const loaded = await loadFixtureCandidates(input.fixture, input.signal);
    if (!loaded.ok) return { ok: false, error: fixtureFailure(loaded.reason) };
    // The generic planning fixture contains open point-to-point lines. For a
    // discovery request the fixture must satisfy the same closed-loop shape
    // contract as GraphHopper, or the production eligibility pipeline correctly
    // discards every candidate before the browser can exercise Loop planning.
    // Real loops leave in different directions: every other one goes out south
    // where the file goes north, or the two would be one ride offered twice.
    const { origin } = input.request;
    const candidates = input.request.discovery === undefined
      ? loaded.candidates
      : loaded.candidates.map((candidate, index) => ({
          ...candidate,
          geometry: [
            origin,
            ...candidate.geometry.slice(1, -1).map((point) => (index % 2 === 0 ? point : { ...point, lat: 2 * origin.lat - point.lat })),
            origin,
          ],
        }));
    return { ok: true, candidates, lanes: [] };
  }

  const lanes =
    input.lanesOverride ??
    resolveLanes({
      capabilities: input.provider.capabilities(),
      intent: input.intent,
      requestedProfile: input.request.profile,
      includeAlternatives: input.includeAlternatives,
    });
  // The progressive first answer of a loop runs on the rider's own profile
  // only. It tries the same directions as the full plan, so a closed road or a
  // direction that cannot fit the ride time does not cost the rider the answer,
  // and the full plan that follows shares the searches already made.
  const firstAnswerOnly = input.lanesOverride === undefined && !input.includeAlternatives;
  const request: ProviderRouteRequest =
    firstAnswerOnly && input.request.discovery !== undefined
      ? { ...input.request, discovery: { ...input.request.discovery, seedCount: FIRST_ANSWER_LOOP_SEEDS, firstAnswer: true } }
      : input.request;
  // Fast first (UX rework, live measure 2026-09-25): an engine alternatives
  // search costs 4–7 s on a long ride, a single path ~1.3 s. With three or more
  // character lanes the profiles already give the rider different rides, so
  // each lane asks for one path and they all run together; `planRide` fetches
  // alternatives only when that leaves fewer than two distinct choices.
  const fastFirst = input.lanesOverride === undefined && input.includeAlternatives && lanes.length >= FAST_FIRST_MIN_LANES;
  try {
    const run = await runLanes({
      lanes,
      requestFor: (profile) =>
        fastFirst
          ? { ...request, profile, options: { ...request.options, includeAlternatives: false } }
          : { ...request, profile, ...(profile === DIRT_PROFILE && input.dirtLane !== undefined ? {
              options: { ...request.options, targetUnpavedShare: input.dirtLane.share },
              ...(request.discovery === undefined || input.dirtLane.prize === undefined ? {} : { discovery: { ...request.discovery, prize: input.dirtLane.prize } }),
            } : {}) },
      provider: input.provider,
      signal: input.signal,
      ...(fastFirst ? { concurrency: lanes.length } : {}),
      // The service owns the error taxonomy: a lane never reports a rejection's
      // own message, only what this classifier decides (`OGV-D-162`).
      classifyFailure: (error) => normalizePlanFailure(error, input.signal.aborted),
    });
    return { ok: true, candidates: run.candidates, lanes: run.diagnostics, fastFirst };
  } catch (error) {
    return { ok: false, error: normalizePlanFailure(error, input.signal.aborted) };
  }
}

/** One direction per engine seed: the provider's full seed set. */
const PRIZE_LOOP_SEEDS = 3;
/**
 * Dirt loops: a road without a mapped dirt surface is worth 0.4 of one with
 * it. The bench value of 2026-12-13 (the rider's own dirt rule stays on top).
 */
const PRIZE_UNMAPPED_DIRT_FACTOR = 0.4;
/**
 * A prize loop's engine round-trip distance per minute asked, in km: the median
 * over six bench loops (2026-12-13, all four profiles), where the per-profile
 * estimate's first answers ran 1.4 to 2.5 times the asked time.
 */
const PRIZE_ROUND_TRIP_KM_PER_MINUTE = 0.5;

/** The one lane of a mixed loop that is asked for dirt, and how much of it (bench of 12 towns, 2026-12-23). */
const DIRT_PROFILE = "motorcycle_adventure";
const MIXED_LOOP_DIRT_SHARE = 0.4;

type LoopPrize = NonNullable<NonNullable<ProviderRouteRequest["discovery"]>["prize"]>;

/**
 * The prize search for a Curvy, Dirt or mixed loop's full plan (bench 2026-12-13):
 * each engine seed heads one of the three ways the prize index rates best,
 * instead of a random way, and the loop keeps to the connected road network
 * beyond its start. It changes where the engine looks, never what the planner
 * accepts: every returned loop is measured and ranked as before. "Try another
 * loop" (a variation) takes the best ways the earlier asks did not, and leaves
 * it to the engine once those run out. A Fast ride lets the engine choose.
 *
 * A Balanced loop (`country`) also keeps out of the towns, and its quick first
 * answer looks the same ways, so that is not a ride through streets the full
 * plan then takes away again. A Curvy or Dirt rider gets the most bends or dirt
 * wherever they are, and the engine's own quick answer first (scorecard
 * 2026-12-23: steering that one made it 4 s instead of 1).
 */
function prizeLoopFor(
  request: ProviderRouteRequest,
  index: PrizeIndexPort,
  cutOff: readonly number[] = [],
): { readonly kind: PrizeKind; readonly country: boolean; readonly prize: LoopPrize; readonly dirtPrize?: LoopPrize } | null {
  const discovery = request.discovery;
  // A rider who chose "Which way?" gets exactly that way, as before.
  // A loop through the rider's stops goes where the stops are.
  if (discovery === undefined || request.stops.length > 0 || discovery.headingDegrees !== undefined) return null;
  // Fast stays the plain fastest loop, whatever the bike or surface.
  if (request.options.roadCharacter === "efficient") return null;
  // A rider who chose pavement is never pulled onto dirt, even on a dual-sport bike.
  const surface = request.options.surfacePreference;
  const keepsPaved = surface === "pavement" || surface === "mostly-pavement";
  const { roadCharacter } = request.options;
  const kind: PrizeKind | null = seeksDirt(request.options) && !keepsPaved ? "dirt"
    : roadCharacter === "balanced" && surface === "mixed" && request.options.bike?.maintainedGravel !== "avoid" ? "mixed"
    : roadCharacter === "curvy" || roadCharacter === "balanced" ? "curvy" : null;
  if (kind === null) return null;
  const country = kind !== "dirt" && roadCharacter === "balanced";
  // The engine's first ask of each seed is this long; a way whose loop points
  // would land off the connected roads (off the map's edge) is not tried.
  const roundTripKm = prizeRoundTripDistanceMeters(PRIZE_ROUND_TRIP_KM_PER_MINUTE, discovery.targetMinutes) / 1_000;
  const reaches = (bearing: number): boolean => cutOff.every((way) => angleBetween(way, bearing) >= CUT_OFF_SPREAD_DEGREES) && roundTripReaches(index, request.origin, bearing, roundTripKm);
  const prizeOf = (sought: PrizeKind): LoopPrize | null => {
    const best = prizeLoopHeadings({ index, origin: request.origin, targetMinutes: discovery.targetMinutes, kind: sought, avoidTowns: country, count: PRIZE_LOOP_SEEDS, repeat: discovery.variation ?? 0, reaches });
    return best.length === 0 ? null : {
      // Every seed keeps a bearing: where the index found fewer good ways
      // than seeds, the rest split the widest gap left between them.
      seedHeadings: spreadHeadings(best, PRIZE_LOOP_SEEDS, reaches, country ? (bearing) => roundTripOpenness(index, request.origin, bearing, roundTripKm) : undefined),
      connectedRoadsOnly: true,
      roundTripKmPerMinute: PRIZE_ROUND_TRIP_KM_PER_MINUTE,
      ...(sought === "dirt" ? { unmappedDirtFactor: PRIZE_UNMAPPED_DIRT_FACTOR } : {}),
    };
  };
  const prize = prizeOf(kind);
  if (prize === null) return null;
  // "Some gravel" looks for it where the gravel is, on the one lane that asks for it.
  const dirtPrize = kind === "mixed" ? prizeOf("dirt") : null;
  return { kind, country, prize, ...(dirtPrize === null ? {} : { dirtPrize }) };
}

/** A way this close to one across the water crosses it too. */
const CUT_OFF_SPREAD_DEGREES = 25;
/** How often the ways are chosen again before the loop goes with what it has. */
const CUT_OFF_ROUNDS = 4;

function dryWays(prize: LoopPrize, cut: ReadonlySet<number>): LoopPrize {
  const dry = prize.seedHeadings.filter((way) => !cut.has(way));
  return dry.length === 0 ? prize : { ...prize, seedHeadings: prize.seedHeadings.map((way, at) => cut.has(way) ? dry[at % dry.length]! : way) };
}

/**
 * `prizeLoopFor`, without the ways that end across water the rider cannot get
 * over (see `reachesPlace`). `cut` says one was found: then the quick first
 * answer is steered too, as the engine's own pick is as likely to cross.
 */
async function reachableLoopFor(request: ProviderRouteRequest, index: PrizeIndexPort, provider: RouteCandidateProvider, signal: AbortSignal) {
  const minutes = request.discovery?.targetMinutes ?? 0;
  const roundTripKm = prizeRoundTripDistanceMeters(PRIZE_ROUND_TRIP_KM_PER_MINUTE, minutes) / 1_000;
  const known = new Map<number, Promise<boolean>>();
  const crosses = (bearing: number): Promise<boolean> => {
    let answer = known.get(bearing);
    if (answer === undefined) {
      answer = Promise.all(roundTripPoints(request.origin, bearing, roundTripKm)
        .map((place) => provider.reaches!(request.origin, place, request.options.tollPolicy === "avoid", signal)))
        .then((reached) => reached.includes(false));
      known.set(bearing, answer);
    }
    return answer;
  };
  let loop = prizeLoopFor(request, index);
  const cutOff: number[] = [];
  for (let round = 1; loop !== null && provider.reaches !== undefined && !signal.aborted; round += 1) {
    const ways = [...new Set([...loop.prize.seedHeadings, ...(loop.dirtPrize?.seedHeadings ?? [])])];
    const cut = await Promise.all(ways.map(crosses));
    const found = new Set(ways.filter((_way, at) => cut[at]));
    if (found.size === 0) break;
    cutOff.push(...found);
    const next = round < CUT_OFF_ROUNDS ? prizeLoopFor(request, index, cutOff) : null;
    if (next === null) {
      // Out of rounds or of ways: a seed that would cross looks along a way that does not.
      const { prize, dirtPrize } = loop;
      loop = { ...loop, prize: dryWays(prize, found), ...(dirtPrize === undefined ? {} : { dirtPrize: dryWays(dirtPrize, found) }) };
      break;
    }
    loop = next;
  }
  return loop === null ? null : { ...loop, cut: cutOff.length > 0 };
}

/** A 36 minute ride is no answer to "2 hours", nor is a 4 hour one, while another ride is near it. The leader is never dropped. */
function nearTheTimeAsked(from: readonly ProviderCandidate[], targetMinutes: number, leadFirst: boolean): readonly ProviderCandidate[] {
  const near = ({ durationSeconds }: ProviderCandidate): boolean => durationSeconds >= targetMinutes * 60 * 0.65 && durationSeconds <= targetMinutes * 60 * 1.5;
  return from.some(near) ? from.filter((candidate, at) => near(candidate) || (leadFirst && at === 0)) : from;
}

function anyOnTime(from: readonly ProviderCandidate[], asked: { readonly targetMinutes: number; readonly toleranceMinutes: number }): boolean {
  return from.some(({ durationSeconds }) => Math.abs(durationSeconds / 60 - asked.targetMinutes) <= asked.toleranceMinutes);
}

/** Two lines are the same route when every coordinate matches (the pipeline copies geometry). */
function sameLine(a: readonly Coordinate[], b: readonly Coordinate[]): boolean {
  return a.length === b.length && a.every((point, at) => point.lat === b[at]!.lat && point.lon === b[at]!.lon);
}

/**
 * Plans one request. Validates first (so a bad body never reaches the router),
 * then asks the provider, then maps what came back. Never throws: every failure
 * is a `PlanServiceResult`.
 */
export async function planRide(input: PlanRideInput, deps: PlanServiceDeps = {}): Promise<PlanServiceResult> {
  const signal = deps.signal ?? new AbortController().signal;
  const env = deps.env ?? process.env;
  const basic = basicRouterFor(deps, env);
  const parsed = basic === null ? null : parseRoutePlanRequestBody(input);
  const ride = parsed?.ok === true && parsed.value.request.profile !== "hike" ? parsed.value : null;
  const basicOptions = { signal, graphVersion: deps.versions?.graph ?? DEFAULT_PLAN_VERSIONS.graph };
  // GraphHopper answers wherever its graph reaches; a ride that leaves the
  // graph's box gets a basic route instead of an outside-coverage refusal.
  if (basic !== null && ride !== null) {
    const box = await (deps.coverage ?? coverageFromEnv(env))().catch(() => null);
    if (leavesCoverage(ride.request, box)) return planBasicRide(ride, basic, "outside-coverage", basicOptions);
  }
  let result: PlanServiceResult;
  try {
    result = await planRideAttempt(input, { ...deps, signal });
  } catch (error) {
    result = { ok: false, error: normalizePlanFailure(error, signal.aborted) };
  }
  if (result.ok || basic === null || ride === null || signal.aborted) return result;
  // Off our graph inside its box (GraphHopper could not place a point): the
  // basic answer, or its own clearer refusal, replaces "outside the coverage".
  if (result.error.code === "outside-coverage") return planBasicRide(ride, basic, "outside-coverage", basicOptions);
  // Our router is down: a labelled basic route beats "No route yet". If the
  // basic service fails too, the rider sees our router's own error.
  if (ROUTER_DOWN_CODES.has(result.error.code) && ride.request.discovery === undefined) {
    const fallback = await planBasicRide(ride, basic, "router-down", basicOptions);
    return fallback.ok ? fallback : result;
  }
  return result;
}

/** Plan failures that mean our own router could not answer at all. */
const ROUTER_DOWN_CODES: ReadonlySet<string> = new Set(["provider-unavailable", "provider-timeout", "network"]);

let sharedBasicRouter: { readonly key: string; readonly router: ValhallaRouter } | null = null;
const sharedCoverage = new Map<string, () => Promise<CoverageBox | null>>();

function basicRouterFor(deps: PlanServiceDeps, env: Readonly<Record<string, string | undefined>>): ValhallaRouter | null {
  if (deps.basicRouter !== undefined) return deps.basicRouter;
  if (deps.provider !== undefined || fixturePlanModeFromEnv(env) !== null) return null;
  const key = env["STADIA_API_KEY"]?.trim() ?? "";
  if (sharedBasicRouter?.key !== key) sharedBasicRouter = { key, router: createValhallaRouter({ env }) };
  return sharedBasicRouter.router;
}

/** One cached `/info` reader per router address, shared across requests. */
function coverageFromEnv(env: Readonly<Record<string, string | undefined>>): () => Promise<CoverageBox | null> {
  const baseUrl = graphHopperUrlFromEnv(env);
  let reader = sharedCoverage.get(baseUrl);
  if (reader === undefined) {
    reader = engineCoverage({ baseUrl });
    sharedCoverage.set(baseUrl, reader);
  }
  return reader;
}

/** Why the rider's own ride is not in the answer: today's roads or the change do not allow it, or nobody could say. */
type NotKept = "left" | "unanswered";

/** Said on every ride of an answer that should have been the rider's own and is not. */
const NOT_KEPT: Readonly<Record<NotKept, RouteWarning>> = {
  left: { id: "ride:not-kept", code: "kept-line-left", severity: "warning", message: "Your ride could not be kept with that change, so this is another one." },
  unanswered: { id: "ride:not-kept", code: "kept-line-unanswered", severity: "warning", message: "Your ride could not be checked just now, so this is another one." },
};

/** The rider's own ride with its stops as they are now, or why it cannot be had; then the ride is planned as before. `null` when none was sent. */
async function keepRide(request: ProviderRouteRequest, provider: RouteCandidateProvider, signal: AbortSignal): Promise<ProviderCandidate | NotKept | null> {
  if (request.keepLine === undefined) return null;
  try {
    const wayThrough: WayThrough = async (from, stop, to) => (await provider.candidates({
      ...fixedRequest(request), requestId: `${request.requestId}:stop`, origin: from, destination: to, stops: [stop],
    }, signal)).candidates[0]?.geometry ?? null;
    const ride = await rideWithStops(request.keepLine, request.stops, wayThrough);
    if (ride === null) return "left";
    const follow = async (along: RideWithStops): Promise<ProviderCandidate | null> =>
      (await provider.candidates({ ...followRideRequest(request, along), requestId: `${request.requestId}:kept` }, signal)).candidates[0] ?? null;
    const own = await follow(ride);
    // Turned round, a one-way street can add a dead end the ride never had. Cut off, it is the rider's ride again.
    // One it had all along is a place the rider goes to.
    const rest = own === null || request.stops.length > 0 || countDeadEndSpurs(request.keepLine) > 0 ? null : rideWithoutDeadEnds(own.geometry);
    if (own === null) return "left";
    if (rest === null) return own;
    const mended = await follow({ line: rest, stopsAlong: [] }).catch(() => null);
    if (signal.aborted) throw signal.reason;
    return mended !== null && countDeadEndSpurs(mended.geometry) === 0 ? mended : own;
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    return ROUTER_DOWN_CODES.has(normalizePlanFailure(error, false).code) ? "unanswered" : "left";
  }
}

async function planRideAttempt(
  input: PlanRideInput,
  deps: PlanServiceDeps = {},
  /** This is already the second try from a moved start: there is no third. */
  startMoved = false,
): Promise<PlanServiceResult> {
  const parsed = parseRoutePlanRequestBody(input);
  if (!parsed.ok) return { ok: false, error: validationFailure(parsed.issues) };

  if (parsed.value.request.profile === "hike") return planHike(parsed.value, deps);

  const versions = deps.versions ?? DEFAULT_PLAN_VERSIONS;
  const provider = boundedRouteProvider(deps.provider ?? graphHopperProviderFromEnv(deps.env ?? process.env));
  const knownRoads = deps.knownRoads ?? knownRoadsFromEnv(deps.env ?? process.env);
  const signal = deps.signal ?? new AbortController().signal;
  const fixture =
    deps.provider === undefined
      ? fixturePlanModeFromEnv(deps.env ?? process.env)
      : null;

  const includeAlternatives = parsed.value.options?.includeAlternatives ?? parsed.value.request.options.includeAlternatives;
  // No alternatives is the progressive first answer: one lane and canonical gates.
  const fullPlan = includeAlternatives;
  const intent = pipelineIntentFromRequest(parsed.value.request);
  const riderEnv = deps.env ?? process.env;
  const riderEnabled = riderEnv["OGV_RIDER_MODES"] !== "off" && fixture === null;
  // A-to-B in one wave (RM-4): the full plan of a plain A-to-B ride sends its
  // whole search at once, at most seven single-route calls, and picks once.
  const oneWave = fullPlan && riderEnabled && waveApplies(parsed.value.request);
  const pickMode = ridePickMode(parsed.value.request.options);
  let wave: { readonly all: readonly WaveCandidate[]; readonly calls: number } | null = null;
  let source: Awaited<ReturnType<typeof candidateSource>>;
  // A Curvy or Dirt loop steered by the prize index (`prizeLoopFor`).
  let prizeLoopPlanned = false;
  // Atlas tours string known gravel roads together. They run for dirt loops
  // only, on their own router-call budget (default 2, at most 4) so they never
  // starve the phase 1 knee search.
  const atlas = deps.gravelAtlas ?? gravelAtlasFromEnv(riderEnv);
  let atlasReport: FunGeneratorReport | null = null;
  let atlasConsidered = 0;
  const atlasCallBudget = Math.max(0, Math.min(4, Number.isSafeInteger(Number(riderEnv["OGV_ATLAS_CALLS"])) && (riderEnv["OGV_ATLAS_CALLS"] ?? "").trim() !== "" ? Number(riderEnv["OGV_ATLAS_CALLS"]) : 2));
  const atlasEnabled = fullPlan && riderEnabled && atlasCallBudget > 0 && riderEnv["OGV_DIRT_LOOP_GENERATORS"] === "on" && loopDirtTarget(parsed.value.request) > 0 && parsed.value.request.stops.length === 0;
  // A tour is held to the planner's own gate, which is only ready once the
  // first loops are in; a tour found sooner waits for it here.
  let checkTour!: (gate: FunCandidateVerifier) => void;
  const tourGate = new Promise<FunCandidateVerifier>((resolve) => { checkTour = resolve; });
  const findTours = async (production: readonly ProductionRoute[], early = false): Promise<FunGeneratorReport | null> => {
    const { request } = parsed.value;
    if (!atlasEnabled || request.discovery === undefined) return null;
    const radius = (request.discovery.targetMinutes + request.discovery.toleranceMinutes) * 60 * 8 / 2;
    const corridors = corridorsInReachableEllipse(atlas, request.origin, request.destination, radius, "dirt");
    atlasConsidered = corridors.length;
    const calls = early ? atlasCallBudget * 2 : atlasCallBudget;
    return runFunGenerators({
      context: { request, production, paceMetersPerSecond: EARLY_TOUR_PACE_METERS_PER_SECOND },
      generators: createAtlasGenerators(corridors, calls), provider,
      budget: { maxProviderCalls: calls, deadlineMs: early ? EARLY_TOUR_DEADLINE_MS : ATLAS_DEADLINE_MS },
      firstOnly: early,
      allocation: "fixed", signal, duplicateSimilarityThreshold: ROUTE_POLICY.duplicateSimilarityThreshold,
      verify: async candidate => (await tourGate)(candidate),
    });
  };
  let earlyTours: Promise<FunGeneratorReport | null> | null = null;
  let earlySweeps: readonly BalancedSweep[] | undefined;
  // A ride whose stops or time changed: that same ride, looked for beside the others.
  const keptAnswer = fixture === null ? keepRide(parsed.value.request, provider, signal) : Promise.resolve(null);
  const keptRide = keptAnswer.then((answer) => (typeof answer === "string" ? null : answer));
  // Read further down; a plan that ends before that must not leave it unhandled.
  keptRide.catch(() => undefined);
  if (oneWave) {
    const request = parsed.value.request;
    const graph = provider.graph === undefined ? null : await provider.graph(signal);
    if (signal.aborted) throw signal.reason;
    const capabilities = provider.capabilities();
    const ownProfile = resolveLanes({ capabilities, intent, requestedProfile: request.profile, includeAlternatives: false })[0]?.profile ?? request.profile;
    const fastestProfile = capabilities.profiles.length === 0 || capabilities.profiles.includes("motorcycle_fastest") ? "motorcycle_fastest" : request.profile;
    const detours = pickMode === "time" ? [] : prizeTripDetours({
      index: deps.prizeIndex ?? prizeIndexFromEnv(riderEnv), origin: request.origin, destination: request.destination, kind: pickMode,
    });
    const members = waveMembers({ request, ownProfile, fastestProfile, graph, detours, profiles: capabilities.profiles, supportsAlternatives: capabilities.supportsAlternatives });
    const answers = await runWave(members, provider, signal);
    const all = waveCandidates(answers);
    wave = { all, calls: members.length };
    const lanes: LaneDiagnostic<PlanServiceError>[] = answers.map(answer => {
      const failure = answer.error === null ? null : normalizePlanFailure(answer.error, signal.aborted);
      return {
        // The reference keeps the baseline lane's name: its refusal explains a plan with no route.
        laneId: answer.member.role === "fastest" ? "baseline-efficient" : `wave-${answer.member.role}`,
        profile: answer.member.request.profile,
        outcome: answer.error === null ? "ok" : "failed",
        candidateCount: answer.candidates.length,
        note: failure === null ? "ok" : `rejection:${failure.code}`,
        failure,
      };
    });
    source = { ok: true, candidates: all.map(entry => entry.candidate), lanes };
  } else if (!fullPlan && (await keptRide) !== null) {
    source = { ok: true, candidates: [(await keptRide)!], lanes: [] };
  } else {
    const foundLoop = riderEnabled ? await reachableLoopFor(parsed.value.request, deps.prizeIndex ?? prizeIndexFromEnv(riderEnv), provider, signal) : null;
    const prizeLoop = fullPlan || foundLoop?.country === true || foundLoop?.cut === true ? foundLoop : null;
    const throughStops = parsed.value.request.discovery !== undefined && parsed.value.request.stops.length > 0;
    if ((prizeLoop !== null || throughStops) && provider.graph !== undefined) {
      // The connected-road rule is only sent to a graph known to carry
      // `og_through`: read what the graph carries first (once per provider).
      await provider.graph(signal);
      if (signal.aborted) throw signal.reason;
    }
    const loopRequest = parsed.value.request;
    prizeLoopPlanned = prizeLoop !== null && loopRequest.discovery !== undefined;
    // "Some gravel" takes the atlas tours as well (12 towns, 2026-12-23: 6 to 11
    // miles of gravel where the prize lanes found 0 to 4), asked beside the
    // lanes so the rider does not wait for one after the other. A Curvy or Dirt
    // prize loop goes without: on the 18 bench loops (2026-12-13) no tour was
    // ever picked or won, and each cost two router calls.
    if (prizeLoop?.kind === "mixed" && atlasEnabled) {
      earlyTours = findTours([], true);
      // Read further down; a plan that ends before that must not leave it unhandled.
      earlyTours.catch(() => undefined);
    }
    const plainSource = () => candidateSource({
      fixture, provider,
      request: { ...loopRequest, options: { ...loopRequest.options, includeAlternatives } },
      intent, includeAlternatives, signal,
    });
    const lanesAsked = candidateSource({
      fixture,
      provider,
      // A prize loop runs the two lanes that held every bench win (`prizeLoopLanes`).
      ...(prizeLoopPlanned && fullPlan ? {
        ...(prizeLoop?.kind === "mixed" ? { dirtLane: { share: MIXED_LOOP_DIRT_SHARE, ...(prizeLoop.dirtPrize === undefined ? {} : { prize: prizeLoop.dirtPrize }) } } : {}),
        lanesOverride: prizeLoopLanes(resolveLanes({ capabilities: provider.capabilities(), intent, requestedProfile: loopRequest.profile, includeAlternatives })),
      } : {}),
      request: prizeLoop === null || loopRequest.discovery === undefined
        ? { ...loopRequest, options: { ...loopRequest.options, includeAlternatives } }
        : {
            ...loopRequest,
            discovery: { ...loopRequest.discovery, prize: prizeLoop.prize },
            // Every prize loop but a dirt one asks for the bends the way the bench did.
            options: { ...loopRequest.options, includeAlternatives, ...(prizeLoop.kind !== "dirt" ? { curvePressure: "strong" as const } : {}) },
          },
      intent,
      // An explicit request-level option wins; the provider-level flag is the
      // fallback because that is the one the browser sets today (`OGV-D-211`).
      includeAlternatives,
      signal,
    });
    // A Balanced loop's curve searches do not depend on what the lanes find, so
    // they go with them, next in line; the rider used to wait for one and then
    // the other.
    if (fullPlan && prizeLoop?.country === true && loopRequest.keepLine === undefined && sweepsApply(loopRequest)) {
      earlySweeps = startBalancedSweeps(loopRequest, provider, RIDER_SEARCH_CALLS, AbortSignal.any([signal, AbortSignal.timeout(EARLY_SWEEP_DEADLINE_MS)]));
    }
    source = await lanesAsked;
    // Three good ways can all come back too long or too short, where the hills
    // leave few roads (Berkeley Springs, 2026-12-27: 101 and 175 minutes for 2
    // hours). Then the plain search's many ways are asked as well.
    if (prizeLoopPlanned && fullPlan && loopRequest.discovery !== undefined && source.ok && source.candidates.length > 0 &&
      !signal.aborted && !anyOnTime(source.candidates, loopRequest.discovery)) {
      const plain = await plainSource();
      if (plain.ok) source = { ...source, candidates: [...source.candidates, ...plain.candidates], lanes: [...source.lanes, ...plain.lanes] };
    }
    // A start the connected-road rule cannot leave (a long dead end) gets the
    // plain search instead of no loop at all.
    if (prizeLoopPlanned && !signal.aborted && (source.ok ? source.candidates.length === 0 : !ROUTER_DOWN_CODES.has(source.error.code))) {
      prizeLoopPlanned = false;
      source = await plainSource();
    }
    // No loop of that length passes the stops: the stops matter more, so they are ridden as they are.
    if (throughStops && !signal.aborted && (source.ok ? source.candidates.length === 0 : !ROUTER_DOWN_CODES.has(source.error.code))) {
      const asPlaced: ProviderRouteRequest = { ...loopRequest, options: { ...loopRequest.options, includeAlternatives } };
      delete (asPlaced as { discovery?: unknown }).discovery;
      source = await candidateSource({ fixture, provider, request: asPlaced, intent, includeAlternatives, signal });
    }
  }
  const kept = await keptRide;
  if (!source.ok && kept === null) return { ok: false, error: source.error };
  if (!source.ok) source = { ok: true, candidates: [], lanes: [] };
  let candidates = kept === null || source.candidates.includes(kept) ? source.candidates : [kept, ...source.candidates];
  let laneDiagnostics = source.lanes;
  const balancedFun = riderEnabled && parsed.value.request.options.roadCharacter === "balanced" && !seeksDirt(parsed.value.request.options);
  const requestOptions = parsed.value.request.options;
  // Geometry fun selection is Curvy-only. In the 2026-10-25 benchmark it
  // regressed Balanced (Jim Thorpe loop 9.48 -> 5.89 curvy mi, Bethlehem
  // 5.09 -> 4.11, Reading 10.19 -> 8.92), so Balanced and Fast keep the
  // previous Best Ride selection. Authored/dirt modes keep their objectives.
  const geometryFun = riderEnabled && requestOptions.roadCharacter === "curvy" &&
    !seeksDirt(requestOptions) && requestOptions.bike?.category !== "dual-sport" &&
    parsed.value.request.sketch === undefined && parsed.value.request.shaping.length === 0 &&
    parsed.value.request.stops.length === 0 && (parsed.value.request.roadSpans?.length ?? 0) === 0;
  let riderCalls = 0;
  let riderFactor: number | undefined;
  let riderTrials: readonly (WaveTrial | import("@/application/planner/rider-mode-search").RiderModeTrial)[] = [];
  let overBudgetLine: readonly Coordinate[] | null = null;
  let fallbackLine: readonly Coordinate[] | null = null;
  let longerRide: { readonly than: readonly Coordinate[]; readonly message: string } | null = null;


  // Lane A (ROUTE-INTELLIGENCE-PROVIDER-MESH §6): closures and legal access,
  // fetched once per plan for the candidates' corridor inside a strict
  // deadline, then checked per candidate. A source that did not answer leaves
  // closures unknown and says so; it never reads as clear.
  const roadAuthority = deps.roadAuthority === undefined
    ? roadAuthorityFromEnv(deps.env ?? process.env)
    : deps.roadAuthority;
  const assessRoads = requestRoadAssessments(roadAuthority, signal);
  let roads = await assessRoads(candidates);
  if (signal.aborted) throw signal.reason;
  // Verdicts depend on the current assessment as its corridor grows. The
  // pipeline copies candidates, so cache by the actual line within a snapshot.
  const verdicts = new WeakMap<NonNullable<typeof roads>, Map<string, RoadAuthorityVerdict>>();
  const roadVerdict = (candidate: ProviderCandidate): RoadAuthorityVerdict | null => {
    if (roads === null) return null;
    let byLine = verdicts.get(roads);
    if (byLine === undefined) { byLine = new Map(); verdicts.set(roads, byLine); }
    const key = JSON.stringify(candidate.geometry);
    let verdict = byLine.get(key);
    if (verdict === undefined) { verdict = roads.evaluate(candidate.geometry); byLine.set(key, verdict); }
    return verdict;
  };
  const catalogueEvidence = memoizedKnownRoadEvidence(knownRoads);
  // "Which way?" is a preference on a loop's answer: the engine is asked for
  // that bearing, and the returned line is ranked against it here. Measuring
  // from the start the loop actually uses (the request's origin, not the
  // intent's start, which a sketch may have moved) keeps the two in step.
  const loopDiscovery = parsed.value.request.discovery;
  const loopHeading: LoopHeadingPreference | undefined =
    loopDiscovery?.headingDegrees === undefined
      ? undefined
      : { origin: parsed.value.request.origin, headingDegrees: loopDiscovery.headingDegrees };

  const loopFloorSeconds = loopDiscovery === undefined ? null : (loopDiscovery.targetMinutes - loopDiscovery.toleranceMinutes) * 60;
  let spurMode: "reject" | "warn" = "reject";
  // A dead end the rider's own ride had all along was seen and kept: it is told, not refused.
  const ownDeadEnd = kept !== null && countDeadEndSpurs(parsed.value.request.keepLine ?? []) > 0 ? kept.geometry : null;
  const rank = (
    from: readonly ProviderCandidate[],
    verdictFor: (candidate: ProviderCandidate) => RoadAuthorityVerdict | null = roadVerdict,
    leadFirst = false,
  ) => runCandidatePipeline({
    candidates: loopDiscovery === undefined ? from : nearTheTimeAsked(from, loopDiscovery.targetMinutes, leadFirst),
    ...(leadFirst ? { leadCandidate: 0 } : {}),
    intent,
    policy: ROUTE_POLICY,
    ...(balancedFun ? { recommendationDetourCap: oneWave ? rideBudgetFactor(requestOptions.rideBudget) : BALANCED_DETOUR_CAP } : {}),
    ...(geometryFun ? {
      // A loop's time is the rider's budget, not a detour: minutes inside the
      // asked-for window cost nothing, as in the Curvy loop search.
      candidateValueFor: (_candidate, source, fastestSeconds, reference) => geometryFunRecommendation(source, loopFloorSeconds === null ? fastestSeconds : Math.max(fastestSeconds, loopFloorSeconds), reference, requestOptions.traffic === "protect-ride"),
      recommendationDetourCap: oneWave ? rideBudgetFactor(requestOptions.rideBudget) : 1.35,
      // Curvy uses the actual fastest eligible ETA, across lanes.
      recommendationProfile: undefined,
    } : {}),
    // What the engine knows about the roads under each line: surface mix, the
    // backroad share and curvature (M3, OGV-D-263).
    evidenceFor: (candidate) => {
      const verdict = verdictFor(candidate);
      return {
        ...engineRoadEvidence(candidate.roadSummary, intent.surface?.preference ?? "mixed"),
        // Time in towns (owner 2026-11-13: a Hatboro loop ran into Philadelphia
        // because suburb and countryside scored alike). Fast keeps its old
        // ranking: there the quicker road through town is the point.
        ...(intent.roadCharacter === "efficient" ? {} : engineUrbanFrictionEvidence(candidate.roadSummary)),
        ...catalogueEvidence(candidate.geometry),
        ...(verdict === null ? {} : { closures: verdict.evidence.closures, access: verdict.evidence.access }),
      };
    },
    additionalEligibilityFor: (candidate) => {
      const verdict = verdictFor(candidate);
      const riderVerdict = riderEnabled ? riderRoadEligibility(candidate, parsed.value.request.options) : { eligible: true, failures: [], warnings: [] };
      // A route that rides down a dead-end road and back is declined while any
      // other route exists (see `rankPool` for the last-resort case).
      const spurVerdict = riderEnabled ? deadEndSpurEligibility(candidate, parsed.value.request, ownDeadEnd !== null && sameLine(candidate.geometry, ownDeadEnd) ? "warn" : spurMode) : { eligible: true, failures: [], warnings: [] };
      return {
        eligible: riderVerdict.eligible && spurVerdict.eligible && (verdict?.failures.length ?? 0) === 0,
        failures: [...riderVerdict.failures, ...spurVerdict.failures, ...(verdict?.failures ?? [])],
        warnings: [...(verdict?.warnings ?? []), ...spurVerdict.warnings, ...((candidate.roadSummary?.tollMeters ?? 0) > 0 ? [HAS_TOLL] : [])],
      };
    },
    // A loop's ride time is its budget (OGV-D-262): the discovery request is
    // only ever sent for a loop, so this never touches point-to-point planning.
    ...(loopDiscovery === undefined
      ? {}
      : { discoveryTimebox: loopDiscovery }),
    ...(loopHeading === undefined ? {} : { loopHeading }),
    constraintContext: constraintContextFromRequest(parsed.value.request),
    // Each candidate is measured against its own returned line: a span verdict
    // belongs to the route that was actually produced (06 §8).
    constraintContextFor: (candidate): ConstraintContext => ({
      ...constraintContextFromRequest(parsed.value.request),
      spanEvaluations: spanEvaluationsFor(parsed.value.request, candidate.geometry),
    }),
    // Trace adherence is measured per candidate against the corridor the client
    // resolved (06 §18). The builder always sends it, fitted to the wire budget
    // (OGV-D-285); only an older client leaves the anchors as the reference — a
    // coarser measurement of the same drawing, never a missing trace.
    ...(parsed.value.request.sketch === undefined
      ? {}
      : {
          sketch: {
            corridor:
              parsed.value.request.sketch.corridor ??
              parsed.value.request.sketch.anchors,
            slackMeters: parsed.value.request.sketch.slackMeters,
          },
        }),
  });
  const eligibleFrom = (from: readonly ProviderCandidate[], checked = rank(from)): ProviderCandidate[] => {
    const dropped = new Set(checked.diagnostics.flatMap(entry =>
      entry.candidateIndex !== null && (entry.stage === "normalize" || entry.stage === "eligibility") ? [entry.candidateIndex] : [],
    ));
    return from.filter((_candidate, index) => !dropped.has(index));
  };
  // The whole pool is ranked strictly: a route that retraces a dead-end road is
  // dropped. Only when that leaves nothing is the best of them kept, with a
  // warning, so a rider with no spur-free option still gets a route and the truth.
  const rankPool = (from: readonly ProviderCandidate[]): ReturnType<typeof rank> => {
    const strict = rank(from);
    if (strict.candidates.length > 0 || !strict.diagnostics.some(entry => entry.eligibilityCode === "dead-end-spur")) return strict;
    spurMode = "warn";
    try { return rank(from); } finally { spurMode = "reject"; }
  };
  await breathe();
  let pipeline = rankPool(candidates);
  checkTour(async candidate => {
    const own = await assessRoads([candidate]);
    const checked = rank([candidate], value => own?.evaluate(value.geometry) ?? null);
    return checked.candidates[0] === undefined ? { eligible: false, codes: checked.diagnostics.flatMap(item => item.eligibilityCode === undefined ? [] : [item.eligibilityCode]) } : { eligible: true, measurement: funRouteMeasurement(checked.candidates[0]) };
  });
  if (pipeline.candidates.length > 0 && earlyTours === null && !prizeLoopPlanned) {
    atlasReport = await findTours(pipeline.candidates.map((candidate, index) => ({ id: `production:${index}`, geometry: candidate.geometry, measurement: funRouteMeasurement(candidate) })));
    riderCalls += atlasReport?.providerCallsUsed ?? 0;
    if (atlasReport !== null && atlasReport.pool.length > 0) {
      candidates = [...candidates, ...atlasReport.pool.map(entry => entry.candidate)];
      roads = await assessRoads(candidates); pipeline = rankPool(candidates);
    }
  }
  let riderKneeSelected = false;
  // The rider-mode route the current pipeline leads with, so a late closure
  // answer can rebuild the same choice (see "settle" below).
  let preferredRoute: { readonly candidate: ProviderCandidate; readonly others: readonly ProviderCandidate[] } | null = null;
  // The Mixed gravel lead must stay first when the choice is rebuilt later
  // (traffic refinement, a late closure answer); a Curvy rebuild would
  // otherwise hand the pick back to the bend ranking.
  let preferredLeads = false;
  const rebuildPreferred = (
    preferred: ProviderCandidate,
    others: readonly ProviderCandidate[],
    verdictFor?: (candidate: ProviderCandidate) => RoadAuthorityVerdict | null,
  ): typeof pipeline | null => preferredLeads ? preferBestRide(preferred, others, verdictFor) : adoptRiderRoute(preferred, others, verdictFor);
  // A rider-mode route leads the plan as Best Ride, but the rider keeps the
  // other choices (Fastest, alternatives) to compare it against.
  const preferBestRide = (
    preferred: ProviderCandidate,
    others: readonly ProviderCandidate[],
    verdictFor?: (candidate: ProviderCandidate) => RoadAuthorityVerdict | null,
  ): typeof pipeline | null => {
    // The pick leads the choices, so diversity fills the other slots around it
    // instead of dropping it and leaving the rider one route with nothing to
    // compare (live QA 2026-12-13: Backroads and Dirt OK loops came back alone).
    const merged = rank([preferred, ...others.filter((candidate) => candidate !== preferred)], verdictFor, true);
    const index = merged.candidates.findIndex((candidate) => sameLine(candidate.geometry, preferred.geometry));
    if (index < 0) {
      // Not eligible in the merged rank: offer it alone, as before.
      const alone = rank([preferred], verdictFor);
      return alone.candidates.length > 0 ? alone : null;
    }
    const roles = Object.fromEntries(
      Object.entries(merged.roles).map(([role, at]) => [role, role !== "fastest" && at === index ? null : at]),
    ) as typeof merged.roles;
    return { ...merged, roles: { ...roles, "best-ride": index }, selectedIndex: index };
  };
  // With the Curvy bend ranking, a rider-mode route simply joins the pool and
  // the bend pick decides; otherwise it leads as Best Ride (phase 1 behaviour).
  const adoptRiderRoute = (
    preferred: ProviderCandidate,
    others: readonly ProviderCandidate[],
    verdictFor?: (candidate: ProviderCandidate) => RoadAuthorityVerdict | null,
  ): typeof pipeline | null => {
    if (!geometryFun || oneWave) return preferBestRide(preferred, others, verdictFor);
    const merged = rank([preferred, ...others.filter((candidate) => candidate !== preferred)], verdictFor);
    return merged.candidates.length > 0 ? merged : null;
  };
  const own = kept === null ? null : preferBestRide(kept, candidates);
  const keptLeads = kept !== null && own?.candidates.some((candidate) => sameLine(candidate.geometry, kept.geometry)) === true;
  if (keptLeads) {
    // The rider's own ride leads; no search may put another in its place.
    preferredRoute = { candidate: kept, others: candidates };
    pipeline = own; riderKneeSelected = true; preferredLeads = true;
  } else if (wave !== null && pipeline.candidates.length > 0) {
    // Pick once, after the one rank: the wave's lines that passed every hard
    // gate, inside the ride budget, the most good miles.
    const kept = new Set(eligibleFrom(candidates, pipeline));
    const pick = pickRide({
      eligible: wave.all.filter(entry => kept.has(entry.candidate)),
      reference: wave.all.find(entry => entry.member.role === "fastest")?.candidate,
      all: wave.all.map(entry => entry.candidate),
      mode: pickMode,
      budget: requestOptions.rideBudget,
      protectBusy: requestOptions.traffic === "protect-ride",
    });
    riderCalls += wave.calls;
    riderTrials = waveTrials(wave.all, pick, pickMode);
    // Efficient keeps the canonical ranking's choice, as it always has.
    const chosen = pickMode === "time" ? null : pick.chosen;
    if (chosen !== null) {
      const index = pipeline.candidates.findIndex(candidate => sameLine(candidate.geometry, chosen.candidate.geometry));
      // The rank already holds the pick: name it Best Ride without ranking again.
      // Only a pick the diversity step folded into a near-duplicate is ranked
      // once more, leading.
      const selected = index >= 0 ? (() => {
        const roles = Object.fromEntries(
          Object.entries(pipeline.roles).map(([role, at]) => [role, role !== "fastest" && at === index ? null : at]),
        ) as typeof pipeline.roles;
        return { ...pipeline, roles: { ...roles, "best-ride": index }, selectedIndex: index };
      })() : preferBestRide(chosen.candidate, candidates);
      if (selected !== null) {
        preferredRoute = { candidate: chosen.candidate, others: candidates };
        pipeline = selected; riderKneeSelected = true;
        riderFactor = chosen.member.factor;
        if (pick.overBudget) overBudgetLine = chosen.candidate.geometry;
        if (pick.fellBackToFastest) fallbackLine = chosen.candidate.geometry;
        if (pick.longer !== null && pickMode !== "time") longerRide = { than: chosen.candidate.geometry, message: longerRideMessage(pick.longer, pickMode) };
      }
    }
  } else if (fullPlan && riderEnabled && pipeline.candidates.length > 0) {
    // Loops, and any ride the wave does not cover, keep main's envelope searches.
    const eligible = eligibleFrom(candidates, pipeline);
    const picked = pipeline.candidates[pipeline.roles["best-ride"] ?? pipeline.selectedIndex ?? 0];
    const options = parsed.value.request.options;
    const curvy = options.roadCharacter === "curvy" && (options.targetUnpavedShare ?? 0) === 0 && options.surfacePreference !== "dirt-preferred";
    const result = balancedFun ? await searchBalancedEnvelope({
      request: parsed.value.request,
      candidates: eligible,
      incumbent: picked === undefined ? undefined : eligible.find(candidate => sameLine(candidate.geometry, picked.geometry)),
      ...(earlySweeps === undefined ? {} : { sweeps: earlySweeps }),
      provider, maxCalls: RIDER_SEARCH_CALLS, deadlineMs: RIDER_SEARCH_DEADLINE_MS, signal,
      screen: candidate => rank([candidate], value => roads?.evaluate(value.geometry) ?? null).candidates.length > 0,
      verify: async (proposed, searchSignal) => {
        const own = await assessRoads([...candidates, ...proposed], searchSignal);
        roads = own;
        await breathe();
        return eligibleFrom(proposed, rank(proposed, value => own?.evaluate(value.geometry) ?? null));
      },
    }) : curvy ? await searchCurvyEnvelope({
      request: parsed.value.request,
      candidates: eligible,
      incumbent: picked === undefined ? undefined : eligible.find(candidate => sameLine(candidate.geometry, picked.geometry)),
      provider, sweepCalls: Math.min(CURVY_SWEEP.length, RIDER_SEARCH_CALLS), deadlineMs: RIDER_SEARCH_DEADLINE_MS, signal,
      screen: candidate => rank([candidate], value => roads?.evaluate(value.geometry) ?? null).candidates.length > 0,
      verify: async (proposed, searchSignal) => {
        const own = await assessRoads([...candidates, ...proposed], searchSignal);
        roads = own;
        await breathe();
        return eligibleFrom(proposed, rank(proposed, value => own?.evaluate(value.geometry) ?? null));
      },
    }) : await searchRiderEnvelope({
      request: parsed.value.request,
      baselineRequest: { ...parsed.value.request, profile: "motorcycle_fastest" },
      candidates: eligible,
      incumbent: picked === undefined ? undefined : eligible.find(candidate => sameLine(candidate.geometry, picked.geometry)),
      provider, maxCalls: Math.min(3, RIDER_SEARCH_CALLS), sweepCalls: dirtSweepCalls(riderEnv), deadlineMs: RIDER_SEARCH_DEADLINE_MS, signal,
      screen: candidate => rank([candidate], value => roads?.evaluate(value.geometry) ?? null).candidates.length > 0,
      verify: async (proposed, searchSignal) => {
        const own = await assessRoads([...candidates, ...proposed], searchSignal);
        roads = own;
        await breathe();
        return eligibleFrom(proposed, rank(proposed, value => own?.evaluate(value.geometry) ?? null));
      },
    });
    riderCalls += result.calls;
    riderTrials = result.trials;
    if (result.candidate !== null) {
      await breathe();
      const selected = adoptRiderRoute(result.candidate, candidates, candidate => roads?.evaluate(candidate.geometry) ?? null);
      if (selected !== null) {
        preferredRoute = { candidate: result.candidate, others: candidates };
        candidates = [result.candidate, ...candidates]; pipeline = selected; riderKneeSelected = true;
        const factor = result.candidate.providerMetadata?.["riderModeFactor"];
        riderFactor = typeof factor === "number" ? factor : undefined;
      }
    }
  }
  // Mixed asks a loop for some dirt, half of Dirt OK's share (DESIGN.md), but
  // Balanced picks on bends alone and led with a paved loop even when a gravel
  // one had been found (live QA 2026-12-13: 1% unpaved; owner 2026-12-23: three
  // paved rides for "Some gravel"). The loop with the most of it, up to that
  // share, leads; the paved pick stays one of the choices.
  // A loop with a chosen direction keeps the heading ranking's pick. A rider who
  // asked for bends or backroads first only gets an atlas tour put ahead of them.
  // The rider's own ride is not a pick to improve on.
  if (!keptLeads && fullPlan && riderEnabled && loopHeading === undefined && requestOptions.surfacePreference === "mixed" && loopDirtTarget(parsed.value.request) > 0 && parsed.value.request.stops.length === 0) {
    const { discovery } = parsed.value.request;
    const want = loopDirtTarget(parsed.value.request);
    if (earlyTours !== null) {
      // Only read now, so the tours were looked for while the rest was planned.
      atlasReport = await earlyTours;
      riderCalls += atlasReport?.providerCallsUsed ?? 0;
      if (atlasReport !== null && atlasReport.pool.length > 0) {
        candidates = [...candidates, ...atlasReport.pool.map(entry => entry.candidate)];
        roads = await assessRoads(candidates);
      }
      if (signal.aborted) throw signal.reason;
    }
    const gravelOf = (candidate: ProviderCandidate): number => Math.min(want, observedUnpavedShare(candidate) ?? 0) * candidate.distanceMeters;
    const inTime = (candidate: ProviderCandidate): boolean => discovery !== undefined && Math.abs(candidate.durationSeconds / 60 - discovery.targetMinutes) <= discovery.toleranceMinutes;
    const pool = requestOptions.roadCharacter === "balanced" ? eligibleFrom(candidates) : (atlasReport?.pool ?? []).map(entry => entry.candidate);
    const gravel = pool.filter(candidate => inTime(candidate) && gravelOf(candidate) >= MIXED_LOOP_MIN_GRAVEL_METERS)
      .sort((a, b) => gravelOf(b) - gravelOf(a))[0];
    const shownLine = pipeline.candidates[pipeline.roles["best-ride"] ?? pipeline.selectedIndex ?? 0]?.geometry;
    const shown = shownLine === undefined ? undefined : candidates.find(candidate => sameLine(candidate.geometry, shownLine));
    if (gravel !== undefined && (shown === undefined || gravelOf(shown) < gravelOf(gravel) * (requestOptions.roadCharacter === "balanced" ? 0.5 : 0) || gravelOf(shown) < MIXED_LOOP_MIN_GRAVEL_METERS)) {
      await breathe();
      const selected = preferBestRide(gravel, candidates, candidate => roads?.evaluate(candidate.geometry) ?? null);
      if (selected !== null && selected.candidates.length > 1) {
        preferredRoute = { candidate: gravel, others: candidates };
        pipeline = selected; riderKneeSelected = true; preferredLeads = true;
      }
    }
  }
  if (!riderKneeSelected && source.fastFirst === true && pipeline.candidates.length < 2) {
    // The profiles converged on one ride: ask the engine for alternatives to
    // the rider's own character, and rank everything together.
    const more = await candidateSource({
      fixture,
      provider,
      request: parsed.value.request,
      intent,
      includeAlternatives: true,
      signal,
      lanesOverride: [ALTERNATIVES_LANE(parsed.value.request.profile)],
    });
    if (more.ok && more.candidates.length > 0) {
      candidates = [...candidates, ...more.candidates];
      laneDiagnostics = [...laneDiagnostics, ...more.lanes];
      // The alternatives may leave the first corridor; the feeds are cached.
      roads = await assessRoads(candidates);
      pipeline = rankPool(candidates);
    }
  }
  if (fullPlan && riderEnabled && kept === null && riderEnv["OGV_TRAFFIC_LIVE_AVOID"] !== "off" && pipeline.candidates.length > 0) {
    const index = pipeline.roles["best-ride"] ?? 0;
    const chosen = pipeline.candidates[index]!;
    const refined = await refineRiderTraffic({ request: { ...parsed.value.request, profile: chosen.provider.profile, options: { ...parsed.value.request.options, riderModeFactor: riderFactor } }, candidate: { ...chosen, providerId: chosen.provider.providerId, profile: chosen.provider.profile }, provider, sample: riderTrafficSampler(riderEnv), signal });
    if (refined !== null) {
      const ownRoads = await assessRoads([refined]);
      const others = pipeline.candidates.filter((_, at) => at !== index).map((kept) => candidates.find((candidate) => sameLine(candidate.geometry, kept.geometry))).filter((candidate): candidate is ProviderCandidate => candidate !== undefined);
      await breathe();
      const refinedPipeline = rebuildPreferred(refined, others, candidate => candidate === refined ? ownRoads?.evaluate(candidate.geometry) ?? null : roadVerdict(candidate));
      if (refinedPipeline !== null) { pipeline = refinedPipeline; preferredRoute = { candidate: refined, others }; }
    }
  }

  // Settle: a route is not ready while its own closure/access check is still
  // loading. When a shown route crosses an area whose answer missed the
  // plan's deadline (an uncached corridor), wait for that answer once, inside
  // a bound, and rebuild the same choice with it so a closed or illegal road
  // is dropped. Routes whose check already answered (cached areas) never
  // wait. A check that still does not answer stays "Closure check did not
  // answer" on the route; it never reads as clear.
  if (pipeline.candidates.length > 0 && assessRoads.pending(pipeline.candidates)) {
    const settled = await assessRoads.settle(pipeline.candidates, fullPlan ? ROAD_AUTHORITY_SETTLE_MS : ROAD_AUTHORITY_DEADLINE_MS);
    if (signal.aborted) throw signal.reason;
    if (settled !== null) {
      roads = settled;
      pipeline = (preferredRoute === null ? null : rebuildPreferred(preferredRoute.candidate, preferredRoute.others)) ?? rankPool(candidates);
    }
  }

  let approachNotice: { readonly accessBlocked: boolean } | null = null;
  if (pipeline.candidates.length === 0 && fixture === null && intent.shape === "destination" && candidates.length > 0
    && pipeline.diagnostics.length > 0 && pipeline.diagnostics.every(entry => entry.code === "ineligible"
      && entry.eligibilityCode !== undefined && ROAD_AUTHORITY_ELIGIBILITY_CODES.has(entry.eligibilityCode))) {
    const approaches = candidates.map(candidate => {
      const verdict = approachBlocksFor(candidate, roadVerdict(candidate));
      return { verdict, targets: verdict === null ? [] : finalApproachTargets(candidate.geometry, verdict) };
    });
    // Every candidate must fail exclusively on a located final-approach block.
    // A middle-route block or an unlocated/unknown restriction cannot authorize this fallback.
    if (approaches.every(approach => approach.targets.length > 0)) {
      const request = parsed.value.request;
      const retries = approaches.flatMap(approach => approach.targets.map(target => ({ ...approach, target })))
        .sort((a, b) => haversine(a.target, request.destination) - haversine(b.target, request.destination));
      const attempted: Coordinate[] = [];
      const retrySignal = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
      for (const retry of retries) {
        if (attempted.length >= 3 || retrySignal.aborted) break;
        if (attempted.some(point => haversine(point, retry.target) < 25)) continue;
        attempted.push(retry.target);
        try {
          const answer = await provider.candidates({
            ...request, requestId: `${request.requestId}:approach:${attempted.length}`,
            destination: retry.target, options: { ...request.options, includeAlternatives: false },
          }, retrySignal);
          const proposed = answer.candidates.filter(candidate => {
            const end = candidate.geometry.at(-1);
            return end !== undefined && haversine(end, retry.target) <= 125
              && !blockedRoadOverlap(candidate.geometry, retry.verdict!);
          });
          const ownRoads = await assessRoads(proposed, retrySignal);
          const checked = rank(proposed, candidate => ownRoads?.evaluate(candidate.geometry) ?? null);
          if (checked.candidates.length === 0) continue;
          candidates = proposed;
          roads = ownRoads;
          pipeline = checked;
          approachNotice = { accessBlocked: retry.verdict!.failures.some(failure => failure.code === "access-prohibited") };
          break;
        } catch {
          if (signal.aborted) throw signal.reason;
          // An optional retry cannot replace the original blocked-road diagnosis.
        }
      }
    }
  }

  // The rider stands on a road that is shut or off-limits: plan the same ride
  // from where that road meets an open one, and say how far away that is.
  if (pipeline.candidates.length === 0 && fixture === null && candidates.length > 0 && !startMoved) {
    const request = parsed.value.request;
    const starts = candidates.map(candidate => {
      const verdict = approachBlocksFor(candidate, roadVerdict(candidate));
      return { verdict, targets: verdict === null ? [] : openStartTargets(candidate.geometry, verdict) };
    });
    if (starts.every(start => start.targets.length > 0)) {
      const attempted: Coordinate[] = [];
      const retries = starts.flatMap(start => start.targets.map(target => ({ ...start, target })))
        .sort((a, b) => haversine(a.target, request.origin) - haversine(b.target, request.origin));
      for (const retry of retries) {
        if (attempted.length >= 2 || signal.aborted) break;
        if (attempted.some(point => haversine(point, retry.target) < 50)) continue;
        attempted.push(retry.target);
        const again = await planRideAttempt({
          ...input,
          request: { ...request, origin: retry.target, ...(request.discovery === undefined ? {} : { destination: retry.target }) },
        }, deps, true).catch(() => null);
        if (signal.aborted) throw signal.reason;
        if (again === null || !again.ok) continue;
        const accessBlocked = retry.verdict!.failures.some(failure => failure.code === "access-prohibited");
        return { ...again, bundle: deepFreeze({ ...again.bundle, candidates: again.bundle.candidates.map(candidate => ({
          ...candidate,
          warnings: [...candidate.warnings, {
            id: "start:moved", code: "start-moved", severity: "warning" as const,
            message: movedStartMessage(candidate.geometry[0]!, request.origin, accessBlocked),
          }],
        })) }) };
      }
    }
  }

  if (pipeline.candidates.length === 0) {
    // Candidates the engine returned own their eligibility diagnosis. An
    // optional lane's refusal cannot explain why another lane's line was dropped.
    const baseline = laneDiagnostics.find(lane => lane.laneId === "baseline-efficient");
    const allLanesFailed = laneDiagnostics.every(lane => lane.outcome !== "ok" && lane.outcome !== "capped");
    const laneFailure = baseline?.failure
      ?? (allLanesFailed ? laneDiagnostics.find(lane => lane.failure !== null)?.failure : null);
    if (laneFailure !== undefined && laneFailure !== null) return { ok: false, error: laneFailure };
    return {
      ok: false,
      error: pipelineFailure({
        diagnostics: pipeline.diagnostics,
        providerId: fixture === null ? provider.id : FIXTURE_PROVIDER_ID,
        candidateCount: candidates.length,
        spanCount: parsed.value.request.roadSpans?.length ?? 0,
        loop: parsed.value.request.discovery !== undefined,
        roadReasons: [
          ...new Set(
            candidates.flatMap((candidate) => roadVerdict(candidate)?.failures.map((failure) => failure.message) ?? []),
          ),
        ],
      }),
    };
  }

  // Another ride in place of the rider's own is always said to be one.
  const answer = await keptAnswer;
  const inIt = kept !== null && pipeline.candidates.some((candidate) => sameLine(candidate.geometry, kept.geometry));
  const notKept = answer === null || inIt ? null : NOT_KEPT[typeof answer === "string" ? answer : "left"];
  const mapped = pipeline.candidates.map(candidate => {
    const plain = toRoutePlanCandidate(candidate);
    const base = notKept === null ? plain : { ...plain, warnings: [...plain.warnings, notKept] };
    // Nothing fitted the ride budget: the closest is offered, and says so.
    const wire = overBudgetLine !== null && sameLine(candidate.geometry, overBudgetLine) ? {
      ...base,
      warnings: [...base.warnings, {
        id: "ride:over-budget", code: "ride-over-budget", severity: "warning" as const,
        message: "No route with good roads fits inside the detour you allowed; this is the closest one.",
      }],
    } : fallbackLine !== null && sameLine(candidate.geometry, fallbackLine) ? {
      ...base,
      warnings: [...base.warnings, {
        id: "ride:over-budget", code: "ride-over-budget", severity: "warning" as const,
        message: "The roads you asked for run past the detour you allowed, so this is the quickest way.",
      }],
    } : base;
    const offered = longerRide === null || !sameLine(candidate.geometry, longerRide.than) ? wire : {
      ...wire,
      warnings: [...wire.warnings, { id: "ride:longer", code: "longer-ride", severity: "info" as const, message: longerRide.message }],
    };
    return approachNotice === null ? offered : {
      ...offered,
      warnings: [...offered.warnings, {
        id: "destination:final-approach", code: "destination-final-approach", severity: "warning" as const,
        message: finalApproachMessage(candidate.geometry.at(-1)!, parsed.value.request.destination, approachNotice.accessBlocked, parsed.value.request.destinationLabel),
      }],
    };
  });
  // The pipeline assigns roles by kept index because it mints no ids; binding
  // them here is the step that turns them into wire identities.
  const roles = bindRoles(pipeline.roles, mapped);
  const selectedRouteId = roles["best-ride"] ?? roles.fastest;
  if (selectedRouteId === null) {
    // Unreachable by construction: `assignRoles` fills `fastest` and `best-ride`
    // from the first candidate of a non-empty set. Kept as an explicit guard so a
    // future role policy that selects nothing fails closed instead of shipping a
    // bundle without a route.
    return {
      ok: false,
      error: planError(
        "constraint-conflict",
        requiredCopy("constraint-conflict"),
        true,
      ),
    };
  }

  const bundle: RoutePlanBundleWire = deepFreeze({
    policyVersion: versions.routePolicy,
    graphVersion: versions.graph,
    evidenceVersion: versions.evidence,
    // The pipeline's order is the recommendation order: 06 §14's MMR selection
    // puts the strongest distinct candidates first, so the first candidate is the
    // automatic selection.
    candidates: mapped,
    roles,
    selectedRouteId,
    selectionSource: "automatic",
  });

  if (signal.aborted) throw signal.reason;
  return {
    ok: true,
    identity: parsed.value.identity,
    bundle,
    diagnostics: {
      ...diagnosticsFor({ fixtureActive: fixture !== null, lanes: laneDiagnostics }),
      ...(riderTrials.length === 0 ? {} : { riderModes: { calls: riderCalls, trials: riderTrials } }),
      ...(atlasReport === null && atlasConsidered === 0 ? {} : { atlas: { available: atlas.availability().available, considered: atlasConsidered, calls: atlasReport?.providerCallsUsed ?? 0, probes: atlasReport?.probes.map(probe => ({ corridors: probe.sourceIds, status: probe.status, note: probe.note, adherence: probe.adherence === null ? null : Number(probe.adherence.toFixed(2)), minutes: probe.measurement === undefined ? null : probe.measurement.durationSeconds / 60, unpavedShare: (() => { const share = atlasReport?.pool.find((entry) => entry.probeId === probe.probeId)?.candidate.providerMetadata?.["observedUnpavedShare"]; return typeof share === "number" ? Number(share.toFixed(3)) : null; })() })) ?? [] } }),
    },
  };
}

/** The dirt sweep's own router budget (OGV_DIRT_SWEEP_CALLS), apart from the envelope search. */
function dirtSweepCalls(env: Readonly<Record<string, string | undefined>>): number {
  const raw = Number.parseInt(env["OGV_DIRT_SWEEP_CALLS"] ?? "", 10);
  return Number.isFinite(raw) ? Math.max(0, Math.min(MAX_DIRT_SWEEP_CALLS, raw)) : DIRT_SWEEP_CALLS;
}
