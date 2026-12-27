/**
 * GraphHopper baseline provider (17-IMPLEMENTATION-PLAN Task 2.2).
 *
 * Clean-room port of the legacy `graphhopper.ts` transport (baseline
 * `06785c00e2ad9b51d12b1a4bb6c655ebb0f606c7`) behind the VNext
 * `RouteCandidateProvider` port.
 *
 * ## What the adapter does and does not own
 *
 * It builds a request, posts it, normalizes the answer into candidates, and
 * reports failures in the §12 taxonomy. It never scores, never assigns a role,
 * never decides eligibility, never returns rider copy, and never imports a
 * planner store or a UI module (Rule E). An answer with no candidates is not
 * this adapter's choice to make: a zero-path response is a `no-route` failure,
 * and a provider outage is a rejection the planner may absorb (§3).
 *
 * ## Cancellation contract (06 §28)
 *
 * The caller's `signal` is passed into the engine call combined with a 30 s
 * timeout. The two aborts mean different things and are kept apart:
 *
 * - **Caller cancellation** rejects with the caller's own abort reason
 *   (`AbortError`), unchanged. A cancelled plan must not leave work running and
 *   must not be dressed up as a provider failure the fallback could retry.
 * - **Engine timeout** maps to `provider-timeout`, which is recoverable.
 *
 * The legacy adapter collapsed both into `ROUTE_CANCELLED` (HTTP 499), which
 * made a rider-cancelled plan indistinguishable from a hung router. That
 * deviation is deliberate and recorded as `OGV-D-164`.
 *
 * ## Degradation chain
 *
 * An active graph can predate a detail or an encoded value this deployment
 * requests. The legacy retry is preserved: one retry, once, either without the
 * detail the engine named or without the smoothness condition. The returned
 * candidates carry `providerMetadata.degraded = true`, so the pipeline can
 * treat their evidence as thinner rather than pretending nothing happened.
 */

import { MAX_PROVIDER_SKETCH_CORRIDOR_POINTS } from "@/application/planner/route-provider";
import type {
  ProviderCandidateSet,
  ProviderCapabilities,
  ProviderGraphFacts,
  ProviderRouteRequest,
  ProviderRoadSpan,
  RouteCandidateProvider,
} from "@/application/planner/route-provider";
import type { Coordinate } from "@/domain/ride/types";
import { boundingBoxOf, indexRoute, padBox } from "@/domain/geometry/line-index";
import { haversine } from "@/domain/geometry/analysis";
import { lineSketch, rideWithoutDeadEnds, rideWithoutStubs } from "@/domain/sketch/follow-line";
import { cumulativeMeters, routeShareNearLine } from "@/domain/sketch/snap";
import { countDeadEndSpurs } from "@/domain/geometry/dead-end-spurs";
import { GRAPHHOPPER_ENGINE_PROFILES } from "./profiles";
import {
  LOOP_ROUND_TRIP_KM_PER_MINUTE,
  REQUESTED_DETAILS,
  createGraphHopperRequest,
  requestWirePoints,
  type GraphHopperRequestBody,
  type GraphHopperSpanConstraint,
  type GraphHopperWirePoint,
} from "./request-builder";
import {
  HOSTED_MAX_SKETCH_ANCHORS,
  HOSTED_SKETCH_CHUNK_POINTS,
  SELF_HOSTED_SKETCH_CHUNK_POINTS,
  routeSketch,
  thinSketchAnchors,
} from "./sketch-routing";
import {
  GraphHopperProviderError,
  normalizeGraphHopperProviderError,
  parseGraphHopperPath,
  type GraphHopperPath,
  type GraphHopperResponse,
} from "./response-parser";
import { reachesPlace } from "./reach";
import { drawnInEnds, roundTheBlockFits, turnBackSpots } from "./turn-backs";

/** The provider id recorded as provenance (02 §10). */
export const GRAPHHOPPER_PROVIDER_ID = "graphhopper";

/** Default engine call budget (06 §29). */
export const DEFAULT_TIMEOUT_MS = 30_000;
/** The graph's own description answers at once; a slow one is treated as unknown. */
const GRAPH_INFO_TIMEOUT_MS = 3_000;

const ROUTE_PATH = "/route";

/**
 * Version reported when the response carries none. GraphHopper 11's `/route`
 * omits `info.version` in the baseline deployment, and 06 §2 pins GraphHopper 11
 * as the baseline, so the legacy fallback is preserved as a named constant
 * instead of a magic string. It is diagnostics only.
 */
const FALLBACK_ENGINE_VERSION = "11.0";

/** `Cannot find the path details: [name, other]` — names the graph cannot serve. */
const UNSUPPORTED_DETAIL_PATTERN = /Cannot find the path details: \[([^\]]+)\]/;
/** `'smoothness' not available` — an encoded value missing from an older graph. */
const UNSUPPORTED_ENCODED_VALUE_PATTERN = /'([^']+)' not available/;

/** Copy used when the engine cannot be reached at all. */
const UNREACHABLE_MESSAGE =
  "The routing service could not be reached. Try again in a moment.";

/** One chunk of a sketch: exactly these points, held to this band. */
interface SketchChunkOverride {
  readonly points: readonly GraphHopperWirePoint[];
  readonly band: readonly Coordinate[];
  /** The line-following request a mended loop sends in place of its own. */
  readonly request?: ProviderRouteRequest;
}

/** One engine answer for one discovery seed (or the one plain request). */
interface SeedAnswer {
  readonly paths: readonly GraphHopperPath[];
  readonly engineVersion: string;
  readonly degraded: boolean;
  /** The start bearing that answered, when a prize bearing had to turn off the map edge. */
  readonly heading?: number;
  /** The same question once more, changed so. */
  readonly around?: (changed: ChangedAsk) => Promise<RouteAttempt>;
}

/** Corrections a loop gets toward its ride time (OGV-D-262). */
const LOOP_CALIBRATION_PASSES = 3;
/**
 * The full plan starts no further ask for one seed after this long: no
 * correction and no dead-end re-ask. The other seeds have answered by then, a
 * rider is waiting on the slowest, and a lane that runs into its own deadline
 * loses the loops it already had.
 */
const LOOP_SEED_BUDGET_MS = 6_000;
/** The same, once another seed of this request already fits the ride time. */
const LOOP_SEED_BUDGET_FITTED_MS = 3_000;
/** A correction this close to a length already asked would only repeat it. */
const LOOP_SCALE_STEP_MIN = 0.03;
const LOOP_SCALE_MIN = 0.25;
const LOOP_SCALE_MAX = 2;
/** After a node-cap miss the same seed is asked again at this share of the distance. */
const LOOP_NODE_CAP_RETRY_SCALE = 0.5;
const isUnconnectedError = (caught: unknown): boolean =>
  caught instanceof GraphHopperProviderError &&
  /connection between locations not found/i.test(caught.providerDetail ?? "");
const LOOP_UNCONNECTED_NUDGE = 0.9;
/** What a capped search stands for when the next length is worked out. */
const LOOP_NODE_CAP_TIME_FACTOR = 2;
const isNodeCapError = (caught: unknown): boolean =>
  caught instanceof GraphHopperProviderError &&
  /maximum nodes exceeded/i.test(caught.providerDetail ?? "");
/**
 * Fresh seeds a loop gets when the engine's answer rides down a dead-end road
 * and back. The engine's round trip picks a far point and, when that point
 * sits at the end of a dead-end road, rides in and out; another seed picks
 * another point. Every line is still the engine's own.
 */
const LOOP_RESEED_ATTEMPTS = 2;
const LOOP_RESEED_STEP = 1_000_003;
/** A loop with its dead end cut off is the same ride when this share of it runs this near the first one, with no gap. */
const MENDED_SAME_SHARE = 0.97;
const MENDED_NEAR_METERS = 30;
const MENDED_JOIN_GAP_METERS = 1;
/** A ride that is mostly its dead end is not worth mending. */
const MENDED_LEAST_LEFT = 0.75;
/**
 * The quick first answer of a loop makes correction calls and dead-end re-asks
 * only while the answer is still quick. The full plan that follows keeps every
 * pass and decides the final pick.
 */
const FIRST_ANSWER_RESEED_BUDGET_MS = 2_000;
/**
 * A seed that has not answered after this long is probably one the engine is
 * wandering on (one call visited 12 million roads). A second seed starts then,
 * and whichever answers first is the first answer.
 */
const FIRST_ANSWER_HEDGE_MS = 3_500;
/**
 * Once this many directions have a clean loop of the asked length, the first
 * answer goes out. A direction the engine keeps answering far too short or far
 * too long (Hatboro 2 h: 35 and 131 miles in turn) held it up for seven seconds.
 */
const FIRST_ANSWER_ENOUGH = 2;
const FIRST_ANSWER_HEDGE_SEED_STEP = 3 * 1_000_003;

/** A question asked again: spots no ride may cross, and the app's own roads with an end drawn in. */
interface ChangedAsk {
  readonly closed: readonly Coordinate[];
  readonly roadSpans?: readonly ProviderRoadSpan[];
}

type PostRouteArguments = [
  details: readonly string[],
  omitSmoothness: boolean,
  roundTripSeed?: number,
  distanceScale?: number,
  chunk?: SketchChunkOverride,
  headingOverride?: number,
];

interface RouteAttempt {
  readonly response: Response;
  readonly payload: GraphHopperResponse;
}

/** The rider's own request, led along `line` instead of looking for a loop. */
function followingRequest(request: ProviderRouteRequest, line: readonly Coordinate[]): ProviderRouteRequest {
  const following: { -readonly [Key in keyof ProviderRouteRequest]: ProviderRouteRequest[Key] } = {
    ...request,
    options: { ...request.options, includeAlternatives: false },
    sketch: lineSketch(line, MAX_PROVIDER_SKETCH_CORRIDOR_POINTS),
  };
  delete following.discovery;
  delete following.keepLine;
  return following;
}

/** Options for {@link createGraphHopperProvider}. */
export interface GraphHopperProviderOptions {
  /** Origin of the routing engine, e.g. `http://127.0.0.1:8989`. */
  readonly baseUrl: string;
  readonly riderModesEnabled?: boolean;
  /**
   * Re-ask a loop with another seed when the engine's answer rides down a
   * dead-end road and back. On by default (never on the hosted plan, which
   * bills every call); a measurement that wants the engine's plain loop (the
   * scorecard's fastest-route baseline) turns it off.
   */
  readonly reseedDeadEndLoops?: boolean;
  /** Injectable `fetch` for tests and server-side transports. */
  readonly fetcher?: typeof fetch;
  /**
   * Engine call budget in milliseconds. Documented default is
   * {@link DEFAULT_TIMEOUT_MS}; the option exists so an operator can tune the
   * budget and so a suite can observe the timeout path without waiting 30 s.
   */
  readonly timeoutMs?: number;
  /**
   * Lets identical engine requests in flight (or answered in the last minute)
   * share one search. Off by default so a suite sees every call; the server
   * turns it on because one plan sends a first-route and a full request.
   */
  readonly shareIdenticalRequests?: boolean;
  /**
   * Route through GraphHopper's hosted Directions API instead of our own graph
   * (WORK-ORDER §1.2). The free plan answers only the stock `car` profile with no
   * custom model, so every answer is marked `basicRouting`: the rider's road
   * character and avoid rules were not applied, and the card says so.
   */
  readonly hosted?: { readonly apiKey: string };
  /**
   * Places no ride can pass though the graph says one can: closed bridges.
   * The engine is told about one only when its answer crosses it, because a
   * whole state's worth in every request made each search 3 to 40 times
   * slower (2026-12-23).
   */
  readonly closedSpots?: () => Promise<readonly Coordinate[]>;
}

/** An answer crosses a closed spot when it passes this near. */
const CLOSED_SPOT_METERS = 12;
/** A closed spot this near a point the rider asked for is theirs to reach. */
const CLOSED_SPOT_ASKED_METERS = 60;
/** The way round one closed bridge may cross the next. */
const CLOSED_SPOT_PASSES = 3;
/** An answer never waits longer than this for a way without a U-turn. */
const TURN_BACK_WAIT_MS = 3_500;
/** The first ride on the screen waits less: the full answer follows it. */
const TURN_BACK_WAIT_FIRST_ANSWER_MS = 1_000;
const TURN_BACK_PASSES = 3;

/** The closed spots any of these answers rides over. */
function closedSpotsOn(paths: readonly GraphHopperPath[], spots: readonly Coordinate[]): readonly Coordinate[] {
  if (spots.length === 0) return [];
  return [...new Set(paths.flatMap((path) => {
    const line = (path.points?.coordinates ?? []).map(([lon, lat]) => ({ lon, lat }));
    if (line.length < 2) return [];
    const box = padBox(boundingBoxOf(line), CLOSED_SPOT_METERS);
    const near = spots.filter(({ lon, lat }) => lon >= box.west && lon <= box.east && lat >= box.south && lat <= box.north);
    if (near.length === 0) return [];
    const route = indexRoute(line);
    return near.filter((spot) => route.passesWithin(spot, CLOSED_SPOT_METERS));
  }))];
}

function squareAround(centre: Coordinate): readonly Coordinate[] {
  const box = padBox(boundingBoxOf([centre]), CLOSED_SPOT_METERS);
  return [
    { lon: box.west, lat: box.south }, { lon: box.east, lat: box.south },
    { lon: box.east, lat: box.north }, { lon: box.west, lat: box.north },
  ];
}

/** The stock profile the hosted free plan serves. */
const HOSTED_PROFILE = "car";
/** Details the hosted graph does not carry; asking costs a failed credit. */
const HOSTED_UNSUPPORTED_DETAILS: ReadonlySet<string> = new Set(["urban_density", "max_speed_estimated"]);

/**
 * The port's road spans projected onto the builder's span shape (04 §17).
 *
 * The mapping is field-for-field because the builder's `GraphHopperSpanConstraint`
 * is the port's `ProviderRoadSpan` plus the optional label legacy locks carried;
 * VNext spans have no rider label, so none is fabricated.
 */
function spanConstraints(
  request: ProviderRouteRequest,
): readonly GraphHopperSpanConstraint[] {
  return (request.roadSpans ?? []).map((span) => ({
    id: span.id,
    mode: span.mode,
    direction: span.direction,
    anchors: span.anchors,
    ...(span.corridor === undefined ? {} : { corridor: span.corridor }),
    ...(span.corridorToleranceMeters === undefined
      ? {}
      : { corridorToleranceMeters: span.corridorToleranceMeters }),
  }));
}

/** The detail names a rejection says the active graph cannot serve. */
function unsupportedDetailsFrom(message: string | undefined): readonly string[] {
  if (message === undefined) return [];
  const matched = UNSUPPORTED_DETAIL_PATTERN.exec(message)?.[1];
  if (matched === undefined) return [];
  return matched
    .split(",")
    .map((detail) => detail.trim())
    .filter((detail) => detail.length > 0);
}

/** The encoded value a rejection says the active graph does not carry. */
function unsupportedEncodedValueFrom(message: string | undefined): string | null {
  if (message === undefined) return null;
  return UNSUPPORTED_ENCODED_VALUE_PATTERN.exec(message)?.[1] ?? null;
}

function detailFrom(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The engine could not place a loop's turn-around point on the map (it ran off the graph). */
const LOOP_POINT_MISS = /could not find a valid point|cannot find point|point \d+ is out of bounds/i;

const isPointMissError = (caught: unknown): boolean =>
  caught instanceof GraphHopperProviderError && LOOP_POINT_MISS.test(caught.providerDetail ?? "");

/** The seeds a loop tries when the caller does not narrow them. */
const DISCOVERY_SEED_COUNT = 3;

/**
 * The seed key for one loop. It is made only from what the rider asked for:
 * the start (to about 10 m), the ride time, the heading and the "try another"
 * count. It deliberately ignores the request id, which is a fresh random
 * number every time: hashing that gave the same Lancaster loop a different set
 * of engine seeds on each ask (54 mi, then 85 mi; QA-13). Only the id's
 * ":suffix" (balanced-curves, approach) is kept, so those searches still use
 * their own seed family.
 */
function discoveryKey(request: ProviderRouteRequest): string {
  const discovery = request.discovery;
  const suffixAt = request.requestId.indexOf(":");
  const suffix = suffixAt < 0 ? "" : request.requestId.slice(suffixAt);
  return [
    "loop",
    request.origin.lat.toFixed(4),
    request.origin.lon.toFixed(4),
    ...request.stops.map((stop) => `${stop.lat.toFixed(4)},${stop.lon.toFixed(4)}`),
    discovery?.targetMinutes ?? "",
    discovery?.headingDegrees ?? "",
    discovery?.variation ?? 0,
    suffix,
  ].join("|");
}

function discoverySeeds(key: string, count: number = DISCOVERY_SEED_COUNT): readonly number[] {
  // FNV-1a over the stable key: one loop request always gets the same three
  // bounded engine seeds; "Try another loop" changes the key's variation.
  let hash = 0x811c9dc5;
  for (const character of key) {
    hash = Math.imul(hash ^ character.charCodeAt(0), 0x01000193);
  }
  const base = hash >>> 0;
  const wanted = Number.isFinite(count)
    ? Math.max(1, Math.min(DISCOVERY_SEED_COUNT, Math.trunc(count)))
    : DISCOVERY_SEED_COUNT;
  return Array.from({ length: wanted }, (_, index) => (base + index) % 2_147_483_647);
}

/** An engine answer being fetched or just fetched, shared by identical requests. */
const SHARED_ATTEMPTS = new Map<string, { readonly attempt: Promise<RouteAttempt>; readonly at: number }>();
const SHARED_ATTEMPT_TTL_MS = 60_000;
const SHARED_ATTEMPT_LIMIT = 64;

class SharedAttemptAborted extends Error {}

function pruneSharedAttempts(): void {
  const now = Date.now();
  for (const [key, entry] of SHARED_ATTEMPTS) {
    if (now - entry.at > SHARED_ATTEMPT_TTL_MS || SHARED_ATTEMPTS.size > SHARED_ATTEMPT_LIMIT) SHARED_ATTEMPTS.delete(key);
  }
}

/** Waits for a shared answer but lets this caller's own signal end the wait. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        // An abort that came from the other caller's signal surfaces as a non-provider error.
        reject(error instanceof GraphHopperProviderError ? error : new SharedAttemptAborted());
      },
    );
  });
}

/**
 * Creates the GraphHopper baseline provider.
 *
 * The returned provider is stateless and safe to share: every call carries its
 * own request, signal and timeout.
 */
export function createGraphHopperProvider(
  options: GraphHopperProviderOptions,
): RouteCandidateProvider {
  const fetcher = options.fetcher ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const hosted = options.hosted;
  const routeUrl = `${options.baseUrl.replace(/\/+$/, "")}${ROUTE_PATH}${
    hosted === undefined ? "" : `?key=${encodeURIComponent(hosted.apiKey)}`
  }`;

  // What the running graph carries, read from /info once and kept. A failed
  // read is not kept, so the next plan asks again; a route rejection that names
  // an encoded value the cache claimed drops the cache too.
  let graphFacts: ProviderGraphFacts | null = null;
  let graphRead: Promise<ProviderGraphFacts | null> | null = null;
  const infoUrl = `${options.baseUrl.replace(/\/+$/, "")}/info`;
  const readGraph = (signal: AbortSignal): Promise<ProviderGraphFacts | null> => {
    if (graphFacts !== null) return Promise.resolve(graphFacts);
    if (hosted !== undefined) return Promise.resolve(null);
    graphRead ??= (async () => {
      try {
        const response = await fetcher(infoUrl, { method: "GET", signal: AbortSignal.any([signal, AbortSignal.timeout(GRAPH_INFO_TIMEOUT_MS)]) });
        if (!response.ok) return null;
        const payload = (await response.json()) as { readonly encoded_values?: unknown };
        const values = payload.encoded_values;
        const names = Array.isArray(values) ? values.filter((value): value is string => typeof value === "string")
          : typeof values === "object" && values !== null ? Object.keys(values) : null;
        if (names === null) return null;
        graphFacts = { encodedValues: names };
        return graphFacts;
      } catch {
        return null;
      } finally {
        graphRead = null;
      }
    })();
    return graphRead;
  };

  return {
    id: GRAPHHOPPER_PROVIDER_ID,

    graph: readGraph,

    ...(hosted !== undefined ? {} : {
      reaches: (origin: Coordinate, place: Coordinate, avoidTolls: boolean, signal: AbortSignal) =>
        reachesPlace(options.baseUrl, origin, place, avoidTolls, signal, fetcher),
    }),

    capabilities(): ProviderCapabilities {
      return {
        profiles: [...GRAPHHOPPER_ENGINE_PROFILES],
        supportsAlternatives: true,
        supportsAvoidPolygons: true,
      };
    },

    async candidates(
      request: ProviderRouteRequest,
      signal: AbortSignal,
    ): Promise<ProviderCandidateSet> {
      // A drawn line, and a road the rider asked for by name, stay theirs: the
      // planner warns about a closed bridge there instead of bending the line.
      const asked = [request.origin, ...request.stops, request.destination];
      const closedSpots = options.closedSpots === undefined || hosted !== undefined || request.sketch !== undefined || request.tracesLine === true
        ? []
        : (await options.closedSpots().catch(() => [])).filter((spot) =>
            !asked.some((point) => haversine(point, spot) <= CLOSED_SPOT_ASKED_METERS));

      const postRoute = (...ask: PostRouteArguments): Promise<RouteAttempt> => postRouteChanged({ closed: [] }, ...ask);
      const postRouteChanged = async (changed: ChangedAsk, ...ask: PostRouteArguments): Promise<RouteAttempt> => {
        let attempt = await postRouteAround(changed, ...ask);
        let around = changed.closed;
        for (let pass = 0; pass < CLOSED_SPOT_PASSES && attempt.response.ok; pass += 1) {
          const crossed = closedSpotsOn(attempt.payload.paths ?? [], closedSpots);
          if (crossed.length === 0) break;
          around = [...around, ...crossed];
          const next = await postRouteAround({ ...changed, closed: around }, ...ask);
          // No other way there: the ride keeps its road, and the planner says the bridge is closed.
          if (!next.response.ok) break;
          attempt = next;
        }
        return attempt;
      };

      const postRouteAround = async (
        { closed: around, roadSpans }: ChangedAsk,
        details: readonly string[],
        omitSmoothness: boolean,
        roundTripSeed?: number,
        distanceScale?: number,
        chunk?: SketchChunkOverride,
        headingOverride?: number,
      ): Promise<RouteAttempt> => {
        const own = chunk?.request ?? request;
        const sent = roadSpans === undefined ? own : { ...own, roadSpans };
        const startHeading = headingOverride ?? sent.discovery?.headingDegrees;
        const built = createGraphHopperRequest(around.length === 0 ? sent : {
          ...sent,
          avoidPolygons: [...sent.avoidPolygons, ...around.map(squareAround)],
        }, {
          ...(chunk === undefined ? {} : { points: chunk.points, sketchBand: chunk.band }),
          details: hosted === undefined
            ? details
            : details.filter((detail) => !HOSTED_UNSUPPORTED_DETAILS.has(detail)),
          riderModesEnabled: options.riderModesEnabled ?? process.env["OGV_RIDER_MODES"] !== "off",
          ...(graphFacts === null ? {} : { encodedValues: new Set(graphFacts.encodedValues) }),
          omitSmoothness,
          spans: spanConstraints(sent),
          ...(sent.discovery === undefined
            ? {}
            : {
                roundTrip: {
                  targetMinutes: sent.discovery.targetMinutes,
                  ...(roundTripSeed === undefined ? {} : { seed: roundTripSeed }),
                  ...(distanceScale === undefined ? {} : { distanceScale }),
                  // The hosted plan serves a plain car profile and bills every
                  // call, so it keeps its own estimate.
                  ...(hosted === undefined ? { kmPerMinute: LOOP_ROUND_TRIP_KM_PER_MINUTE } : {}),
                  // "Which way?" at the start of the loop. The engine biases
                  // the round trip toward this bearing; the returned line is
                  // measured against it afterwards (plan-service).
                  ...(startHeading === undefined ? {} : { heading: startHeading }),
                },
              }),
        });
        const body = hosted === undefined ? built : hostedBody(built);
        // The planner sends a first-route request and a full request for the
        // same ride at the same moment. The engine search for the main route is
        // identical in both, so the second caller shares it instead of paying
        // for it again (a 187 km search is ~8 s of CPU).
        if (options.shareIdenticalRequests !== true) return fetchAttempt(body);
        const shareKey = `${routeUrl}\n${JSON.stringify(body)}`;
        const shared = SHARED_ATTEMPTS.get(shareKey);
        if (shared !== undefined) {
          try {
            return await abortable(shared.attempt, signal);
          } catch (caught) {
            // The first caller's own cancellation is not this caller's: ask again.
            if (signal.aborted) throw signal.reason;
            if (!(caught instanceof SharedAttemptAborted)) throw caught;
          }
        }
        const run = postOnce(body, shareKey);
        return run;
      };

      const postOnce = (body: unknown, shareKey: string): Promise<RouteAttempt> => {
        const attempt = fetchAttempt(body);
        SHARED_ATTEMPTS.set(shareKey, { attempt, at: Date.now() });
        pruneSharedAttempts();
        attempt.then(
          (done) => { if (!done.response.ok) SHARED_ATTEMPTS.delete(shareKey); },
          () => { SHARED_ATTEMPTS.delete(shareKey); },
        );
        return attempt;
      };

      const fetchAttempt = async (body: unknown): Promise<RouteAttempt> => {
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const combined = AbortSignal.any([signal, timeoutSignal]);
        let response: Response;
        try {
          response = await fetcher(routeUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
            signal: combined,
          });
        } catch (caught) {
          // The caller owns cancellation: its reason travels unchanged, so the
          // planner sees an abort and never a retryable provider failure.
          if (signal.aborted) {
            const reason: unknown = signal.reason;
            throw reason;
          }
          if (timeoutSignal.aborted) {
            throw new GraphHopperProviderError(
              "The routing service did not answer in time.",
              "provider-timeout",
              { recoverable: true },
            );
          }
          throw new GraphHopperProviderError(UNREACHABLE_MESSAGE, "provider-unavailable", {
            recoverable: true,
            providerDetail: detailFrom(caught),
          });
        }

        let payload: GraphHopperResponse;
        try {
          payload = (await response.json()) as GraphHopperResponse;
        } catch (caught) {
          throw new GraphHopperProviderError(
            "The routing service returned an answer that could not be read.",
            "provider-unavailable",
            { httpStatus: 502, providerDetail: detailFrom(caught) },
          );
        }
        return { response, payload };
      };

      const details = [...REQUESTED_DETAILS];
      const seeds = request.discovery === undefined ? [undefined] : discoverySeeds(discoveryKey(request), request.discovery.seedCount);
      // A prize loop gives each engine seed its own start bearing
      // (`discovery.prize`); a seed without one lets the engine choose.
      const seedHeadings = request.discovery?.prize?.seedHeadings ?? [];
      const answerFor = async (
        seed: number | undefined,
        distanceScale?: number,
        chunk?: SketchChunkOverride,
        heading?: number,
      ): Promise<SeedAnswer> => {
        let attempt = await postRoute(details, false, seed, distanceScale, chunk, heading);
        let degraded = false;
        let turnedHeading: number | undefined;
        let sentDetails: readonly string[] = details;
        let sentOmitSmoothness = false;

        if (!attempt.response.ok) {
          const unsupportedDetails = unsupportedDetailsFrom(attempt.payload.message);
          const unsupportedEncodedValue = unsupportedEncodedValueFrom(attempt.payload.message);
          if (unsupportedDetails.length > 0 || unsupportedEncodedValue === "smoothness") {
            degraded = true;
            sentDetails = unsupportedDetails.length === 0
              ? details
              : details.filter((detail) => !unsupportedDetails.includes(detail));
            sentOmitSmoothness = unsupportedEncodedValue === "smoothness";
            attempt = await postRoute(sentDetails, sentOmitSmoothness, seed, distanceScale, chunk, heading);
          }
        }

        // Near the edge of the map (a start a few miles from Maryland) a loop's
        // random first leg can point off the graph, and the engine answers
        // "Could not find a valid point". When the rider did not pick a way,
        // the same seed is asked again pointing the other three ways.
        if (
          !attempt.response.ok && hosted === undefined && chunk === undefined && request.discovery !== undefined &&
          request.discovery.headingDegrees === undefined && LOOP_POINT_MISS.test(attempt.payload.message ?? "")
        ) {
          const first = heading ?? ((seed ?? 0) * 137) % 360;
          // A prize bearing turns a little either way before it gives up its
          // direction; an engine-chosen one tries the other three ways.
          const turns = heading === undefined ? [90, 180, 270] : [35, 325, 90];
          // Only an off-map miss turns again: any other refusal goes on to its own handling.
          for (const turn of turns) {
            if (attempt.response.ok || signal.aborted || !LOOP_POINT_MISS.test(attempt.payload.message ?? "")) break;
            attempt = await postRoute(sentDetails, sentOmitSmoothness, seed, distanceScale, chunk, (first + turn) % 360);
            if (attempt.response.ok && heading !== undefined) turnedHeading = (first + turn) % 360;
          }
        }

        if (!attempt.response.ok) {
          if (/og_[a-z_]+/.test(attempt.payload.message ?? "")) graphFacts = null;
          throw normalizeGraphHopperProviderError(
            attempt.response.status,
            attempt.payload.message ?? attempt.response.statusText,
          );
        }
        const paths = attempt.payload.paths ?? [];
        if (paths.length === 0) {
          throw normalizeGraphHopperProviderError(422, attempt.payload.message ?? "No route was found");
        }
        return {
          paths,
          engineVersion: attempt.payload.info?.version ?? FALLBACK_ENGINE_VERSION,
          degraded,
          ...(turnedHeading === undefined ? {} : { heading: turnedHeading }),
          ...(chunk !== undefined ? {} : {
            around: (changed: ChangedAsk) => postRouteChanged(changed, sentDetails, sentOmitSmoothness, seed, distanceScale, undefined, turnedHeading ?? heading),
          }),
        };
      };

      // A loop's distance is an estimate the engine does not honor exactly
      // (a 3 h ask came back 5 h 25 min): re-ask the same seed with the
      // distance scaled by how far the answer missed, and keep the closest.
      // The scale that produced the kept answer travels with it, so a fresh
      // seed in the same country can start from what this one learned.
      const calibrateSeed = async (
        seed: number | undefined,
        startScale = 1,
        stopAt: () => number = () => Number.POSITIVE_INFINITY,
        startHeading?: number,
      ): Promise<{ readonly answer: SeedAnswer; readonly scale: number; readonly heading?: number }> => {
        const discovery = request.discovery;
        let firstScale = startScale;
        let best: SeedAnswer;
        // A prize bearing that had to turn off the map edge keeps its turn for
        // the corrections that follow, instead of missing the edge again.
        let heading = startHeading;
        try {
          best = await answerFor(seed, startScale === 1 ? undefined : startScale, undefined, heading);
        } catch (caught) {
          // The search ran into the node cap: this seed's loop is far bigger
          // than asked. Or no loop of this length fits between the coast and
          // the map's edge (Cape May). Ask again for a smaller one (cheap)
          // instead of losing the seed.
          if (
            discovery === undefined || signal.aborted || !(isNodeCapError(caught) || isPointMissError(caught)) ||
            startScale * LOOP_NODE_CAP_RETRY_SCALE < LOOP_SCALE_MIN
          ) throw caught;
          firstScale = startScale * LOOP_NODE_CAP_RETRY_SCALE;
          best = await answerFor(seed, firstScale, undefined, heading);
        }
        heading = best.heading ?? heading;
        let bestScale = firstScale;
        if (discovery === undefined) return { answer: best, scale: bestScale, ...(heading === undefined ? {} : { heading }) };
        const targetMs = discovery.targetMinutes * 60_000;
        const toleranceMs = discovery.toleranceMinutes * 60_000;
        const miss = (answer: SeedAnswer): number =>
          Math.abs((answer.paths[0]?.time ?? Number.POSITIVE_INFINITY) - targetMs);
        // The engine's loop does not grow evenly with the length asked: one
        // seed answered 47 min for 43 km and 254 min for 90 km. Once an answer
        // on each side of the ride time is known, the next ask goes between
        // them (the longest too-short length and the shortest too-long one);
        // scaling by the miss alone jumps from one side to the other.
        interface Bound { readonly scale: number; readonly time: number }
        let under: Bound | undefined;
        let over: Bound | undefined;
        // A length whose turn-around point has no road to it is asked once more, a
        // little shorter, instead of ending this seed's corrections.
        let nudge = 1;
        let last: Bound = { scale: firstScale, time: best.paths[0]?.time ?? 0 };
        for (let pass = 0; pass < LOOP_CALIBRATION_PASSES && Date.now() < stopAt(); pass += 1) {
          if (last.time <= 0 || miss(best) <= toleranceMs) break;
          if (last.time < targetMs) {
            if (under === undefined || last.scale > under.scale) under = last;
          } else if (over === undefined || last.scale < over.scale) over = last;
          const wanted = under !== undefined && over !== undefined
            ? under.scale + ((over.scale - under.scale) * (targetMs - under.time)) / (over.time - under.time)
            : (last.scale * targetMs) / last.time;
          const scale = Math.min(LOOP_SCALE_MAX, Math.max(LOOP_SCALE_MIN, wanted * nudge));
          if ([under, over].some((bound) => bound !== undefined && Math.abs(scale - bound.scale) < LOOP_SCALE_STEP_MIN * bound.scale)) break;
          let next: SeedAnswer;
          try {
            next = await answerFor(seed, scale, undefined, heading);
          } catch (caught) {
            if (signal.aborted) throw caught;
            // A capped search says this length runs far too long: count it as
            // an answer well over the ride time and ask in between.
            if (isNodeCapError(caught)) {
              last = { scale, time: targetMs * LOOP_NODE_CAP_TIME_FACTOR };
              continue;
            }
            if (nudge === 1 && isUnconnectedError(caught)) {
              nudge = LOOP_UNCONNECTED_NUDGE;
              pass -= 1;
              continue;
            }
            break;
          }
          heading = next.heading ?? heading;
          last = { scale, time: next.paths[0]?.time ?? 0 };
          if (miss(next) < miss(best)) {
            best = next;
            bestScale = scale;
          }
        }
        return { answer: best, scale: bestScale, ...(heading === undefined ? {} : { heading }) };
      };

      const followLine = async (sent: ProviderRouteRequest): Promise<SeedAnswer & { readonly joinGapMeters: number }> => {
        const routed = await routeSketch({
          request: sent,
          wirePoints: hosted === undefined
            ? requestWirePoints(sent)
            : thinSketchAnchors(requestWirePoints(sent), HOSTED_MAX_SKETCH_ANCHORS),
          maxPointsPerRequest:
            hosted === undefined ? SELF_HOSTED_SKETCH_CHUNK_POINTS : HOSTED_SKETCH_CHUNK_POINTS,
          signal,
          routeChunk: async (points, band) => {
            const answer = await answerFor(undefined, undefined, { points, band, request: sent });
            return {
              path: answer.paths[0] as GraphHopperPath,
              engineVersion: answer.engineVersion,
              degraded: answer.degraded,
            };
          },
        });
        return { paths: [routed.path], engineVersion: routed.engineVersion, degraded: routed.degraded, joinGapMeters: routed.joinGapMeters };
      };

      const lineOf = (answer: SeedAnswer): readonly Coordinate[] =>
        (answer.paths[0]?.points?.coordinates ?? []).map(([lon, lat]) => ({ lon, lat }));
      const retraces = (answer: SeedAnswer): boolean => {
        return countDeadEndSpurs(lineOf(answer)) > 0;
      };
      /** How far an answer is from the ride time asked, 0 when it fits. */
      const timeMiss = (answer: SeedAnswer): number => {
        const discovery = request.discovery;
        if (discovery === undefined) return 0;
        const off = Math.abs((answer.paths[0]?.time ?? Number.POSITIVE_INFINITY) - discovery.targetMinutes * 60_000);
        return off <= discovery.toleranceMinutes * 60_000 ? 0 : off;
      };
      /**
       * A good loop with one dead end on it is still a good loop: the dead end
       * is cut off its line and the engine follows the rest (State College,
       * 2026-12-24: 23 miles of gravel were thrown away for one 400 m stub).
       * It has to come back as that same ride. The loop search kept to roads a
       * followed line is not held to (`og_through`, mapped dirt), so anything
       * else is `null`, and so is an answer later than `stopAt`.
       */
      const mended = async (
        answer: SeedAnswer,
        stopAt: () => number,
        without: (line: readonly Coordinate[]) => readonly Coordinate[] | null = rideWithoutDeadEnds,
      ): Promise<SeedAnswer | null> => {
        // A loop through chosen stops or roads may ride a dead end to reach one of them.
        const { discovery } = request;
        if (discovery === undefined || request.stops.length + request.shaping.length + (request.roadSpans?.length ?? 0) > 0) return null;
        const line = lineOf(answer);
        const rest = without(line);
        if (rest === null) return null;
        // What is left takes at most the whole time, and by its share of the length about this much.
        const time = answer.paths[0]?.time ?? 0;
        const share = (cumulativeMeters(rest).at(-1) ?? 0) / Math.max(1, cumulativeMeters(line).at(-1) ?? 0);
        if (share < MENDED_LEAST_LEFT || time < (discovery.targetMinutes - discovery.toleranceMinutes) * 60_000) return null;
        if (time * share > (discovery.targetMinutes + discovery.toleranceMinutes) * 60_000) return null;
        const left = stopAt() - Date.now();
        if (left <= 0) return null;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const again = await Promise.race([
            followLine(followingRequest(request, rest)),
            new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), left); }),
          ]);
          const same = again !== null && !retraces(again) && timeMiss(again) === 0 &&
            again.joinGapMeters <= MENDED_JOIN_GAP_METERS &&
            closedSpotsOn(again.paths, closedSpots).length === 0 &&
            routeShareNearLine(lineOf(again), rest, MENDED_NEAR_METERS) >= MENDED_SAME_SHARE;
          return same ? again : null;
        } catch (caught) {
          if (signal.aborted) throw caught;
          return null;
        } finally {
          clearTimeout(timer);
        }
      };
      // A loop that rides down a dead-end road and back, or that its
      // corrections could not bring to the ride time, is re-asked with another
      // seed while the answer is still quick. When no seed gives a clean loop
      // of the right length, the closest one stands: the planner decides what
      // to do with it, the adapter does not hide it.
      const quickOne = async (seed: number, heading?: number): Promise<SeedAnswer> => {
        const started = Date.now();
        // No more asks once the answer has gone out; one in flight runs out, as
        // the full plan may be sharing it.
        const until = (budgetMs: number) => (): number => enoughLoops() ? 0 : started + budgetMs;
        // A seed the engine cannot place a loop on is replaced by the next one,
        // while there is still time, instead of costing the rider the first answer.
        let firstFailure: unknown;
        let first: Awaited<ReturnType<typeof calibrateSeed>> | undefined;
        let kept: { readonly answer: SeedAnswer; readonly faults: number; readonly off: number } | undefined;
        const consider = (answer: SeedAnswer): boolean => {
          const off = timeMiss(answer);
          const faults = (off > 0 ? 1 : 0) + (options.reseedDeadEndLoops !== false && retraces(answer) ? 1 : 0);
          if (kept === undefined || faults < kept.faults || (faults === kept.faults && off < kept.off)) kept = { answer, faults, off };
          return faults === 0;
        };
        try {
          first = await calibrateSeed(seed, 1, until(FIRST_ANSWER_RESEED_BUDGET_MS), heading);
        } catch (caught) {
          if (signal.aborted || hosted !== undefined) throw caught;
          firstFailure = caught;
        }
        if (first !== undefined && (options.reseedDeadEndLoops === false || hosted !== undefined || consider(first.answer))) return first.answer;
        if (first !== undefined && retraces(first.answer)) {
          const clean = await mended(first.answer, until(FIRST_ANSWER_RESEED_BUDGET_MS));
          if (clean !== null) return clean;
        }
        for (let attempt = 1; attempt <= LOOP_RESEED_ATTEMPTS; attempt += 1) {
          if (Date.now() > until(FIRST_ANSWER_RESEED_BUDGET_MS)()) break;
          try {
            const again = await calibrateSeed((seed + attempt * LOOP_RESEED_STEP) % 2_147_483_647, first?.scale ?? 1, until(2 * FIRST_ANSWER_RESEED_BUDGET_MS), first?.heading ?? heading);
            if (consider(again.answer)) return again.answer;
          } catch (caught) {
            if (signal.aborted) throw caught;
            firstFailure ??= caught;
          }
        }
        if (kept === undefined) throw firstFailure;
        return kept.answer;
      };
      /** The directions (by place in `seeds`) that have a clean loop of the asked length. */
      const cleanLoops = new Set<number>();
      const enoughLoops = (): boolean => cleanLoops.size >= FIRST_ANSWER_ENOUGH;
      const quick = (seed: number, heading?: number): Promise<SeedAnswer> => {
        const primary = quickOne(seed, heading);
        return new Promise<SeedAnswer>((resolve, reject) => {
          let open = 1;
          let failure: unknown;
          const settle = (run: Promise<SeedAnswer>): void => {
            run.then(resolve, (caught: unknown) => {
              failure ??= caught;
              open -= 1;
              if (open === 0) reject(failure);
            });
          };
          settle(primary);
          const timer = setTimeout(() => {
            if (signal.aborted || enoughLoops()) return;
            open += 1;
            settle(quickOne((seed + FIRST_ANSWER_HEDGE_SEED_STEP) % 2_147_483_647, heading));
          }, FIRST_ANSWER_HEDGE_MS);
          const clear = (): void => clearTimeout(timer);
          primary.then(clear, () => undefined);
        });
      };
      // Set once any seed of this request has a loop of the asked length.
      let fitted = false;
      const calibrated = async (seed: number | undefined, heading?: number): Promise<SeedAnswer> => {
        if (seed !== undefined && request.discovery?.firstAnswer === true) return quick(seed, heading);
        const started = Date.now();
        const stopAt = (): number => started + (fitted ? LOOP_SEED_BUDGET_FITTED_MS : LOOP_SEED_BUDGET_MS);
        const first = await calibrateSeed(seed, 1, stopAt, heading);
        if (request.discovery !== undefined && timeMiss(first.answer) === 0) fitted = true;
        // The hosted free plan bills every call, so it never gets the extra asks.
        if (seed === undefined || options.reseedDeadEndLoops === false || hosted !== undefined || !retraces(first.answer)) {
          return first.answer;
        }
        const clean = await mended(first.answer, stopAt);
        if (clean !== null) {
          fitted = true;
          return clean;
        }
        // A loop is re-asked for a dead end only when it fits the ride time:
        // one its corrections could not fit is passed over anyway, and around
        // some seeds the engine jumps between loop sizes (Green Buch,
        // 2026-12-13: 53 and 155 minutes either side of 93, six more asks;
        // Hatboro 3 h: every ask near 5 hours, ten more seconds).
        if (timeMiss(first.answer) > 0) return first.answer;
        for (let attempt = 1; attempt <= LOOP_RESEED_ATTEMPTS && Date.now() < stopAt(); attempt += 1) {
          let again: SeedAnswer;
          try {
            again = (await calibrateSeed((seed + attempt * LOOP_RESEED_STEP) % 2_147_483_647, first.scale, stopAt, first.heading ?? heading)).answer;
          } catch (caught) {
            if (signal.aborted) throw caught;
            continue;
          }
          if (!retraces(again) && timeMiss(again) === 0) return again;
        }
        return first.answer;
      };

      /** The answer without its U-turns in the road, where the engine knows a way (see `turn-backs.ts`). */
      const withoutTurnBacks = async (answer: SeedAnswer): Promise<SeedAnswer> => {
        const { around } = answer;
        if (around === undefined || hosted !== undefined || request.sketch !== undefined || request.tracesLine === true) return answer;
        const spotsOf = (path: GraphHopperPath): readonly Coordinate[] => turnBackSpots(path, request.origin, [...request.stops, request.destination]);
        const at = answer.paths.findIndex((path) => spotsOf(path).length > 0);
        const turning = answer.paths[at];
        if (turning === undefined) return answer;
        const deadEnds = countDeadEndSpurs(lineOf({ ...answer, paths: [turning] }));
        // A loop of the wrong length, or with more than this one dead end, is passed
        // over anyway: its asks would only hold up the good ones (Oakland MD,
        // 2026-12-25: 174 asks for 90, and the loop with 10 gravel miles came too late).
        if (request.discovery !== undefined && (deadEnds > 1 || timeMiss({ ...answer, paths: [turning] }) > 0)) return answer;
        const fits = (path: GraphHopperPath): boolean =>
          roundTheBlockFits(turning.time, path.time, request.discovery) && closedSpotsOn([path], closedSpots).length === 0 &&
          countDeadEndSpurs(lineOf({ ...answer, paths: [path] })) <= deadEnds;
        const stopAt = Date.now() + (request.discovery?.firstAnswer === true ? TURN_BACK_WAIT_FIRST_ANSWER_MS : TURN_BACK_WAIT_MS);
        // Past a corner and straight back is cut off, and the rest of the ride kept as it was.
        const cut = await mended({ ...answer, paths: [turning] }, () => stopAt, (line) => rideWithoutStubs(line, spotsOf(turning)));
        const whole = cut?.paths[0];
        if (whole !== undefined && spotsOf(whole).length === 0) return { ...answer, paths: answer.paths.map((old, index) => index === at ? whole : old) };
        let best = turning;
        let changed: ChangedAsk = { closed: [] };
        let next: GraphHopperPath | undefined = turning;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), Math.max(0, stopAt - Date.now())); });
        try {
          // Closed at one gate, the engine likes to turn round at the next one.
          for (let pass = 0; pass < TURN_BACK_PASSES && next !== undefined && spotsOf(next).length > 0; pass += 1) {
            const drawnIn = drawnInEnds(changed.roadSpans ?? request.roadSpans ?? [], lineOf({ ...answer, paths: [next] }));
            changed = drawnIn === null ? { ...changed, closed: [...changed.closed, ...spotsOf(next)] } : { ...changed, roadSpans: drawnIn };
            const attempt: RouteAttempt | null = await Promise.race([around(changed), late]);
            next = attempt?.response.ok === true ? attempt.payload.paths?.[0] : undefined;
            if (next !== undefined && spotsOf(next).length < spotsOf(best).length && fits(next)) best = next;
          }
        } catch (caught) {
          if (signal.aborted) throw caught;
        } finally {
          clearTimeout(timer);
        }
        return best === turning ? answer : { ...answer, paths: answer.paths.map((old, index) => index === at ? best : old) };
      };

      // A drawn route is chunked, reviewed against the drawing and repaired
      // once (OGV-D-285). A must-use span re-orders the wire points, so a sketch
      // with one keeps the single request it always had.
      const sketchRouted =
        request.sketch !== undefined &&
        request.discovery === undefined &&
        !(request.roadSpans ?? []).some((span) => span.mode === "must" && span.anchors.length >= 2);
      const quickAnswer = request.discovery?.firstAnswer === true;
      const settledAnswers = await settledUntil(seeds.map(async (seed, at) => {
        const answer = sketchRouted ? await followLine(request) : await withoutTurnBacks(await calibrated(seed, seedHeadings[at]));
        if (quickAnswer && timeMiss(answer) === 0 && !retraces(answer)) cleanLoops.add(at);
        return answer.paths.map((path, index) => parseGraphHopperPath(path, {
          providerId: GRAPHHOPPER_PROVIDER_ID,
          profile: request.profile,
          index,
          engineVersion: answer.engineVersion,
          degraded: answer.degraded,
        })).map((candidate) => hosted === undefined ? candidate : {
          ...candidate,
          providerMetadata: { ...candidate.providerMetadata, basicRouting: true },
        });
      }), enoughLoops);
      // Two rides that fit are choice enough: one that does not is left out.
      const answers = settledAnswers.flatMap((answer, at) =>
        answer?.status === "fulfilled" && (!enoughLoops() || cleanLoops.has(at)) ? answer.value : [],
      );
      if (answers.length === 0) {
        const failure = settledAnswers.find(
          (answer): answer is PromiseRejectedResult => answer?.status === "rejected",
        );
        throw failure?.reason ?? new GraphHopperProviderError(
          "The routing service returned no loop candidates.",
          "no-route",
        );
      }
      return { candidates: answers };
    },
  };
}

/** `Promise.allSettled`, except that it stops waiting once `enough`: a run still going then is `undefined`. */
function settledUntil<Value>(runs: readonly Promise<Value>[], enough: () => boolean): Promise<readonly (PromiseSettledResult<Value> | undefined)[]> {
  return new Promise((resolve) => {
    const settled: (PromiseSettledResult<Value> | undefined)[] = runs.map(() => undefined);
    const note = (at: number, result: PromiseSettledResult<Value>): void => {
      settled[at] = result;
      if (enough() || settled.every((entry) => entry !== undefined)) resolve([...settled]);
    };
    if (runs.length === 0) resolve([]);
    runs.forEach((run, at) => run.then(
      (value) => note(at, { status: "fulfilled", value }),
      (reason: unknown) => note(at, { status: "rejected", reason }),
    ));
  });
}

/**
 * The hosted free-plan body: the stock profile, no custom model, and no
 * headings (the free plan has no flexible mode, and headings need it).
 */
function hostedBody(body: GraphHopperRequestBody): GraphHopperRequestBody {
  const unsupported = new Set(["custom_model", "headings", "heading_penalty"]);
  return Object.fromEntries([
    ...Object.entries(body).filter(([name]) => !unsupported.has(name)),
    ["profile", HOSTED_PROFILE],
  ]) as unknown as GraphHopperRequestBody;
}
