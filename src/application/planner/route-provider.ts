/**
 * The RouteCandidateProvider port (02-ARCHITECTURE-CONTRACT §10,
 * 06-ROUTING-AND-DECISION-ENGINE §2–§4).
 *
 * The core rule of the routing engine is **providers generate paths; OpenGravel
 * determines whether they are valid, useful, distinct and worth showing**. This
 * port is that boundary, and it is deliberately narrow:
 *
 * - a provider **proposes** candidates — it never returns "Best Ride", never
 *   scores, never assigns a role, never decides eligibility, and never returns
 *   rider-facing copy;
 * - a provider answers one request with plain data: full-resolution geometry
 *   plus honest metrics, so the application layer owns normalization,
 *   eligibility, enrichment, scoring, diversity, roles and warnings;
 * - a provider is addressed by its own `id` and reports its own
 *   provider-internal profile ids, so nothing outside the adapter has to know
 *   how a given engine names its models.
 *
 * ## Cancellation contract
 *
 * Every implementation MUST pass the caller's `signal` into every network call
 * it makes (fetch, worker message, timer that outlives the call) and MUST
 * reject with the abort reason once the signal aborts — a cancelled plan must
 * not leave work running behind a response nobody will read. The application
 * layer owns the `AbortController`; this port only carries the signal.
 */

import type {
  Coordinate,
} from "@/domain/ride/types";
import type { RouteEvidence, RouteInstruction, RouteScore, RouteWarning, SpeedLimitSpan } from "@/domain/route/types";
import {
  MAX_SKETCH_REQUEST_ANCHORS,
  type SketchEndpoints,
  type SketchEndpointPolicy,
  type SketchTopologyHintKind,
} from "@/domain/sketch/types";

/** What one provider can do, in its own vocabulary (§3, §6). */
export interface ProviderCapabilities {
  /** Provider-internal profile ids this deployment can serve. */
  readonly profiles: readonly string[];
  readonly supportsAlternatives: boolean;
  readonly supportsAvoidPolygons: boolean;
}

/** One factor of `06 §4`'s lane policy a provider answer carries (06 §3). */
export interface ProviderRouteOptions {
  readonly includeAlternatives: boolean;
  readonly avoidHighways: boolean;
  readonly tollPolicy: "avoid" | "allow-with-warning";
  /**
   * The rider's surface envelope (03 §8, M2). Optional on the wire so an older
   * client stays valid; absent means "no preference was sent", which a provider
   * treats as `mixed` (no request-time surface rule). OGV-D-262.
   */
  readonly surfacePreference?: "pavement" | "mostly-pavement" | "mixed" | "dirt-preferred";
  /**
   * The rider's road character. Two characters share an engine profile, so the
   * server cannot recover it from `profile`; sent so scoring weighs curvature
   * and backroads the way the rider asked (OGV-D-263). Optional, like surface.
   */
  readonly roadCharacter?: "efficient" | "balanced" | "curvy" | "backroads";
  /**
   * Personal road-familiarity preference. Optional for older clients; absent
   * means balanced. This is scoring context, never provider-supplied evidence.
   */
  readonly noveltyPreference?: "prefer-new-to-me" | "balanced" | "prefer-familiar";
  /** VNext plans motorcycle rides; a provider must never guess otherwise. */
  readonly traffic?: "protect-ride" | "minimize-delay";
  readonly targetUnpavedShare?: number;
  readonly bike?: {
    readonly category: "street" | "touring" | "adventure" | "dual-sport";
    readonly maintainedGravel: "allow" | "avoid";
    readonly roughTracks: "allow" | "avoid";
  };
  readonly departureNow?: boolean;
  /** Internal search strength; never accepted from the public request. */
  readonly riderModeFactor?: number;
  /**
   * Internal: the "strong" curvy request of the A-to-B wave. A graph that
   * carries the curve field (`og_curve`) is asked to hold to bending roads; a
   * graph without it never receives a rule naming it.
   */
  readonly curvePressure?: "strong";
  /** How far out of the way an A-to-B ride may go (`ride-budget.ts`); Balanced when absent. */
  readonly rideBudget?: "direct" | "balanced" | "scenic";
  /** Internal, soft flow penalties; never accepted from the public request. */
  readonly trafficPenaltyPolygons?: readonly (readonly Coordinate[])[];
  readonly vehicle: "motorcycle";
}

/**
 * One road the rider must use, prefers, or avoids (03-DOMAIN-MODEL §12,
 * 04 §17, 06 §8/§19).
 *
 * This is the resolved projection of a `RoadSpanConstraint` onto the
 * provider-neutral request: identity, mode and direction are the authored
 * declaration, `anchors` are the ordered entry/exit coordinates a `must` span
 * forces as via waypoints, and `corridor` is the stored span line used to build
 * the thin polygon a `prefer` span rewards or an `avoid` span refuses.
 *
 * `corridor` is deliberately **bounded** ({@link MAX_PROVIDER_SPAN_CORRIDOR_POINTS}) because the request is the wire
 * contract (23 §2): a corridor longer than the bound is omitted rather than
 * truncated, which weakens only the request-time shaping — the domain's own
 * coverage measurement against the returned route still decides the constraint's
 * verdict, so nothing is silently satisfied.
 */
export interface ProviderRoadSpan {
  readonly id: string;
  readonly mode: "must" | "prefer" | "avoid";
  readonly direction: "forward" | "reverse" | "either";
  /** Ordered entry then exit anchors; fewer than two means unresolved. */
  readonly anchors: readonly Coordinate[];
  /** The resolved span line, when it fits the wire bound. */
  readonly corridor?: readonly Coordinate[];
  readonly corridorToleranceMeters?: number;
  /** A road the app picked, not the rider: an end that overshoots the way on may be drawn in. */
  readonly looseEnds?: true;
}

/**
 * The most spans one request may carry (23 §14). Eight is the product bound the
 * validation gate enforces on both sides of the wire.
 */
export const MAX_PROVIDER_ROAD_SPANS = 8;

/** The most rings a request may keep clear of: a rider's own areas, spots and roads. */
export const MAX_PROVIDER_AVOID_RINGS = 120;

/** The most anchors one span may carry: an entry, an exit, and bounded slack. */
export const MAX_PROVIDER_SPAN_ANCHORS = 8;

/**
 * The longest corridor the wire will carry for one span. A full-resolution
 * route line can be thousands of vertices; sending them all would blow the
 * request's field budget for a shaping polygon that is only a hint. A longer
 * corridor is omitted, never silently truncated (see {@link ProviderRoadSpan}).
 */
export const MAX_PROVIDER_SPAN_CORRIDOR_POINTS = 256;

/**
 * The most routing anchors one sketch contributes (04 §19, 06 §18, OGV-D-285).
 *
 * Anchors are placed by the drawing's shape, dense where it twists and sparse on
 * straights, so this bound is sized for a 300-mile day ride rather than for one
 * engine request: the provider routes a long list in chunks and stitches them.
 */
export const MAX_PROVIDER_SKETCH_ANCHORS = MAX_SKETCH_REQUEST_ANCHORS;

/**
 * The longest corridor the wire will carry for one sketch (OGV-D-285).
 *
 * Unlike a span's corridor, a sketch's is never omitted: a longer trace is fitted
 * to this budget by Douglas–Peucker at a growing tolerance
 * (`resampleSketchCorridor`), because the drawn line is both what the router is
 * asked to follow and what adherence is measured against. Two thousand points
 * keep a 300-mile drawing within a few meters of what was drawn.
 */
export const MAX_PROVIDER_SKETCH_CORRIDOR_POINTS = 2_000;

/** A kept ride's own line, leaving a request room for avoid areas beside it. */
export const MAX_PROVIDER_KEPT_LINE_POINTS = 1_200;

/** The most topology hints one sketch carries (04 §19, 05 §19). */
export const MAX_PROVIDER_SKETCH_TOPOLOGY_HINTS = 64;

/** One structural feature of a sketch's raw trace (05 §19, 03 §13). */
export interface ProviderSketchTopologyHint {
  readonly kind: SketchTopologyHintKind;
  readonly at: Coordinate;
  readonly strokeIndices?: readonly number[];
}

/**
 * A resolved sketch on the wire (03 §13, 04 §19, 06 §18).
 *
 * This is the projection of a committed `SketchIntent` onto the provider-neutral
 * request: `anchors` are the sampled via points a provider should route through,
 * `corridor` is the simplified trace adherence is measured against, and the
 * endpoint policy travels so the server can reconstruct what the sketch asked
 * for. The raw strokes deliberately do **not** travel: they stay in the client's
 * GeometryStore, and re-deriving from them is the client's job (04 §19 "retry uses
 * the original geographic trace").
 */
export interface ProviderSketch {
  /** Shape-aware via points, at most {@link MAX_PROVIDER_SKETCH_ANCHORS}. */
  readonly anchors: readonly Coordinate[];
  /**
   * Per stop, how many anchors come before it. Set by the server when it follows
   * a ride with stops on it (`keep-ride`); never read from the wire. Absent: the
   * stops come first.
   */
  readonly stopsAfter?: readonly number[];
  /**
   * The simplified corridor: the band the router follows and the adherence
   * reference, fitted to {@link MAX_PROVIDER_SKETCH_CORRIDOR_POINTS}. Optional on
   * the wire only so an older client stays valid; the builder always sends it.
   */
  readonly corridor?: readonly Coordinate[];
  /** How much ground the finger covered at the zoom it drew at; absent means traced close in. */
  readonly slackMeters?: number;
  readonly endpointPolicy: SketchEndpointPolicy;
  /** True when the trace's own endpoints came within the loop threshold. */
  readonly nearLoop: boolean;
  readonly topologyHints: readonly ProviderSketchTopologyHint[];
  /** The trace's own endpoints, or `null` when the trace had no usable line. */
  readonly derivedEndpoints: SketchEndpoints | null;
}

/**
 * One fully resolved planning request. The application layer built it from a
 * normalized `RideIntent`: coordinates are engine-ready, the profile is the
 * internal profile chosen by policy, and avoid polygons are resolved rings
 * rather than geometry handles.
 */
export interface ProviderRouteRequest {
  readonly hikeReturnToStart?: boolean;
  readonly requestId: string;
  readonly origin: Coordinate;
  /**
   * The rider's direction of travel at `origin`, in degrees clockwise of
   * north (a mid-ride reroute). The route leaves the way they are already
   * riding instead of telling a moving rider to turn around. Absent: any way.
   */
  readonly originHeadingDegrees?: number;
  /** The endpoint to plan to; a loop rides back to the origin (§17). */
  readonly destination: Coordinate;
  /** Rider copy only; never influences routing or establishes access. */
  readonly destinationLabel?: string;
  /** Ordered intermediates; the provider must visit them in this order. */
  readonly stops: readonly Coordinate[];
  /** Ordered shaping anchors; they bias the path and are not stops. */
  readonly shaping: readonly Coordinate[];
  /** Internal provider profile, chosen by OpenGravel policy (§6). */
  readonly profile: string;
  /** Resolved avoid rings, outer ring first within each area. */
  readonly avoidPolygons: readonly (readonly Coordinate[])[];
  /**
   * Resolved road-span constraints (04 §17, 06 §8). Absent means the caller
   * resolved none, which is not the same as "the ride has none": the builder
   * that has an intent populates it, and an absent list disables no constraint
   * the domain would otherwise measure.
   */
  readonly roadSpans?: readonly ProviderRoadSpan[];
  /**
   * The resolved sketch trace (03 §13, 06 §18). Absent means the ride has no
   * sketch, or the caller could not resolve its geometry — the two are
   * distinguished by the builder's `unresolvedRefs`, never by an empty sketch.
   */
  readonly sketch?: ProviderSketch;
  /**
   * The ride the rider had when they changed its stops or its time: that ride,
   * with the stops as they are now, is the first answer (`keep-ride`). Never
   * sent with a sketch.
   */
  readonly keepLine?: readonly Coordinate[];
  /** The points trace a line that already exists: lay it on the roads as it is, round nothing. */
  readonly tracesLine?: true;
  readonly options: ProviderRouteOptions;
  /**
   * Planning-time loop discovery context. A provider may use this to propose
   * bounded loops, but none of these requested preferences proves the returned
   * path satisfies them; OpenGravel measures that after the answer returns.
   */
  readonly discovery?: {
    readonly targetMinutes: number;
    readonly toleranceMinutes: number;
    /**
     * The bearing the loop should head from its start, in degrees clockwise of
     * north. Absent means "let the engine choose", which is what a rider who
     * chose "Any way" asked for. A provider may use it to bias the loop; the
     * returned line is measured against it afterwards, so it never proves the
     * answer went that way.
     */
    readonly headingDegrees?: number;
    /**
     * How many engine seeds the provider may try for this loop, counted from
     * the first. Absent means the provider's full set. The progressive first
     * answer sets 1: one seed is one engine call per loop, so the first loop
     * reaches the rider sooner, and the full plan that follows still tries the
     * rest.
     */
    readonly seedCount?: number;
    /**
     * How many times the rider has asked "Try another loop" for this same
     * ride. Absent or 0 is the first ask; the same inputs and the same number
     * always give the same engine seeds, so a repeated ask is a repeated loop.
     */
    readonly variation?: number;
    /**
     * This is the quick first answer, not the full plan: ask the engine once
     * at the distance a first ask usually needs (no correction passes), and
     * only re-ask for a dead-end spur while the answer is still quick. The full
     * plan that follows keeps every correction pass and decides the final pick.
     */
    readonly firstAnswer?: boolean;
    /**
     * A Curvy or Dirt loop's prize search (`prize-loop-headings`): which way
     * each engine seed heads, and what the engine may use on the way. Absent
     * means the engine picks each seed's direction itself, as before.
     */
    readonly prize?: {
      /** One start bearing per engine seed, in seed order; later seeds go unset. */
      readonly seedHeadings: readonly number[];
      /**
       * Beyond the start, ride only roads of the graph's connected network
       * (`og_through`), so a loop cannot be sent down a dead-end road and back.
       */
      readonly connectedRoadsOnly: boolean;
      /**
       * Dirt loops: how much a road without a mapped dirt surface is worth
       * against one with it (0..1). The scorecard counts mapped dirt only.
       */
      readonly unmappedDirtFactor?: number;
      /**
       * The engine's round-trip distance per minute asked, in km, in place of
       * the per-profile estimate. A prize loop's rules make its loops longer
       * for the same distance (bench 2026-12-13: first asks ran about twice
       * the asked time on every lane), so it starts closer to the target.
       */
      readonly roundTripKmPerMinute?: number;
    };
  };
}

/** Provider report alias; route instructions are also part of the route domain. */
export type ProviderInstruction = RouteInstruction;

/**
 * One proposed path. Metrics are the provider's own numbers: OpenGravel treats
 * them as candidate input, measures them against constraints (§8), and never
 * trusts that a requested shaping point was honored.
 */
export interface ProviderCandidate {
  readonly hike?: import("@/domain/hike/route-summary").HikeRouteSummary;
  readonly providerId: string;
  /** The internal profile that produced this candidate. */
  readonly profile: string;
  /** Full-resolution line, in travel order. */
  readonly geometry: readonly Coordinate[];
  readonly distanceMeters: number;
  readonly durationSeconds: number;
  readonly instructions?: readonly ProviderInstruction[];
  /** Posted speed limits along `geometry` (NV-04). */
  readonly speedLimits?: readonly SpeedLimitSpan[];
  /** Provider diagnostics (graph fingerprint, toll flags, …). */
  readonly providerMetadata?: Readonly<Record<string, string | number | boolean>>;
  /** What the engine knows about the roads under the line (M3, OGV-D-263). */
  readonly roadSummary?: ProviderRoadSummary;
  /**
   * The server pipeline's verdict on this candidate, when the candidate came
   * through `/api/route-plan` (M3, OGV-D-263): its evidence, score and
   * warnings. The browser keeps them instead of re-deriving an unscored stub.
   */
  readonly assessment?: ProviderAssessment;
}

export interface ProviderAssessment {
  readonly evidence: RouteEvidence;
  readonly score: RouteScore;
  readonly warnings: readonly RouteWarning[];
}

/** One travel-order run of identical raw engine road attributes. */
export interface ProviderRoadRun {
  /** Travel-order distance covered by this run. */
  readonly meters: number;
  /**
   * Provider weighting time allocated to this run, in seconds. null when the
   * active graph/provider did not return the built-in GraphHopper time detail.
   */
  readonly durationSeconds: number | null;
  readonly surface: string;
  readonly roadClass: string;
  readonly roadEnvironment: string;
  readonly urbanDensity: string;
  readonly curvatureRatio: number | null;
  readonly toll: boolean | null;
  readonly trackType?: string | null;
  readonly smoothness?: string | null;
  readonly maxSpeedKmh?: number | null;
  readonly maxSpeedEstimated?: boolean | null;
  readonly roadClassLink?: boolean | null;
  readonly roundabout?: boolean | null;
  readonly carAccess?: boolean | null;
  readonly roadAccess?: string | null;
}

export const MAX_PROVIDER_ROAD_RUNS = 512;

/**
 * The engine's per-edge road attributes, reduced to metres (M3, OGV-D-263).
 *
 * Raw vocabulary on purpose: keys are the engine's own OSM-derived values, so
 * the application layer owns what "paved" or "a backroad" means. Every map sums
 * to `totalMeters` (an edge the engine did not describe is under `"missing"`).
 */
export interface ProviderRoadSummary {
  readonly totalMeters: number;
  /** Metres by `${surface}|${roadClass}`, e.g. `asphalt|secondary`, `missing|tertiary`. */
  readonly surfaceByRoadClassMeters: Readonly<Record<string, number>>;
  /**
   * Metres by curvature ratio (straight-line distance over road length, per
   * edge: `1` is straight, lower is curvier), keyed by the ratio to two decimals.
   */
  readonly curvatureMeters: Readonly<Record<string, number>>;
  /** Metres on edges tagged as toll roads. */
  readonly tollMeters: number;
  /**
   * Metres ridden through bends, measured on the returned line itself
   * (`bendMeters`). Preferred over `curvatureMeters`, whose per-edge ratio
   * reads a winding road cut into short edges as straight.
   */
  readonly bendMeters?: number;
  /**
   * Longest uninterrupted multi-vertex bend run on the returned line. This is
   * deliberately geometry-derived, not GraphHopper's per-edge curvature ratio.
   */
  readonly longestBendRunMeters?: number;
  /** Number of separate qualifying bend runs on the returned line. */
  readonly bendRunCount?: number;
  /**
   * The same `${surface}|${roadClass}` keys in travel order, as `[metres, key]`
   * runs with consecutive equal keys merged: where along the line each surface
   * is, for the surface strip under the elevation profile (UX rework phase 9).
   */
  readonly surfaceRuns?: readonly (readonly [number, string])[];
  /**
   * Bounded raw road facts in travel order. Adjacent steps with the same raw
   * attributes are merged. This exists for phase/replay analysis; it is not a
   * second route score and its raw engine vocabulary is never rider copy.
   *
   * Omitted rather than truncated when a pathological route exceeds
   * MAX_PROVIDER_ROAD_RUNS, because losing a middle section would make ordered
   * phase evidence dishonest.
   */
  readonly roadRuns?: readonly ProviderRoadRun[];
}

/** What one provider call returned. An empty set is a valid answer. */
export interface ProviderCandidateSet {
  readonly candidates: readonly ProviderCandidate[];
  /** Reading of an already-scored route, carried separately from road facts. */
  readonly funCharacter?: import("./ports/route-plan-contract").RoutePlanFunCharacterWire;
}

/**
 * A candidate source. Implementations live under
 * `src/infrastructure/routing/**` and may import this port — and only this
 * port — from the application layer (Rule E).
 */
/** What the running graph carries, read once from the engine (`/info`). */
export interface ProviderGraphFacts {
  /** Encoded values the graph lists, e.g. `og_curve`, `og_through`. */
  readonly encodedValues: readonly string[];
}

export interface RouteCandidateProvider {
  readonly id: string;

  capabilities(): ProviderCapabilities;

  /**
   * The running graph's facts, cached by the provider and refreshed after an
   * error. Null when the engine did not say; callers then assume the old graph.
   * Optional: a provider without a graph to describe omits it.
   */
  graph?(signal: AbortSignal): Promise<ProviderGraphFacts | null>;

  /**
   * Whether `place` can be ridden to from `origin` without a long way round
   * (water with only a toll bridge over it). `true` when nobody could say.
   */
  reaches?(origin: Coordinate, place: Coordinate, avoidTolls: boolean, signal: AbortSignal): Promise<boolean>;

  /**
   * Proposes candidate paths for one request. Resolves with what the provider
   * has (possibly nothing) and rejects on failure or abort; the caller decides
   * whether a provider outage removes candidates or fails the plan (§3).
   */
  candidates(
    request: ProviderRouteRequest,
    signal: AbortSignal,
  ): Promise<ProviderCandidateSet>;
}
