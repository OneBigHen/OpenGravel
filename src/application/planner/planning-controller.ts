/**
 * The PlanningSession controller — authority #2
 * (02-ARCHITECTURE-CONTRACT §2.2/§9/§10/§13, 06-ROUTING-AND-DECISION-ENGINE
 * §4–§5/§28–§29, 21-RED-TEAM-AND-FAILURE-MODES §7–§8).
 *
 * One controller answers one RideDocument revision at a time. It owns exactly
 * four things and refuses to own anything else:
 *
 * 1. **Generation ownership.** `begin` increments the planning generation
 *    *synchronously and first*, before it aborts the previous request and
 *    before any asynchronous work starts. Ownership therefore moves before
 *    anyone can observe the old attempt ending, and a late result from an
 *    older generation fails the identity check instead of writing state.
 * 2. **Fenced commits.** Every state write — bundle, selection, phase,
 *    diagnostic, notice — passes one internal `isCurrent(run)` check that
 *    compares the full `(rideId, rideRevision, generation)` identity. There is
 *    no second path into the state.
 * 3. **Last-good retention.** A new revision keeps the previous bundle and the
 *    rider's selection until (or unless) the new attempt commits its own; a
 *    failure or a cancellation never clears them, so the map is never blanked
 *    by a replan.
 * 4. **Honest cancellation.** Cancellation aborts the request through the
 *    caller-owned `AbortController`, records `cancelled` for the providers that
 *    were still in flight, and ends the attempt as `cancelled`. It is never
 *    converted into a failure and never into a success, and the work that
 *    finishes after it is ignored (06 §28, 21 §8).
 *
 * ## Progressive primary and alternatives
 *
 * Providers are queried **concurrently with one canonical request** (06 §5):
 * the first provider to answer with a usable candidate set commits the primary
 * bundle (`primary-ready`), and the remaining answers are alternatives merged
 * into the same generation (`alternatives-loading` → `ready`). Lanes, budgets
 * and a per-lane deadline belong to the Wave-3 coordinator (06 §4); here the
 * `ready` boundary is "every provider settled", which is the honest boundary
 * the session can prove today.
 *
 * ## What this task deliberately does not decide
 *
 * The controller is a fence, not a pipeline. Normalization, hard eligibility,
 * scoring, dedupe and roles are 02 §10's application pipeline (Task 3.1–3.3);
 * they arrive through `CandidatePipeline`. Until they land, the **documented
 * placeholder** below produces candidates that are explicitly unscored and
 * explicitly eligible, and automatic selection is a placeholder rule: the
 * first eligible candidate of the highest-priority provider (provider order).
 * Wave 3 replaces both, and every placeholder is marked in the data itself
 * (`policyVersion: "unscored-stub"`, `emptyRouteRoles()`).
 */

import { keepsShownRide } from "./upgrade-guard";
import { OFFLINE_ROUTING_WARNING } from "@/application/offline/offline-route-fallback";
import type { GeometryStore } from "@/application/geometry/geometry-store";
import type { GeometryRef, RideId } from "@/domain/ride/ids";
import type { Coordinate, RideIntent } from "@/domain/ride/types";
import { newRouteCandidateId, type RouteCandidateId } from "@/domain/route/ids";
import type {
  RouteBundle,
  RouteCandidate,
  RouteScore,
  RouteScoreComponents,
  RouteRoles,
  RouteSelectionSource,
} from "@/domain/route/types";
import { deepFreeze } from "@/domain/util/freeze";
import {
  buildProviderRequest,
  type PlanRequestContext,
  type PlanRequestResult,
  type PlanRequestVersions,
} from "./build-plan-request";
import {
  type RouteUpgrade,
  emptyPlanningSession,
  emptyRouteRoles,
  type PlanningError,
  type PlanningErrorCode,
  type PlanningIdentity,
  type PlanningPhase,
  type PlanningSessionSnapshot,
  type ProviderDiagnostic,
} from "./planning-session";
import { setRiderReportPlanStatus } from "./rider-report-plan-status";
import type {
  ProviderCandidate,
  ProviderCandidateSet,
  ProviderRouteRequest,
  RouteCandidateProvider,
} from "./route-provider";

/**
 * What the controller cannot invent for itself: how to resolve stored avoid
 * geometry and which internal profile an intent maps to (OGV-D-153,
 * OGV-D-163). A composition root injects the deployment's profile mapping,
 * because application code may not import an adapter.
 */
export interface PlanningRequestContext {
  readonly resolveGeometry: PlanRequestContext["resolveGeometry"];
  readonly profileFor?: PlanRequestContext["profileFor"];
  /**
   * Whether the single canonical call should ask for alternative paths
   * (`true` by default: progressive choice must not need a second round trip).
   */
  readonly includeAlternatives?: boolean;
  /**
   * The rider's own reported spots, read fresh at each launch. They are
   * avoided like drawn areas; when avoiding them leaves no route the plan is
   * made again without them (`rider-report-plan-status.ts` says so).
   */
  readonly riderReportRings?: () => readonly (readonly Coordinate[])[];
  /** Squares along the roads they never want again, for a ride between these places. */
  readonly markedRoadRings?: (places: readonly Coordinate[]) => readonly (readonly Coordinate[])[];
}

/**
 * Everything the Wave-3 candidate pipeline gets to decide about one provider's
 * answer: normalization, hard eligibility, score, fingerprint and warnings
 * (02 §10, 06 §7–§9/§14).
 */
export interface CandidatePipelineInput {
  /** The attempt this answer belongs to; a late answer never gets here. */
  readonly identity: PlanningIdentity;
  readonly versions: PlanRequestVersions;
  readonly request: ProviderRouteRequest;
  /** Enabled avoid areas whose geometry the builder could not resolve. */
  readonly unresolvedRefs: readonly GeometryRef[];
  readonly providerId: string;
  readonly candidates: readonly ProviderCandidate[];
}

/**
 * The optional role seam runs after candidate identity and stored assessment
 * have been bound. A null result deliberately means "no local authority" and
 * preserves the provider's already-assessed roles.
 */
export interface CandidatePipelineRoleInput {
  readonly identity: PlanningIdentity;
  readonly candidates: readonly RouteCandidate[];
  readonly discoveryTimebox?: {
    readonly targetMinutes: number;
    readonly toleranceMinutes: number;
  };
}

/**
 * The pipeline seam. Implementations are pure with respect to the session:
 * they receive the provider's own candidates and return bundle candidates that
 * own everything the session stores (ids, geometry handles, eligibility, score,
 * warnings). They must return plain data, because a committed bundle is deeply
 * frozen.
 *
 * A rejection is a **candidate loss for that provider**, not a plan failure:
 * one broken answer must not delete another provider's usable route.
 */
export interface CandidatePipeline {
  normalize(
    input: CandidatePipelineInput,
  ): Promise<readonly RouteCandidate[]> | readonly RouteCandidate[];
  /** Canonical role assignment for a pipeline-owned evidence source. */
  readonly assignRoles?: (input: CandidatePipelineRoleInput) => RouteRoles | null;
}

/** One request to answer one revision. */
export interface BeginPlanningInput {
  readonly rideId: RideId;
  readonly rideRevision: number;
  readonly intent: RideIntent;
  readonly versions: PlanRequestVersions;
  /**
   * The line of the ride on screen, when the rider only changed something about
   * it (a stop, its time): that same ride is the first answer (`keep-ride`).
   */
  readonly keepLine?: readonly Coordinate[];
  /** The same question on other terms (a road ruled out), not a wish for other loops. */
  readonly sameLoops?: boolean;
}

/**
 * The session facade. `snapshot()` is the only read; every mutation is a
 * command, and `begin` never rejects — a planning failure is reported through
 * the snapshot's `error`, never as an exception a caller could forget to catch.
 */
export interface PlanningController {
  snapshot(): PlanningSessionSnapshot;
  /**
   * Starts a new attempt, takes ownership of the session and resolves when that
   * attempt is no longer the owner (it settled, or a newer `begin` superseded
   * it). A no-op after `dispose()`.
   */
  begin(input: BeginPlanningInput): Promise<void>;
  /**
   * Aborts the in-flight attempt, keeps the committed and last-good bundles and
   * the rider's selection, and ends as `cancelled`. A no-op when nothing is in
   * flight: a settled attempt is never retroactively cancelled.
   */
  cancel(): void;
  /**
   * The ride at `rideRevision` is the one that stood at `fromRevision`, or only
   * differs in what changes no answer (a road of it marked to keep, or let go;
   * a step taken back). The finished answer for `fromRevision`, the choice in it
   * included, answers this one too and nothing is planned again. The last few
   * are remembered. `false` when there is none, so the caller plans.
   *
   * A ride planned along another line keeps its revision, so one revision can
   * have several answers: `fromGeneration` says which; without it, the newest.
   */
  carry(input: { readonly rideId: RideId; readonly fromRevision: number; readonly rideRevision: number; readonly fromGeneration?: number }): boolean;
  /** Rider selection. Locks `selectionSource` to `"rider"` (06 §15). */
  selectRoute(routeId: RouteCandidateId): void;
  /** Detaches the session: aborts in-flight work and ignores later commands. */
  dispose(): void;
}

interface PlanningControllerBaseDeps {
  /**
   * Candidate sources in **priority order**: index 0 is the baseline provider
   * (06 §2–§4) and automatic selection prefers its candidates.
   */
  readonly providers: readonly RouteCandidateProvider[];
  readonly requestContext: PlanningRequestContext;
  /** Injected clock (ISO-8601); the wall clock is the default. */
  readonly now?: () => string;
  /** Snapshot notification for a surface; it must not throw. */
  readonly onUpdate?: (snapshot: PlanningSessionSnapshot) => void;
  /**
   * How long an attempt may run with **no ride at all** before it is ended as a
   * retryable failure (OG-01). A stalled request must never leave the rider on
   * "on its way" with nothing moving; once a first ride is on screen the
   * alternatives keep loading under each provider's own ceiling. `0` turns the
   * deadline off. {@link FIRST_ANSWER_DEADLINE_MS} by default.
   */
  readonly firstAnswerDeadlineMs?: number;
}

/** The longest a rider waits for a first ride before the attempt fails (OG-01). */
export const FIRST_ANSWER_DEADLINE_MS = 20_000;

/** The answers a rider can go back to without asking again. */
const REMEMBERED_ANSWERS = 6;

/** The diagnostic note of an attempt the first-answer deadline ended. */
export const NOTE_FIRST_ANSWER_DEADLINE = "first-answer-deadline";

/**
 * A pipeline is required, or a geometry store is: the placeholder pipeline
 * mints real `GeometryRef`s by storing candidate geometry, and the real
 * pipeline (Wave 3) supplies its own. The union makes that a compile-time
 * obligation instead of a runtime surprise.
 */
export type PlanningControllerDeps = PlanningControllerBaseDeps &
  (
    | {
        readonly pipeline: CandidatePipeline;
        readonly geometryStore?: GeometryStore;
      }
    | {
        readonly pipeline?: undefined;
        readonly geometryStore: GeometryStore;
      }
  );

export interface StubCandidatePipelineOptions {
  /** Where candidate geometry is written; the handle is what a bundle holds. */
  readonly geometryStore: GeometryStore;
  readonly now?: () => string;
  /** Optional application-owned enrichment after the stored candidate exists. */
  readonly candidateTransform?: (
    input: CandidatePipelineInput,
    providerCandidate: ProviderCandidate,
    candidate: RouteCandidate,
  ) => RouteCandidate | Promise<RouteCandidate>;
  /** Optional role authority; null preserves provider-assessed roles. */
  readonly roleAssigner?: (input: CandidatePipelineRoleInput) => RouteRoles | null;
}

/** Marks a score that no scoring policy produced (Task 3.1 replaces it). */
export const UNSCORED_POLICY_VERSION = "unscored-stub";

/** Note when the builder reported avoid areas it could not resolve. */
export const NOTE_UNRESOLVED_AVOID_AREAS = "unresolved-avoid-areas";

/** Note when the pipeline rejected a provider's answer we did receive. */
export const NOTE_NORMALIZATION_FAILED = "normalization-failed";

/**
 * §12 error codes that mean the engine **answered** — it processed the request
 * and refused. They are not an outage, so they must not be reported as
 * `provider-unavailable` (06 §29): a region with no legal route is a `no-route`
 * answer, not a broken deployment.
 */
const ANSWERED_FAILURE_CODES: readonly string[] = [
  "hike-routing-unavailable",
  "no-trail-route",
  "no-route",
  "outside-coverage",
  "validation",
  "constraint-conflict",
  "missing-input",
];

/** The engine-side timeout is its own diagnostic outcome (OGV-D-164). */
const TIMEOUT_CODE = "provider-timeout";

function unscoredComponents(): RouteScoreComponents {
  const component = (key: string): RouteScoreComponents["curvature"] => ({
    input: null,
    weight: 0,
    contribution: 0,
    explanationKey: `unscored.${key}`,
    evidenceStatus: "unknown",
  });
  return {
    curvature: component("curvature"),
    backroad: component("backroad"),
    surfaceFit: component("surfaceFit"),
    elevation: component("elevation"),
    traffic: component("traffic"),
    junctionFriction: component("junctionFriction"),
    novelty: component("novelty"),
    closureRisk: component("closureRisk"),
    timeCost: component("timeCost"),
    confidence: component("confidence"),
  };
}

function unscoredRoute(): RouteScore {
  return {
    policyVersion: UNSCORED_POLICY_VERSION,
    total: 0,
    components: unscoredComponents(),
  };
}

function copyCoordinate(coordinate: Coordinate): Coordinate {
  return { lon: coordinate.lon, lat: coordinate.lat };
}

/**
 * The provider's own stable id when the adapter supplied one (OGV-D-167),
 * otherwise a deterministic descriptor. Dedupe across providers is 06 §14 and
 * belongs to Wave 3.2; this value only has to be stable and comparable.
 */
function candidateFingerprint(candidate: ProviderCandidate, index: number): string {
  const provided: unknown = candidate.providerMetadata?.["fingerprint"];
  if (typeof provided === "string" && provided.length > 0) return provided;
  return [
    candidate.providerId,
    candidate.profile,
    index,
    candidate.geometry.length,
    candidate.distanceMeters,
  ].join(":");
}

async function stubCandidate(
  candidate: ProviderCandidate,
  index: number,
  geometryStore: GeometryStore,
  now: () => string,
): Promise<RouteCandidate> {
  const record = await geometryStore.put(
    { kind: "line", coordinates: candidate.geometry.map(copyCoordinate) },
    { kind: "route", now: now() },
  );
  return deepFreeze<RouteCandidate>({
    id: newRouteCandidateId(),
    provider: { providerId: candidate.providerId, profile: candidate.profile },
    geometryRef: record.geometryRef,
    ...(candidate.hike === undefined ? {} : { hike: candidate.hike }),
    distanceMeters: candidate.distanceMeters,
    durationSeconds: candidate.durationSeconds,
    ...(candidate.instructions === undefined ? {} : { instructions: candidate.instructions }),
    ...(candidate.speedLimits === undefined ? {} : { speedLimits: candidate.speedLimits }),
    eligibility: { eligible: true, failures: [] },
    // A candidate the server pipeline assessed keeps that verdict (OGV-D-263);
    // anything else stays explicitly unscored.
    evidence: candidate.assessment?.evidence ?? {},
    score: candidate.assessment?.score ?? unscoredRoute(),
    // A candidate planned on the device says so: nothing on the server saw it.
    warnings:
      candidate.assessment?.warnings ??
      (candidate.providerMetadata?.["offlineRouting"] === true ? [OFFLINE_ROUTING_WARNING] : []),
    fingerprint: candidateFingerprint(candidate, index),
  });
}

/**
 * The documented placeholder pipeline (Wave 3.1 replaces it).
 *
 * It stores each candidate's full-resolution geometry and returns a candidate
 * whose eligibility is `eligible: true` and whose score is explicitly
 * `unscored-stub`. It performs **no** verification and **no** scoring: it
 * claims no knowledge rather than fake precision (`evidence` is empty, roles
 * are null, instructions are dropped). Hard eligibility is therefore not yet
 * enforced in a browser flow — that is Task 3.1's job, and the placeholder is
 * marked in the data so nothing downstream can mistake it for a verdict.
 */
export function createStubCandidatePipeline(
  options: StubCandidatePipelineOptions,
): CandidatePipeline {
  const now = options.now ?? ((): string => new Date().toISOString());
  return {
    async normalize(input: CandidatePipelineInput): Promise<readonly RouteCandidate[]> {
      const normalized = await Promise.all(
        input.candidates.map((candidate, index) =>
          stubCandidate(candidate, index, options.geometryStore, now),
        ),
      );
      if (options.candidateTransform === undefined) return normalized;
      return Promise.all(
        normalized.map((candidate, index) => {
          const providerCandidate = input.candidates[index];
          if (providerCandidate === undefined) return candidate;
          return options.candidateTransform!(input, providerCandidate, candidate);
        }),
      );
    },
    ...(options.roleAssigner === undefined ? {} : { assignRoles: options.roleAssigner }),
  };
}

/** The roles a run's candidates earned (06 §15); every other role stays null. */
function providerRolesFor(run: Run): RouteRoles {
  const eligible = run.candidates.filter((candidate) => candidate.eligibility.eligible);
  const hinted = (key: "bestRide" | "lowerWorkload"): RouteCandidateId | null =>
    eligible.find((candidate) => run.roleHints.get(candidate.fingerprint)?.[key] === true)?.id ??
    null;
  let fastest: RouteCandidate | null = null;
  for (const candidate of eligible) {
    if (!Number.isFinite(candidate.durationSeconds) || candidate.durationSeconds <= 0) continue;
    if (fastest === null || candidate.durationSeconds < fastest.durationSeconds) fastest = candidate;
  }
  return {
    ...emptyRouteRoles(),
    "best-ride": hinted("bestRide"),
    fastest: fastest?.id ?? null,
    "lower-workload": hinted("lowerWorkload"),
  };
}

interface InternalState {
  rideId: RideId | null;
  rideRevision: number;
  generation: number;
  phase: PlanningPhase;
  committed: RouteBundle | null;
  lastGood: RouteBundle | null;
  selectionSource: RouteSelectionSource;
  selectedRouteId: RouteCandidateId | null;
  /**
   * The chosen route's stable provider fingerprint (profile + geometry hash).
   * Candidate ids are minted per attempt, so the id alone cannot carry a rider's
   * choice across a replan: the fingerprint is what identifies "their route"
   * when the identical line comes back under a new id.
   */
  selectedRouteFingerprint: string | null;
  /** A better route replaced the first one in this attempt (see `RouteUpgrade`). */
  upgrade: RouteUpgrade | null;
  error: PlanningError | null;
  /** Keyed by provider id; rendered in provider (priority) order. */
  diagnostics: Map<string, ProviderDiagnostic>;
  startedAt: string;
  settledAt: string | null;
}

/** One attempt: everything whose lifetime is the generation (fenced). */
interface Run {
  /** The route the rider was shown that a later pick may not quietly replace (upgrade guard). */
  heldFingerprint?: string;
  readonly loopVariation: number;
  readonly generation: number;
  readonly rideId: RideId;
  readonly rideRevision: number;
  readonly versions: PlanRequestVersions;
  readonly controller: AbortController;
  discoveryTimebox?: {
    readonly targetMinutes: number;
    readonly toleranceMinutes: number;
  };
  readonly pending: Set<string>;
  /** Providers that answered (resolved), even if the pipeline then refused. */
  readonly answered: Set<string>;
  /**
   * The code each provider *answered* with, keyed by provider id. A rejection with
   * one of {@link ANSWERED_FAILURE_CODES} is an answer, not an outage, so the code
   * has to survive `receiveFailure` for `normalizeFailure` to prefer it.
   */
  readonly answeredCodes: Map<string, string>;
  /** The server's rider-safe sentence for an answered no-route, by provider. */
  readonly answeredMessages: Map<string, string>;
  readonly candidates: RouteCandidate[];
  /**
   * Role hints a provider attached to its candidates (the server pipeline's
   * best-ride / lower-workload assignment), keyed by candidate fingerprint so
   * they survive normalization.
   */
  readonly roleHints: Map<string, { readonly bestRide: boolean; readonly lowerWorkload: boolean }>;
  cancelled: boolean;
  finished: boolean;
  /** Rider-report boxes in this attempt's request; 0 when none or after the retry without them. */
  reportRingCount: number;
  /** The same for the roads the rider never wants again, given up first. */
  markRingCount: number;
  input: BeginPlanningInput;
  /** Resolves `begin`; called exactly once per run. */
  readonly closed: () => void;
  /** The first-answer deadline timer, while it is armed. */
  deadline: ReturnType<typeof setTimeout> | null;
}

/** Resolves a `begin` promise when its run is closed (settled, superseded, disposed). */
function closedSignal(): { readonly promise: Promise<void>; close: () => void } {
  let close: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    close = resolve;
  });
  return { promise, close };
}

/** The candidate's own provider code, when the rejection carries one. */
/**
 * The order in which a provider's *answer* wins the attempt, most actionable
 * first.
 *
 * A provider that answers "your constraints leave no eligible route" has told the
 * rider what to change; one that answers "no route here" has not. When providers
 * disagree — or when the only answered code is the generic one — the most specific
 * answer is the honest one to surface, and a rider-facing constraint problem must
 * never reach the rider as "no legal route", which reads as a fact about the world
 * rather than about their own areas and points (04 §18, 06 §29).
 *
 * Recorded as OGV-D-235; the diagnostic per provider still carries its own code, so
 * nothing is lost by choosing one for the surface.
 */
const ANSWER_PRIORITY: readonly PlanningErrorCode[] = [
  "hike-routing-unavailable",
  "no-trail-route",
  "constraint-conflict",
  "outside-coverage",
  "no-route",
];

function providerFailureCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const code: unknown = (error as { readonly code?: unknown }).code;
  return typeof code === "string" && code.length > 0 ? code : null;
}

function failureNote(code: string | null): string {
  return `rejection:${code ?? "unknown"}`;
}

class PlanningSessionController implements PlanningController {
  private readonly providers: readonly RouteCandidateProvider[];
  private readonly requestContext: PlanningRequestContext;
  private readonly pipeline: CandidatePipeline;
  private readonly now: () => string;
  private readonly firstAnswerDeadlineMs: number;
  private readonly onUpdate:
    | ((snapshot: PlanningSessionSnapshot) => void)
    | undefined;
  private state: InternalState;
  private run: Run | null = null;
  private disposed = false;
  /**
   * How many times each ride revision has been asked for. The first ask is 0
   * and every identical ask gets the same loop; asking again for the same
   * revision (the "Try another loop" press) moves it on by one.
   */
  private readonly asks = new Map<string, number>();
  /** The last finished answers, newest first, each with the choice the rider had in it. */
  private answered: readonly (Pick<InternalState, "selectionSource" | "selectedRouteId" | "selectedRouteFingerprint"> & { readonly bundle: RouteBundle })[] = [];

  constructor(deps: PlanningControllerDeps, pipeline: CandidatePipeline) {
    this.providers = deps.providers;
    this.requestContext = deps.requestContext;
    this.pipeline = pipeline;
    this.now = deps.now ?? ((): string => new Date().toISOString());
    this.firstAnswerDeadlineMs = deps.firstAnswerDeadlineMs ?? FIRST_ANSWER_DEADLINE_MS;
    this.onUpdate = deps.onUpdate;
    const empty = emptyPlanningSession(null);
    this.state = {
      rideId: empty.identity.rideId,
      rideRevision: empty.identity.rideRevision,
      generation: empty.identity.planningGeneration,
      phase: empty.phase,
      committed: null,
      lastGood: null,
      selectionSource: empty.selectionSource,
      selectedRouteId: empty.selectedRouteId,
      selectedRouteFingerprint: null,
      upgrade: null,
      error: null,
      diagnostics: new Map<string, ProviderDiagnostic>(),
      startedAt: empty.startedAt,
      settledAt: null,
    };
  }

  /* ---------------------------------------------------------------------
   * Read
   * ------------------------------------------------------------------ */

  snapshot(): PlanningSessionSnapshot {
    const diagnostics: ProviderDiagnostic[] = [];
    for (const provider of this.providers) {
      const diagnostic = this.state.diagnostics.get(provider.id);
      if (diagnostic !== undefined) diagnostics.push({ ...diagnostic });
    }
    return deepFreeze<PlanningSessionSnapshot>({
      identity: {
        rideId: this.state.rideId,
        rideRevision: this.state.rideRevision,
        planningGeneration: this.state.generation,
      },
      phase: this.state.phase,
      lastGoodBundle: this.state.lastGood,
      committedBundle: this.state.committed,
      selectionSource: this.state.selectionSource,
      selectedRouteId: this.state.selectedRouteId,
      upgrade: this.state.upgrade === null ? null : { ...this.state.upgrade },
      error: this.state.error === null ? null : { ...this.state.error },
      diagnostics,
      startedAt: this.state.startedAt,
      settledAt: this.state.settledAt,
    });
  }

  /* ---------------------------------------------------------------------
   * Commands
   * ------------------------------------------------------------------ */

  begin(input: BeginPlanningInput): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.remember();
    const previous = this.run;
    // The values a replan must not lose, read before the new attempt state
    // replaces the old one.
    const retainedLastGood = this.state.lastGood;
    const retainedSelectionSource = this.state.selectionSource;
    const retainedSelectedRouteId = this.state.selectedRouteId;
    const retainedSelectedRouteFingerprint = this.state.selectedRouteFingerprint;
    // (a) Ownership moves first and synchronously: the new generation is the
    // owner before anything else happens, so nothing can observe a window in
    // which the old attempt still owns the session.
    const generation = this.state.generation + 1;
    this.state = {
      rideId: input.rideId,
      rideRevision: input.rideRevision,
      generation,
      // (c) Last-good and the rider's selection are carried over untouched:
      // replanning must not blank the map or lose a choice.
      lastGood: retainedLastGood,
      selectionSource: retainedSelectionSource,
      selectedRouteId: retainedSelectedRouteId,
      selectedRouteFingerprint: retainedSelectedRouteFingerprint,
      // An edit drops any upgrade that was still on its way or on offer.
      upgrade: null,
      phase: "validating",
      committed: null,
      error: null,
      diagnostics: new Map<string, ProviderDiagnostic>(),
      startedAt: this.now(),
      settledAt: null,
    };
    const askKey = `${input.rideId}:${input.rideRevision}`;
    const before = this.asks.get(askKey) ?? 0;
    const asked = input.sameLoops === true ? Math.max(0, before - 1) : before;
    this.asks.set(askKey, asked + 1);
    const closed = closedSignal();
    const run: Run = {
      loopVariation: asked,
      generation,
      rideId: input.rideId,
      rideRevision: input.rideRevision,
      versions: input.versions,
      controller: new AbortController(),
      pending: new Set<string>(),
      answered: new Set<string>(),
      answeredCodes: new Map<string, string>(),
      answeredMessages: new Map<string, string>(),
      candidates: [],
      roleHints: new Map(),
      cancelled: false,
      finished: false,
      reportRingCount: 0,
      markRingCount: 0,
      input,
      closed: closed.close,
      deadline: null,
    };
    this.run = run;
    // (b) …and only then is the previous attempt aborted.
    if (previous !== null) this.abandon(previous);
    this.emit();
    // (d) New work starts last.
    this.armDeadline(run);
    void this.launch(run, input);
    return closed.promise;
  }

  cancel(): void {
    if (this.disposed) return;
    const run = this.run;
    if (run === null || run.cancelled || run.finished) return;
    run.cancelled = true;
    this.disarmDeadline(run);
    run.controller.abort();
    // Every provider still in flight is cancelled by *us*; a provider that
    // answers later cannot change this record (21 §8).
    for (const providerId of [...run.pending]) {
      this.recordDiagnostic(run, {
        providerId,
        outcome: "cancelled",
        candidateCount: 0,
      });
    }
    run.pending.clear();
    run.finished = true;
    this.setPhase(run, "cancelled");
    run.closed();
  }

  carry(input: { readonly rideId: RideId; readonly fromRevision: number; readonly rideRevision: number; readonly fromGeneration?: number }): boolean {
    if (this.disposed) return false;
    this.remember();
    const held = this.answered.find(({ bundle }) => bundle.rideId === input.rideId && bundle.rideRevision === input.fromRevision
      && (input.fromGeneration === undefined || bundle.planningGeneration === input.fromGeneration));
    if (held === undefined) return false;
    const run = this.run;
    if (run !== null && !run.finished) this.abandon(run);
    this.run = null;
    const bundle = deepFreeze<RouteBundle>({ ...held.bundle, rideRevision: input.rideRevision });
    this.state = {
      ...this.state,
      rideId: input.rideId,
      rideRevision: input.rideRevision,
      // Owned by nobody still running: whatever arrives late is for an older question.
      generation: this.state.generation + 1,
      phase: "ready",
      committed: bundle,
      lastGood: bundle,
      selectionSource: held.selectionSource,
      selectedRouteId: held.selectedRouteId,
      selectedRouteFingerprint: held.selectedRouteFingerprint,
      upgrade: null,
      error: null,
    };
    this.emit();
    return true;
  }

  /** Holds on to a finished answer before something takes its place. */
  private remember(): void {
    const { committed, phase, rideId, rideRevision, selectionSource, selectedRouteId, selectedRouteFingerprint } = this.state;
    if (committed === null || phase !== "ready" || committed.rideId !== rideId || committed.rideRevision !== rideRevision) return;
    const answered = [{ bundle: committed, selectionSource, selectedRouteId, selectedRouteFingerprint },
      ...this.answered.filter(({ bundle }) => bundle.rideId !== rideId || bundle.rideRevision !== rideRevision || bundle.planningGeneration !== committed.planningGeneration)];
    if (answered.length > REMEMBERED_ANSWERS) {
      // A revision asked again and again (every stroke of a drawing) makes room out of its own answers, not another ride's.
      const own = answered.map(({ bundle }) => bundle.rideId === rideId && bundle.rideRevision === rideRevision).lastIndexOf(true);
      answered.splice(own > 0 ? own : answered.length - 1, 1);
    }
    this.answered = answered;
  }

  selectRoute(routeId: RouteCandidateId): void {
    if (this.disposed) return;
    const target = this.state.committed ?? this.state.lastGood;
    if (target === null) return;
    // A selection names a route the rider can actually see; an unknown id is a
    // stale UI handle, not an instruction.
    if (!target.candidates.some((candidate) => candidate.id === routeId)) return;
    const chosen = target.candidates.find((candidate) => candidate.id === routeId);
    const updated = deepFreeze<RouteBundle>({
      ...target,
      selectedRouteId: routeId,
      selectionSource: "rider",
    });
    this.state.selectionSource = "rider";
    this.state.selectedRouteId = routeId;
    this.state.selectedRouteFingerprint = chosen?.fingerprint ?? null;
    // Any choice of the rider's ends the upgrade offer (Undo is such a choice).
    this.state.upgrade = null;
    if (this.state.committed !== null) this.state.committed = updated;
    if (this.state.lastGood === target) this.state.lastGood = updated;
    this.emit();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const run = this.run;
    if (run !== null && !run.finished) {
      run.cancelled = true;
      this.disarmDeadline(run);
      run.controller.abort();
      run.finished = true;
      run.closed();
    }
  }

  /* ---------------------------------------------------------------------
   * The fence
   * ------------------------------------------------------------------ */

  /**
   * The single ownership guard: an attempt may write only while it is the
   * session's current run for the current `(rideId, rideRevision, generation)`
   * identity. The generation is the discriminator (it strictly increases);
   * the other two fields are compared so a write can never land on a different
   * question.
   */
  private isCurrent(run: Run): boolean {
    return (
      !this.disposed &&
      this.run === run &&
      this.state.generation === run.generation &&
      this.state.rideId === run.rideId &&
      this.state.rideRevision === run.rideRevision
    );
  }

  /** Current ownership *and* an attempt that is still progressing. */
  private isLive(run: Run): boolean {
    return !run.cancelled && !run.finished && this.isCurrent(run);
  }

  private abandon(run: Run): void {
    run.cancelled = true;
    this.disarmDeadline(run);
    run.controller.abort();
    run.finished = true;
    run.closed();
  }

  private emit(): void {
    const subscriber = this.onUpdate;
    if (this.disposed || subscriber === undefined) return;
    try {
      subscriber(this.snapshot());
    } catch {
      // A rendering subscriber must not be able to abort planning, and the
      // controller has no logging channel (13 §13 owns logging).
    }
  }

  private setPhase(run: Run, phase: PlanningPhase): void {
    if (!this.isCurrent(run)) return;
    this.state.phase = phase;
    if (phase === "ready" || phase === "failed" || phase === "cancelled") {
      this.state.settledAt = this.now();
    }
    this.emit();
  }

  private settle(run: Run, phase: "ready"): void {
    if (!this.isCurrent(run)) return;
    run.finished = true;
    this.disarmDeadline(run);
    this.setPhase(run, phase);
    run.closed();
  }

  private fail(run: Run, error: PlanningError): void {
    if (!this.isCurrent(run)) return;
    run.finished = true;
    this.disarmDeadline(run);
    this.state.error = error;
    this.setPhase(run, "failed");
    run.closed();
  }

  /**
   * OG-01: an attempt that has produced no ride within the deadline is ended
   * as a retryable failure. The request is aborted (so a stalled connection is
   * released), every provider still waiting is recorded as timed out, and the
   * last-good ride, if any, stays on screen.
   */
  private armDeadline(run: Run): void {
    const ms = this.firstAnswerDeadlineMs;
    if (!(ms > 0) || !Number.isFinite(ms)) return;
    run.deadline = setTimeout(() => {
      run.deadline = null;
      if (!this.isLive(run) || this.state.committed !== null) return;
      run.controller.abort(new Error("first-answer deadline"));
      for (const providerId of [...run.pending]) {
        this.recordDiagnostic(run, {
          providerId,
          outcome: "timeout",
          candidateCount: 0,
          note: NOTE_FIRST_ANSWER_DEADLINE,
        });
      }
      run.pending.clear();
      this.fail(run, {
        code: "provider-unavailable",
        message: "no ride arrived before the first-answer deadline",
        recoverable: true,
        timedOut: true,
      });
    }, ms);
  }

  private disarmDeadline(run: Run): void {
    if (run.deadline === null) return;
    clearTimeout(run.deadline);
    run.deadline = null;
  }

  private recordDiagnostic(run: Run, diagnostic: ProviderDiagnostic): void {
    if (!this.isCurrent(run)) return;
    this.state.diagnostics.set(diagnostic.providerId, diagnostic);
    this.emit();
  }

  private rolesFor(run: Run): RouteRoles {
    const assigned = this.pipeline.assignRoles?.({
      identity: {
        rideId: run.rideId,
        rideRevision: run.rideRevision,
        planningGeneration: run.generation,
      },
      candidates: run.candidates.filter((candidate) => candidate.eligibility.eligible),
      ...(run.discoveryTimebox === undefined ? {} : { discoveryTimebox: run.discoveryTimebox }),
    });
    const roles = assigned ?? providerRolesFor(run);
    // The upgrade guard holds the shown route whichever authority picked (a
    // local-history role assigner included).
    const held = run.heldFingerprint === undefined ? undefined
      : run.candidates.find((candidate) => candidate.fingerprint === run.heldFingerprint && candidate.eligibility.eligible);
    return held === undefined ? roles : { ...roles, "best-ride": held.id };
  }

  /* ---------------------------------------------------------------------
   * Launching
   * ------------------------------------------------------------------ */

  /** A road the rider would rather not ride is given up before a gate they found closed. */
  private async launch(run: Run, input: BeginPlanningInput, skip: "nothing" | "marks" | "marks-and-reports" = "nothing"): Promise<void> {
    let built: PlanRequestResult;
    let reportRings: readonly (readonly Coordinate[])[] = [];
    let markRings: readonly (readonly Coordinate[])[] = [];
    if (skip === "nothing") {
      try {
        const { start, finish, stops } = input.intent;
        markRings = this.requestContext.markedRoadRings?.([start, ...stops, finish].flatMap((place) => (place === null ? [] : [place.coordinate]))) ?? [];
      } catch {
        markRings = [];
      }
    }
    run.markRingCount = markRings.length;
    if (skip !== "marks-and-reports") {
      try {
        reportRings = this.requestContext.riderReportRings?.() ?? [];
      } catch {
        reportRings = [];
      }
    }
    run.reportRingCount = reportRings.length;
    if (skip !== "marks-and-reports") setRiderReportPlanStatus({ avoided: reportRings.length, couldNotAvoid: false });
    try {
      built = await buildProviderRequest(input.intent, {
        resolveGeometry: this.requestContext.resolveGeometry,
        ...(reportRings.length + markRings.length === 0 ? {} : { extraAvoidRings: [...reportRings, ...markRings] }),
        ...(this.requestContext.profileFor === undefined
          ? {}
          : { profileFor: this.requestContext.profileFor }),
        includeAlternatives: this.requestContext.includeAlternatives ?? true,
        loopVariation: run.loopVariation,
        ...(input.keepLine === undefined ? {} : { keepLine: input.keepLine }),
      });
    } catch {
      // A throwing geometry resolver is an infrastructure problem, not an
      // authored-constraint problem; the ride may still be replannable.
      if (this.isLive(run)) {
        this.fail(run, {
          code: "provider-unavailable",
          message: "the planning request could not be prepared",
          recoverable: true,
        });
      }
      return;
    }
    if (!this.isLive(run)) return;
    if (!built.ok) {
      this.fail(run, {
        code: "constraint-conflict",
        message: `the ride intent cannot form a planning request: ${built.issues.join("; ")}`,
        recoverable: true,
      });
      return;
    }
    run.discoveryTimebox = built.request.discovery;
    const notes: readonly string[] =
      built.unresolvedRefs.length > 0 ? [NOTE_UNRESOLVED_AVOID_AREAS] : [];
    this.setPhase(run, "routing-primary");
    for (const provider of this.providers) {
      this.query(run, provider, built.request, built.unresolvedRefs, notes);
    }
  }

  /** A per-provider signal derived from the attempt's controller (06 §28). */
  private childSignal(run: Run): AbortSignal {
    const child = new AbortController();
    const parent = run.controller.signal;
    if (parent.aborted) {
      child.abort(parent.reason);
      return child.signal;
    }
    parent.addEventListener("abort", () => child.abort(parent.reason), {
      once: true,
    });
    return child.signal;
  }

  private query(
    run: Run,
    provider: RouteCandidateProvider,
    request: ProviderRouteRequest,
    unresolvedRefs: readonly GeometryRef[],
    notes: readonly string[],
  ): void {
    const signal = this.childSignal(run);
    run.pending.add(provider.id);
    let started: Promise<ProviderCandidateSet>;
    try {
      started = provider.candidates(request, signal);
    } catch (error) {
      this.receiveFailure(run, provider, error);
      return;
    }
    void started.then(
      (set) => {
        void this.receiveSet(run, provider, set, request, unresolvedRefs, notes);
      },
      (error: unknown) => {
        this.receiveFailure(run, provider, error);
      },
    );
  }

  /* ---------------------------------------------------------------------
   * Arrivals
   * ------------------------------------------------------------------ */

  private async receiveSet(
    run: Run,
    provider: RouteCandidateProvider,
    set: ProviderCandidateSet,
    request: ProviderRouteRequest,
    unresolvedRefs: readonly GeometryRef[],
    notes: readonly string[],
  ): Promise<void> {
    if (!this.isLive(run)) return;
    run.answered.add(provider.id);
    let normalized: readonly RouteCandidate[];
    try {
      normalized = await this.pipeline.normalize({
        identity: {
          rideId: run.rideId,
          rideRevision: run.rideRevision,
          planningGeneration: run.generation,
        },
        versions: run.versions,
        request,
        unresolvedRefs,
        providerId: provider.id,
        candidates: set.candidates,
      });
    } catch {
      if (!this.isLive(run)) return;
      // The provider stays "pending" until its answer is merged, so the
      // attempt cannot settle with a provider's outcome unrecorded.
      run.pending.delete(provider.id);
      this.recordDiagnostic(run, {
        providerId: provider.id,
        outcome: "failed",
        candidateCount: 0,
        note: NOTE_NORMALIZATION_FAILED,
      });
      this.advance(run);
      return;
    }
    if (!this.isLive(run)) return;
    run.pending.delete(provider.id);
    this.recordDiagnostic(run, {
      providerId: provider.id,
      outcome: "ok",
      candidateCount: normalized.length,
      ...(notes.length === 0 ? {} : { note: notes.join("; ") }),
      ...(set.funCharacter === undefined ? {} : { funCharacter: set.funCharacter }),
    });
    // A later answer that names its own best ride (the full answer after the
    // fast first route) speaks for the whole attempt: the first answer's pick
    // was made without the alternatives, so it must not keep the role. Without
    // this the 3% dirt first route stayed "Best ride" over a 43% dirt loop.
    // ...unless that pick would take away the bends or dirt the rider asked
    // for on the route already on screen: then the shown route stays Best ride.
    const shown = this.state.selectionSource === "rider"
      ? undefined
      : run.candidates.find((candidate) => candidate.id === this.state.selectedRouteId);
    const nextBest = normalized.find((candidate) => set.candidates.some(
      (raw) => raw.providerMetadata?.["fingerprint"] === candidate.fingerprint && raw.providerMetadata?.["bestRide"] === true,
    ));
    // A loop inside the asked-for ride time always beats one outside it.
    const inBox = (candidate: RouteCandidate): boolean => run.discoveryTimebox === undefined ||
      Math.abs(candidate.durationSeconds / 60 - run.discoveryTimebox.targetMinutes) <= run.discoveryTimebox.toleranceMinutes;
    const keepShown = shown !== undefined && nextBest !== undefined &&
      shown.fingerprint !== nextBest.fingerprint && (inBox(shown) || !inBox(nextBest)) &&
      keepsShownRide(request.options, shown, nextBest);
    if (keepShown) run.heldFingerprint = shown.fingerprint;
    else if (nextBest !== undefined) delete run.heldFingerprint;
    for (const key of ["bestRide", "lowerWorkload"] as const) {
      if (key === "bestRide" && keepShown) continue;
      if (!set.candidates.some((candidate) => candidate.providerMetadata?.[key] === true)) continue;
      for (const [fingerprint, hint] of run.roleHints) run.roleHints.set(fingerprint, { ...hint, [key]: false });
    }
    for (const candidate of set.candidates) {
      const fingerprint: unknown = candidate.providerMetadata?.["fingerprint"];
      if (typeof fingerprint !== "string") continue;
      const known = run.roleHints.get(fingerprint);
      run.roleHints.set(fingerprint, {
        bestRide: keepShown ? known?.bestRide === true : candidate.providerMetadata?.["bestRide"] === true,
        lowerWorkload: candidate.providerMetadata?.["lowerWorkload"] === true,
      });
    }
    if (keepShown) {
      const hint = run.roleHints.get(shown.fingerprint);
      run.roleHints.set(shown.fingerprint, { bestRide: true, lowerWorkload: hint?.lowerWorkload ?? false });
    }
    // The fast first-route answer and the full answer both carry the main
    // route; keep the first copy so the rider sees one card, not two.
    // Providers are listed quickest first. The rides of the full answer go before
    // what is left of the quick one: those were found without the search, and
    // would fill the few places the rider sees.
    const order = new Map(this.providers.map(({ id }, at) => [id, at]));
    const place = order.get(provider.id) ?? 0;
    const answer = normalized.map((incoming) => run.candidates.find((known) => known.fingerprint === incoming.fingerprint) ?? incoming);
    const rest = run.candidates.filter((known) => !answer.includes(known));
    const fuller = rest.filter((known) => (order.get(known.provider.providerId) ?? 0) > place);
    run.candidates.splice(0, run.candidates.length, ...fuller, ...answer, ...rest.filter((known) => !fuller.includes(known)));
    this.advance(run);
  }

  private receiveFailure(
    run: Run,
    provider: RouteCandidateProvider,
    error: unknown,
  ): void {
    if (!this.isLive(run)) return;
    run.pending.delete(provider.id);
    const code = providerFailureCode(error);
    if (code !== null && ANSWERED_FAILURE_CODES.includes(code)) {
      run.answered.add(provider.id);
      run.answeredCodes.set(provider.id, code);
      const said = (error as { readonly riderMessage?: unknown } | null)?.riderMessage;
      if (code === "no-route" && typeof said === "string" && said.length > 0) run.answeredMessages.set(provider.id, said);
    }
    this.recordDiagnostic(run, {
      providerId: provider.id,
      outcome: code === TIMEOUT_CODE ? "timeout" : "failed",
      candidateCount: 0,
      note: failureNote(code),
    });
    this.advance(run);
  }

  /* ---------------------------------------------------------------------
   * Progression
   * ------------------------------------------------------------------ */

  private advance(run: Run): void {
    if (!this.isCurrent(run)) return;
    let bundle: RouteBundle | null;
    try {
      bundle = this.buildBundle(run);
    } catch {
      // The pipeline returned data the fence cannot own (a non-plain object it
      // could not freeze, for example). Fail closed rather than store it.
      this.fail(run, {
        code: "provider-unavailable",
        message: "the candidate pipeline produced an unusable bundle",
        recoverable: true,
      });
      return;
    }
    if (bundle !== null) {
      const selection: RouteSelectionSource = bundle.selectionSource;
      const isPrimaryCommit = this.state.committed === null;
      // The route on screen before this commit, and whether the rider chose it.
      const shown = this.state.selectedRouteId;
      const shownByRider = this.state.selectionSource === "rider";
      this.setCommitted(run, bundle, selection);
      // A later answer of the same attempt that names a different best ride
      // replaces the first route the rider was given. The first route stays in
      // the bundle, so choosing it again is the Undo.
      if (
        !isPrimaryCommit &&
        !shownByRider &&
        shown !== null &&
        bundle.selectedRouteId !== shown &&
        bundle.candidates.some((candidate) => candidate.id === shown)
      ) {
        this.state.upgrade = {
          fromRouteId: this.state.upgrade?.fromRouteId ?? shown,
          toRouteId: bundle.selectedRouteId,
        };
        this.emit();
      }
      if (isPrimaryCommit) {
        // A ride is on screen: the rider is no longer waiting on nothing.
        this.disarmDeadline(run);
        this.setPhase(run, "primary-ready");
        if (run.pending.size > 0) this.setPhase(run, "alternatives-loading");
      }
    }
    if (run.pending.size === 0) {
      if (this.state.committed !== null) {
        this.settle(run, "ready");
      } else if (
        run.reportRingCount + run.markRingCount > 0 &&
        run.answered.size > 0 &&
        run.candidates.length === 0
      ) {
        // The engine answered but found nothing with the rider's roads and spots
        // avoided: plan again without them and say so, instead of failing the plan.
        const skip = run.markRingCount > 0 && run.reportRingCount > 0 ? "marks" : "marks-and-reports";
        run.answered.clear();
        run.answeredCodes.clear();
        run.answeredMessages.clear();
        if (skip === "marks-and-reports") setRiderReportPlanStatus({ avoided: 0, couldNotAvoid: run.reportRingCount > 0 });
        // Asked afresh, so it has the whole wait again: an answer was not slow, it was no.
        this.disarmDeadline(run);
        this.armDeadline(run);
        void this.launch(run, run.input, skip);
      } else {
        this.fail(run, this.normalizeFailure(run));
      }
      return;
    }
    if (bundle === null) this.emit();
  }

  private buildBundle(run: Run): RouteBundle | null {
    const selection = this.selectCandidate(run);
    if (selection === null) return null;
    return deepFreeze<RouteBundle>({
      rideId: run.rideId,
      rideRevision: run.rideRevision,
      planningGeneration: run.generation,
      policyVersion: run.versions.routePolicy,
      graphVersion: run.versions.graph,
      evidenceVersion: run.versions.evidence,
      // Every candidate the attempt has, ineligible ones included: an
      // ineligible candidate explains itself through its eligibility failures.
      candidates: [...run.candidates],
      selectedRouteId: selection.id,
      selectionSource: selection.source,
      // 06 §15 roles: a pipeline-owned assignment wins when available; the
      // provider's stored hints are only the no-local-authority fallback.
      roles: this.rolesFor(run),
      createdAt: this.now(),
    });
  }

  /**
   * The selection placeholder (Task 3.3 replaces it): while the rider has not
   * chosen, the first eligible candidate of the highest-priority provider —
   * deterministic, arrival-order independent, and never an ineligible
   * candidate. A rider selection locks while its candidate is still present.
   */
  private selectCandidate(
    run: Run,
  ): { readonly id: RouteCandidateId; readonly source: RouteSelectionSource } | null {
    const sticky = this.state.selectedRouteId;
    if (this.state.selectionSource === "rider" && sticky !== null) {
      const chosen = run.candidates.find((candidate) => candidate.id === sticky);
      if (chosen !== undefined) return { id: chosen.id, source: "rider" };
      // A replan mints fresh candidate ids, so the id is only the fast path: the
      // route the rider chose is the one with their fingerprint, even when it
      // comes back under a new id.
      const remembered = this.state.selectedRouteFingerprint;
      if (remembered !== null) {
        const sameRoute = run.candidates.find(
          (candidate) => candidate.fingerprint === remembered,
        );
        if (sameRoute !== undefined) return { id: sameRoute.id, source: "rider" };
      }
      // The rider's route is not part of this revision: a bundle must select a
      // route it contains, so the automatic rule decides and says so.
    }
    // VNX-006: the automatic selection is the pipeline's best ride, with the
    // provider hint retained only when no pipeline role authority exists.
    const bestRide = this.rolesFor(run)["best-ride"];
    if (bestRide !== null) return { id: bestRide, source: "automatic" };
    for (const provider of this.providers) {
      const candidate = run.candidates.find(
        (entry) => entry.provider.providerId === provider.id && entry.eligibility.eligible,
      );
      if (candidate !== undefined) {
        return { id: candidate.id, source: "automatic" };
      }
    }
    return null;
  }

  private setCommitted(
    run: Run,
    bundle: RouteBundle,
    source: RouteSelectionSource,
  ): void {
    if (!this.isCurrent(run)) return;
    this.state.committed = bundle;
    this.state.lastGood = bundle;
    this.state.selectionSource = source;
    this.state.selectedRouteId = bundle.selectedRouteId;
    this.emit();
  }

  /**
   * Normalizes "no usable candidate" into the §29 codes: a provider that
   * never answered is an outage, an ineligible-only set is a constraint the
   * rider can relax, and anything else is a durable "no route here".
   */
  private normalizeFailure(run: Run): PlanningError {
    if (run.candidates.length > 0) {
      const codes: string[] = [];
      for (const candidate of run.candidates) {
        for (const failure of candidate.eligibility.failures) {
          if (!codes.includes(failure.code)) codes.push(failure.code);
        }
      }
      return {
        code: "constraint-conflict",
        message: `no candidate satisfied hard eligibility (${codes.length === 0 ? "unspecified" : codes.join(", ")})`,
        recoverable: true,
      };
    }
    if (run.answered.size === 0) {
      return {
        code: "provider-unavailable",
        message: "no provider answered the planning request",
        recoverable: true,
      };
    }
    // A provider that answered with a rider-actionable code decided this attempt:
    // "your constraints leave no eligible route" is something the rider can act on,
    // and it must not be flattened into the generic "no route here" (OGV-D-235).
    const answeredCodes = new Set(run.answeredCodes.values());
    const preferred = ANSWER_PRIORITY.find((code) => answeredCodes.has(code));
    if (preferred === "outside-coverage") {
      return { code: preferred, message: "the start is outside the area loops are made in", recoverable: false };
    }
    if (preferred !== undefined && preferred !== "no-route") {
      return {
        code: preferred,
        message: `no candidate satisfied the rider's constraints (${preferred})`,
        recoverable: true,
      };
    }
    const riderMessage = [...run.answeredMessages.values()][0];
    return {
      code: "no-route",
      message: "no provider produced a usable route",
      recoverable: false,
      ...(riderMessage === undefined ? {} : { riderMessage }),
    };
  }
}

/**
 * Creates one planning session controller. Both halves of the Wave-3 pipeline
 * story are optional at the call site: inject `pipeline` (and optionally a
 * `geometryStore`), or inject only a `geometryStore` and get the documented
 * placeholder pipeline.
 */
export function createPlanningController(
  deps: PlanningControllerDeps,
): PlanningController {
  const pipeline: CandidatePipeline =
    deps.pipeline !== undefined
      ? deps.pipeline
      : createStubCandidatePipeline({
          geometryStore: deps.geometryStore,
          ...(deps.now === undefined ? {} : { now: deps.now }),
        });
  return new PlanningSessionController(deps, pipeline);
}
