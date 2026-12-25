/**
 * "Ride this" from Explore: the route a rider was reading opens in the planner
 * as that ride's own line.
 *
 * A catalog route already carries the line it is published with, and the route
 * page has just drawn it. Opening the planner by re-planning the same start and
 * finish made the rider wait for an answer they had already seen, and it could
 * come back as a different line than the one they chose. So the ride is opened
 * the way a saved ride opens (a derivative document the planner restores) and
 * the line it was read with is handed over as the answer for that ride.
 *
 * What is handed over, and what is not:
 *
 * - the line is the catalog route's own geometry, stored in the same geometry
 *   store the planner reads, so nothing is re-measured or re-routed here;
 * - the distance and the time are the route's published numbers, and a route
 *   with neither is opened without a prepared answer instead of a guessed one;
 * - the answer claims no score and no evidence (`unscored`, evidence empty), so
 *   the planner keeps saying "surface unknown" rather than inventing a verdict.
 *
 * The same handoff opens a ride from My rides (R3-1, "saved means exact"): a
 * ride saved from the planner opens on the line it was saved with, its card's
 * numbers and its measured surface; an imported track opens on its own track.
 * Neither is planned again unless the rider asks ("Plan it again").
 *
 * The handoff is one short-lived session-storage record, so it survives the
 * client-side navigation and nothing else: it is dropped as soon as the planner
 * reads it, and it expires if it is never read.
 */

import { currentAvoidRings } from "@/application/persistence/marked-road-repository";
import type { GeometryStore } from "@/application/geometry/geometry-store";
import type { CatalogEntry } from "@/application/explore/catalog";
import { createExploreDerivative, parseCatalogEntry, sourceKindForEntry } from "@/application/explore/catalog";
import { estimatedRideSeconds } from "@/application/explore/ride-time-estimate";
import type { LibraryServicePort, NamedRide, SavedRideLine } from "@/application/library/library-service";
import type { ClientPlanningService } from "@/application/planner/client-planning-service";
import { UNSCORED_POLICY_VERSION } from "@/application/planner/planning-controller";
import { emptyRouteRoles, type PlanningSessionSnapshot } from "@/application/planner/planning-session";
import type { GeometryPayload } from "@/domain/geometry/types";
import type { GeometryRef, RideId } from "@/domain/ride/ids";
import type { BikeConstraintSnapshot, Coordinate, RideDocument } from "@/domain/ride/types";
import type {
  RouteBundle,
  RouteCandidate,
  RouteEvidence,
  RouteInstruction,
  RoutePublishedFacts,
  RouteScore,
  RouteScoreComponents,
  RouteWarning,
} from "@/domain/route/types";
import { asRouteCandidateId } from "@/domain/route/ids";

/** The one key the handoff uses; it holds one ride at a time. */
export const PREPARED_ROUTE_STORAGE_KEY = "opengravel.explore.ride-this";

/**
 * The catalog line a ride was opened with, kept past the handoff (one ride at a
 * time, in localStorage). Without it a reload re-planned the unchanged ride
 * through its checkpoints and silently replaced the published line: Loyalsock
 * State Forest Loop opened at 96 mi / 3 h 30 and came back from a reload as
 * 92 mi / 4 h 33 / 62 % dirt (mobile UX handoff, 2026-10-27). It is dropped
 * as soon as the ride is edited, because from then on the planner's answer is
 * the ride's own.
 */
export const KEPT_ROUTE_STORAGE_KEY = "opengravel.explore.kept-route";

/**
 * How long a prepared route waits for the planner. The planner is a client-side
 * navigation away, so this only has to cover a slow phone; an older record is a
 * leftover and is ignored rather than applied to whatever ride is open.
 */
export const PREPARED_ROUTE_TTL_MS = 90_000;

/**
 * The ride time a line nobody timed is estimated at, and the round the ride
 * page states it with. Both surfaces read the same module
 * (`application/explore/ride-time-estimate.ts`), so the planner's card and the
 * route page cannot state two numbers for the same line.
 */
export { estimatedRideSeconds };

/** The slice of Web Storage this module needs; the browser's sessionStorage. */
export interface PreparedRouteStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Where a handed-over line came from. Absent means a catalog route. */
export type PreparedRouteOrigin = "catalog" | "saved" | "import" | "planned";

/** One route handed from Explore or My rides to the planner, ready to be the answer. */
export interface PreparedRoute {
  readonly version: 1;
  readonly rideId: RideId;
  readonly rideRevision: number;
  readonly geometryRef: GeometryRef;
  readonly distanceMeters: number;
  readonly durationSeconds: number;
  readonly preparedAt: string;
  readonly origin?: PreparedRouteOrigin;
  /** The saved ride this line came from, for "Plan it again". */
  readonly sourceRideId?: RideId;
  /** Measured facts kept with a saved line; a catalog line carries none. */
  readonly evidence?: RouteEvidence;
  /**
   * The route's own published summary (surface, curves), kept so the planner
   * states the ride's facts instead of "surface unknown". Catalog rides only:
   * a saved or imported line carries its measured evidence instead.
   */
  readonly publishedFacts?: RoutePublishedFacts;
  readonly instructions?: readonly RouteInstruction[];
  /** A kept plan's own notices (basic routing, road work), shown again on reopen. */
  readonly warnings?: readonly RouteWarning[];
  /** False for a first look: rides were still being found and road work still checked. */
  readonly settled?: false;
  /** The spots the rider had reported when this was planned; absent for none. */
  readonly avoiding?: string;
}

/** The rider's own closed gates and rough spots, as one comparable value. */
function reportedSpots(): string {
  const rings = currentAvoidRings({ places: [] });
  return rings.length === 0 ? "" : JSON.stringify(rings);
}

/** A kept plan is reused for this long; after that its road facts are planned again. */
export const PLANNED_ROUTE_REUSE_MS = 6 * 60 * 60 * 1000;
/** A first look has had only the quick road checks, so it only covers a quick reopen. */
export const FIRST_LOOK_REUSE_MS = 10 * 60 * 1000;

function browserStorage(): PreparedRouteStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function keptStorage(): PreparedRouteStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function copyCoordinate(coordinate: Coordinate): Coordinate {
  return { lon: coordinate.lon, lat: coordinate.lat };
}

function knownMeters(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * Whether the route can be ridden as it is: a published catalog line with at
 * least two points. Everything else is a ride the planner has to plan.
 */
export function canOpenAsItsOwnRoute(entry: CatalogEntry): boolean {
  return entry.source === "catalog" && entry.geometry.length >= 2;
}

/** The ride's own distance and time, or `null` when the route states neither. */
function routeNumbers(entry: CatalogEntry): { readonly distanceMeters: number; readonly durationSeconds: number } | null {
  if (!knownMeters(entry.distanceKm)) return null;
  const distanceMeters = entry.distanceKm * 1000;
  if (knownMeters(entry.estimatedTimeMinutes)) {
    return { distanceMeters, durationSeconds: entry.estimatedTimeMinutes * 60 };
  }
  // The catalog carries no ride time: borrow the route page's estimate so the
  // planner's card does not state a second number.
  return { distanceMeters, durationSeconds: estimatedRideSeconds(distanceMeters) };
}

/**
 * The surface and curves a catalog route publishes, in its own words, or
 * `undefined` when it publishes neither.
 */
function publishedFactsOf(entry: CatalogEntry): RoutePublishedFacts | undefined {
  const surface = entry.surfaceSummary?.trim() ?? "";
  const curves = entry.curvatureSummary?.trim() ?? "";
  if (surface === "" && curves === "") return undefined;
  return {
    ...(surface === "" ? {} : { surfaceSummary: surface }),
    ...(curves === "" ? {} : { curvatureSummary: curves }),
  };
}

/** Write the one handoff record; `false` when this storage refuses it. */
function handOver(prepared: PreparedRoute, storage: PreparedRouteStorage): boolean {
  try {
    storage.setItem(PREPARED_ROUTE_STORAGE_KEY, JSON.stringify(prepared));
    return true;
  } catch {
    // A storage that refuses the write only costs the rider the replan.
    return false;
  }
}

/**
 * Store the route's line and leave the note the planner reads.
 *
 * Returns `null` (and writes nothing) when this route is not one that can be
 * ridden as it is, so the caller falls back to opening the ride plainly.
 */
export async function prepareExploreRoute(
  entry: CatalogEntry,
  document: RideDocument,
  geometryStore: Pick<GeometryStore, "put">,
  options: {
    readonly now?: () => string;
    readonly storage?: PreparedRouteStorage | null;
  } = {},
): Promise<PreparedRoute | null> {
  if (!canOpenAsItsOwnRoute(entry)) return null;
  const numbers = routeNumbers(entry);
  if (numbers === null) return null;
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  if (storage === null) return null;
  const now = options.now ?? ((): string => new Date().toISOString());
  const preparedAt = now();
  const publishedFacts = publishedFactsOf(entry);
  const record = await geometryStore.put(
    { kind: "line", coordinates: entry.geometry.map(copyCoordinate) },
    { kind: "route", now: preparedAt },
  );
  const prepared: PreparedRoute = {
    version: 1,
    rideId: document.rideId,
    rideRevision: document.revision,
    geometryRef: record.geometryRef,
    ...numbers,
    preparedAt,
    ...(publishedFacts === undefined ? {} : { publishedFacts }),
  };
  return handOver(prepared, storage) ? prepared : null;
}

/**
 * The ride the planner should restore on its next boot, when the rider opened
 * it from the map (first-minute wow, W5).
 *
 * The map is already inside the planner, and the page it navigates to restores
 * its last draft — which is the ride the rider was on, not the one they just
 * asked for. This marker names the ride to restore once, so the boot prefers it
 * even if the page being left flushes its own draft on the way out. It expires
 * like the prepared handoff: an old marker is a leftover, never an instruction.
 */
export const OPEN_RIDE_STORAGE_KEY = "opengravel.explore.open-ride";
export const OPEN_RIDE_TTL_MS = 90_000;

interface OpenRideMarker {
  readonly version: 1;
  readonly rideId: RideId;
  readonly requestedAt: string;
  /** What the planner says once when it opens the ride, e.g. why it replanned. */
  readonly message?: string;
}

/** The ride the next boot opens, and what it says about it once. */
export interface RideToRestore {
  readonly rideId: RideId;
  readonly message: string | null;
}

/** What a rider gets back when they tap "Ride this" on a curated map ride. */
export interface OpenedCatalogRide {
  readonly rideId: RideId;
  /** False when the route had no own line to hand over and will be planned. */
  readonly prepared: boolean;
}

/**
 * Open a catalog route exactly the way Explore's "Ride this" does: a derivative
 * ride document becomes the next active draft, and the route's own line is
 * handed to the planner as the answer for it.
 */
export async function openCatalogRide(
  entry: CatalogEntry,
  library: Pick<LibraryServicePort, "createDerivative">,
  geometryStore: Pick<GeometryStore, "put"> | null,
  options: {
    readonly now?: () => string;
    readonly bike?: BikeConstraintSnapshot;
  } = {},
): Promise<OpenedCatalogRide> {
  const now = options.now ?? ((): string => new Date().toISOString());
  const sourceDocument = createExploreDerivative(
    entry,
    now(),
    options.bike,
  );
  const opened = await library.createDerivative(
    sourceKindForEntry(entry),
    entry.id,
    sourceDocument,
    { title: entry.name },
  );
  let prepared = false;
  if (geometryStore !== null) {
    try {
      prepared = (await prepareExploreRoute(entry, opened, geometryStore, { now })) !== null;
    } catch {
      // A route that could not be handed over is still opened: the planner
      // plans it, which is what it does for every other ride.
      prepared = false;
    }
  }
  return { rideId: opened.rideId, prepared };
}

/** Keep the full catalog line in the library, not merely a working draft. */
export async function saveCatalogRide(
  entry: CatalogEntry,
  library: Pick<LibraryServicePort, "saveNamed">,
  options: { readonly now?: string; readonly bike?: BikeConstraintSnapshot } = {},
): Promise<NamedRide> {
  if (!canOpenAsItsOwnRoute(entry) || entry.geometryComplete === false) {
    throw new Error("The full catalog line is not available.");
  }
  const document = createExploreDerivative(entry, options.now, options.bike);
  const numbers = routeNumbers(entry);
  return library.saveNamed(document, {
    title: entry.name,
    ...(numbers === null ? {} : { bundleSummary: numbers }),
    plannedRoute: { geometry: entry.geometry, ...numbers },
  });
}

/** The catalog route a map card names, read from our own catalog route. */
export async function fetchCatalogRide(
  routeId: string,
  options: { readonly fetch?: typeof fetch } = {},
): Promise<CatalogEntry | null> {
  const fetcher = options.fetch ?? fetch;
  let response: Response;
  try {
    response = await fetcher(`/api/catalog/${encodeURIComponent(routeId)}`, { cache: "no-cache" });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return null;
  }
  const route = typeof payload === "object" && payload !== null && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)["route"]
    : undefined;
  return parseCatalogEntry(route);
}

/** What the planner says once when a saved ride had no line to open on. */
export const SAVED_LINE_MISSING_MESSAGE = "Planned again: the saved line was not stored.";

/**
 * A closure check belongs to the day it was asked. A saved line keeps none, so
 * its "checked" line says the check is out of date instead of "did not answer"
 * or, worse, a clear result from another day.
 */
function staleClosureCheck(): RouteEvidence[string] {
  return { value: null, status: "stale", confidence: null, provenance: [], reason: "Checked when the ride was saved, not today." };
}

/** What opening a ride from My rides did, for the caller's navigation. */
export interface OpenedLibraryRideHandoff {
  readonly rideId: RideId;
  /** True when the planner opens on the ride's own line, with no plan. */
  readonly prepared: boolean;
  /** Said once by the planner when it opens the ride; `null` for nothing. */
  readonly message: string | null;
}

/**
 * Open a ride from My rides the way "Ride this" opens a catalog route (R3-1):
 * a working copy becomes the next draft, and the ride's own line, kept when it
 * was saved or imported, is handed to the planner as its answer. A ride with no
 * line is planned, and says so when it should have had one.
 */
export async function openLibraryRide(
  rideId: RideId,
  library: Pick<LibraryServicePort, "openRide" | "openSavedRide">,
  geometryStore: Pick<GeometryStore, "put"> | null,
  options: {
    readonly now?: () => string;
    readonly storage?: PreparedRouteStorage | null;
  } = {},
): Promise<OpenedLibraryRideHandoff> {
  if (library.openSavedRide === undefined) {
    const document = await library.openRide(rideId);
    return { rideId: document.rideId, prepared: false, message: null };
  }
  const opened = await library.openSavedRide(rideId);
  const message = opened.lineMissing ? SAVED_LINE_MISSING_MESSAGE : null;
  if (opened.line === null || geometryStore === null) {
    return { rideId: opened.document.rideId, prepared: false, message };
  }
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  if (storage === null) return { rideId: opened.document.rideId, prepared: false, message };
  const now = options.now ?? ((): string => new Date().toISOString());
  const prepared = await prepareSavedLine(opened.line, opened.document, rideId, geometryStore, now());
  return { rideId: opened.document.rideId, prepared: handOver(prepared, storage), message };
}

async function prepareSavedLine(
  line: SavedRideLine,
  document: RideDocument,
  sourceRideId: RideId,
  geometryStore: Pick<GeometryStore, "put">,
  preparedAt: string,
): Promise<PreparedRoute> {
  // A copy, like a catalog line: the working ride must not lose its line when
  // the saved ride it came from is deleted.
  const record = await geometryStore.put(
    { kind: "line", coordinates: line.geometry.map(copyCoordinate) },
    { kind: "route", now: preparedAt },
  );
  const evidence: RouteEvidence = line.origin === "saved"
    ? { ...line.evidence, closures: staleClosureCheck() }
    : line.evidence;
  return {
    version: 1,
    rideId: document.rideId,
    rideRevision: document.revision,
    geometryRef: record.geometryRef,
    distanceMeters: line.distanceMeters,
    durationSeconds: line.durationSeconds ?? estimatedRideSeconds(line.distanceMeters),
    preparedAt,
    origin: line.origin,
    sourceRideId,
    evidence,
    ...(line.instructions === undefined ? {} : { instructions: line.instructions }),
  };
}

/** Write the one ride a map card's "Ride this" just asked the planner to open. */
export function markRideToRestore(
  rideId: RideId,
  options: {
    readonly now?: () => string;
    readonly storage?: PreparedRouteStorage | null;
    readonly message?: string | null;
  } = {},
): void {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  if (storage === null) return;
  const marker: OpenRideMarker = {
    version: 1,
    rideId,
    requestedAt: (options.now ?? ((): string => new Date().toISOString()))(),
    ...(options.message == null || options.message === "" ? {} : { message: options.message }),
  };
  try {
    storage.setItem(OPEN_RIDE_STORAGE_KEY, JSON.stringify(marker));
  } catch {
    // Without the marker the boot still restores the last draft; the ride the
    // rider asked for is durable and reachable from My rides.
  }
}

/** Read and drop the marker; an expired or malformed one is ignored. */
export function takeRideToRestore(options: {
  readonly now?: () => string;
  readonly storage?: PreparedRouteStorage | null;
  readonly maxAgeMs?: number;
} = {}): RideId | null {
  return takeRideToRestoreRequest(options)?.rideId ?? null;
}

/** The marker with its one-time message; read and dropped like `takeRideToRestore`. */
export function takeRideToRestoreRequest(options: {
  readonly now?: () => string;
  readonly storage?: PreparedRouteStorage | null;
  readonly maxAgeMs?: number;
} = {}): RideToRestore | null {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  if (storage === null) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(OPEN_RIDE_STORAGE_KEY);
    if (raw !== null) storage.removeItem(OPEN_RIDE_STORAGE_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record["version"] !== 1) return null;
  if (typeof record["rideId"] !== "string" || record["rideId"].length === 0) return null;
  if (typeof record["requestedAt"] !== "string" || !Number.isFinite(Date.parse(record["requestedAt"]))) return null;
  const now = Date.parse((options.now ?? ((): string => new Date().toISOString()))());
  if (!Number.isFinite(now) || now - Date.parse(record["requestedAt"]) > (options.maxAgeMs ?? OPEN_RIDE_TTL_MS)) return null;
  const message = typeof record["message"] === "string" && record["message"].trim() !== "" ? record["message"] : null;
  return { rideId: record["rideId"] as RideId, message };
}

/**
 * The ride this page load was opened to show, read at most once.
 *
 * Memoized for the same reason the prepared route is: React may render the
 * composition root twice, and the first render must not consume the marker and
 * lose the ride for the second.
 */
let pendingRideRestore: RideToRestore | null | undefined;

export function takeRideToRestoreOnce(): RideId | null {
  return takeRideToRestoreRequestOnce()?.rideId ?? null;
}

export function takeRideToRestoreRequestOnce(): RideToRestore | null {
  // A new marker means a new "Ride this": the map was opened earlier in this
  // page's life (client-side navigation keeps the module), and the old answer
  // (usually "nothing") must not hide the ride the rider just asked for (QA
  // 2026-12-15: map → Explore → Ride this planned a loop from Kutztown).
  if (pendingRideRestore === undefined || hasStored(OPEN_RIDE_STORAGE_KEY)) pendingRideRestore = takeRideToRestoreRequest();
  return pendingRideRestore;
}

/** True when this tab holds a handoff record under `key` that nothing has taken yet. */
function hasStored(key: string): boolean {
  try {
    return browserStorage()?.getItem(key) != null;
  } catch {
    return false;
  }
}

/** A parsed field that was present but malformed, distinct from an absent one. */
const INVALID_FACTS = Symbol("invalid-published-facts");

/**
 * The published summary as it was stored. Only strings survive: a record from
 * an older version, or one this store was never meant to hold, is ignored
 * rather than trusted into rider copy.
 */
function parsePublishedFacts(value: unknown): RoutePublishedFacts | undefined | typeof INVALID_FACTS {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return INVALID_FACTS;
  const record = value as Record<string, unknown>;
  const surface = record["surfaceSummary"];
  const curves = record["curvatureSummary"];
  if (surface !== undefined && typeof surface !== "string") return INVALID_FACTS;
  if (curves !== undefined && typeof curves !== "string") return INVALID_FACTS;
  const kept: { surfaceSummary?: string; curvatureSummary?: string } = {
    ...(typeof surface === "string" && surface.trim() !== "" ? { surfaceSummary: surface } : {}),
    ...(typeof curves === "string" && curves.trim() !== "" ? { curvatureSummary: curves } : {}),
  };
  return Object.keys(kept).length === 0 ? undefined : kept;
}

function parsePreparedRoute(value: unknown): PreparedRoute | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record["version"] !== 1) return null;
  if (typeof record["rideId"] !== "string" || record["rideId"].length === 0) return null;
  if (typeof record["rideRevision"] !== "number" || !Number.isSafeInteger(record["rideRevision"]) || record["rideRevision"] < 0) return null;
  if (typeof record["geometryRef"] !== "string" || record["geometryRef"].length === 0) return null;
  if (typeof record["preparedAt"] !== "string" || !Number.isFinite(Date.parse(record["preparedAt"]))) return null;
  if (typeof record["distanceMeters"] !== "number" || !Number.isFinite(record["distanceMeters"]) || record["distanceMeters"] <= 0) return null;
  if (typeof record["durationSeconds"] !== "number" || !Number.isFinite(record["durationSeconds"]) || record["durationSeconds"] <= 0) return null;
  const origin = record["origin"];
  if (origin !== undefined && origin !== "catalog" && origin !== "saved" && origin !== "import" && origin !== "planned") return null;
  const sourceRideId = record["sourceRideId"];
  if (sourceRideId !== undefined && (typeof sourceRideId !== "string" || sourceRideId.length === 0)) return null;
  const evidence = record["evidence"];
  if (evidence !== undefined && (typeof evidence !== "object" || evidence === null || Array.isArray(evidence))) return null;
  const publishedFacts = parsePublishedFacts(record["publishedFacts"]);
  if (publishedFacts === INVALID_FACTS) return null;
  const instructions = record["instructions"];
  if (instructions !== undefined && !Array.isArray(instructions)) return null;
  const warnings = record["warnings"];
  if (warnings !== undefined && !Array.isArray(warnings)) return null;
  return {
    version: 1,
    rideId: record["rideId"] as RideId,
    rideRevision: record["rideRevision"],
    geometryRef: record["geometryRef"] as GeometryRef,
    distanceMeters: record["distanceMeters"],
    durationSeconds: record["durationSeconds"],
    preparedAt: record["preparedAt"],
    ...(origin === undefined ? {} : { origin }),
    ...(sourceRideId === undefined ? {} : { sourceRideId: sourceRideId as RideId }),
    ...(evidence === undefined ? {} : { evidence: evidence as RouteEvidence }),
    ...(publishedFacts === undefined ? {} : { publishedFacts }),
    ...(instructions === undefined ? {} : { instructions: instructions as readonly RouteInstruction[] }),
    ...(warnings === undefined ? {} : { warnings: warnings as readonly RouteWarning[] }),
    ...(record["settled"] === false ? { settled: false as const } : {}),
    ...(typeof record["avoiding"] === "string" ? { avoiding: record["avoiding"] } : {}),
  };
}

/**
 * Read the handoff once: the record is dropped whatever happens next, so a
 * later page view can never open a route the rider did not just ask for.
 */
export function takePreparedRoute(options: {
  readonly now?: () => string;
  readonly storage?: PreparedRouteStorage | null;
  readonly maxAgeMs?: number;
  /** Where the line is kept past this read; localStorage by default. */
  readonly keep?: PreparedRouteStorage | null;
} = {}): PreparedRoute | null {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  if (storage === null) return null;
  const raw = storage.getItem(PREPARED_ROUTE_STORAGE_KEY);
  if (raw === null) return null;
  try {
    storage.removeItem(PREPARED_ROUTE_STORAGE_KEY);
  } catch {
    // An unreadable store is not a reason to apply an unverified record.
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const prepared = parsePreparedRoute(parsed);
  if (prepared === null) return null;
  const now = Date.parse((options.now ?? ((): string => new Date().toISOString()))());
  const maxAge = options.maxAgeMs ?? PREPARED_ROUTE_TTL_MS;
  if (!Number.isFinite(now) || now - Date.parse(prepared.preparedAt) > maxAge) return null;
  const keep = options.keep === undefined ? keptStorage() : options.keep;
  try {
    keep?.setItem(KEPT_ROUTE_STORAGE_KEY, JSON.stringify(prepared));
  } catch {
    // Not keeping it only costs a replan after a reload, as before.
  }
  return prepared;
}

/**
 * The catalog line kept for the ride the planner is about to restore, or
 * `null`. Only the ride it was prepared for qualifies; whether that ride is
 * still unchanged is decided when the planner asks to plan it
 * (`withPreparedRoute`).
 */
export function readKeptRoute(
  rideId: string | null,
  options: { readonly storage?: PreparedRouteStorage | null } = {},
): PreparedRoute | null {
  if (rideId === null) return null;
  const storage = options.storage === undefined ? keptStorage() : options.storage;
  let raw: string | null = null;
  try {
    raw = storage?.getItem(KEPT_ROUTE_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const kept = parsePreparedRoute(parsed);
  if (kept === null || kept.rideId !== rideId) return null;
  // A kept plan's closures and access were checked when it was planned: past a
  // few hours the ride is planned again instead of reopening on old road facts.
  if (kept.origin === "planned" && !(Date.now() - Date.parse(kept.preparedAt) <= (kept.settled === false ? FIRST_LOOK_REUSE_MS : PLANNED_ROUTE_REUSE_MS))) return null;
  // A gate marked closed since (or a mark taken off) changes the ride: never reopen on the old line.
  if (kept.origin === "planned" && (kept.avoiding ?? "") !== reportedSpots()) return null;
  return kept;
}

/** Keep what was measured on the line with it, so reopening the ride does not measure it again. */
function keepMeasured(prepared: PreparedRoute): void {
  const storage = keptStorage();
  try {
    const kept = parsePreparedRoute(JSON.parse(storage?.getItem(KEPT_ROUTE_STORAGE_KEY) ?? "null"));
    if (kept?.rideId !== prepared.rideId || kept.geometryRef !== prepared.geometryRef) return;
    storage?.setItem(KEPT_ROUTE_STORAGE_KEY, JSON.stringify(prepared));
  } catch {
    // Not keeping it only costs measuring the line again.
  }
}

/** The rider went back to this line: a reload opens on it again too. */
function keepAgain(prepared: PreparedRoute): void {
  try {
    keptStorage()?.setItem(KEPT_ROUTE_STORAGE_KEY, JSON.stringify(prepared));
  } catch {
    // Not keeping it only costs a replan after a reload, as before.
  }
}

/** The ride was edited (or replaced): its catalog line is no longer its answer. */
export function forgetKeptRoute(options: { readonly storage?: PreparedRouteStorage | null } = {}): void {
  const storage = options.storage === undefined ? keptStorage() : options.storage;
  try {
    storage?.removeItem(KEPT_ROUTE_STORAGE_KEY);
  } catch {
    // Nothing to do: a store that cannot be written cannot hold a stale line.
  }
}

/**
 * The documented placeholder score: no policy produced it and no component
 * measured anything, so nothing downstream can read a verdict here. The same
 * shape the planner's own placeholder pipeline uses for a candidate it did not
 * score (`UNSCORED_POLICY_VERSION`).
 */
function unscoredScore(): RouteScore {
  const component = (key: string): RouteScoreComponents["curvature"] => ({
    input: null,
    weight: 0,
    contribution: 0,
    explanationKey: `unscored.${key}`,
    evidenceStatus: "unknown",
  });
  return {
    policyVersion: UNSCORED_POLICY_VERSION,
    total: 0,
    components: {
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
    },
  };
}

/** Diagnostics names for a handed-over line; never rider copy. */
const PREPARED_PROVIDER: Readonly<Record<PreparedRouteOrigin, string>> = {
  catalog: "explore-catalog",
  saved: "saved-line",
  import: "imported-track",
  planned: "kept-plan",
};

/**
 * Keep the route the planner settled on, so reopening the app shows this same
 * ride instead of planning it again (live QA 2026-12-13: on a phone, coming
 * back to the app replanned the loop and changed the ride). It is the same
 * kept line an Explore ride uses: an edit replans as always and forgets it.
 * Writes only when the kept route would change. The first ride shown is kept too:
 * a rider who leaves before the rest are found waited for it all over again
 * (live QA 2026-12-22).
 */
export function keepPlannedRoute(
  snapshot: PlanningSessionSnapshot,
  options: { readonly storage?: PreparedRouteStorage | null } = {},
): void {
  const settled = snapshot.phase === "ready";
  if (!settled && snapshot.phase !== "primary-ready" && snapshot.phase !== "alternatives-loading") return;
  const bundle = snapshot.committedBundle;
  if (bundle === null || bundle.rideRevision !== snapshot.identity.rideRevision) return;
  const chosen = bundle.candidates.find((candidate) => candidate.id === bundle.selectedRouteId);
  // A line that is already a kept/handed-over answer is kept by its own record.
  if (chosen === undefined || !chosen.eligibility.eligible) return;
  // Hikes keep their own restore path (frozen until 2027-02-08).
  if (chosen.hike !== undefined || chosen.provider.profile === "hike") return;
  if (Object.values(PREPARED_PROVIDER).includes(chosen.provider.providerId)) return;
  const storage = options.storage === undefined ? keptStorage() : options.storage;
  if (storage === null) return;
  const avoiding = reportedSpots();
  const record: PreparedRoute = {
    version: 1,
    rideId: bundle.rideId,
    rideRevision: bundle.rideRevision,
    geometryRef: chosen.geometryRef,
    distanceMeters: chosen.distanceMeters,
    durationSeconds: chosen.durationSeconds,
    preparedAt: bundle.createdAt,
    origin: "planned",
    evidence: chosen.evidence,
    ...(chosen.instructions === undefined ? {} : { instructions: chosen.instructions }),
    ...(chosen.warnings.length === 0 ? {} : { warnings: chosen.warnings }),
    ...(settled ? {} : { settled: false as const }),
    ...(avoiding === "" ? {} : { avoiding }),
  };
  try {
    const current = parsePreparedRoute(JSON.parse(storage.getItem(KEPT_ROUTE_STORAGE_KEY) ?? "null"));
    if (current !== null && current.rideId === record.rideId && current.rideRevision === record.rideRevision && current.origin === "planned"
      && current.geometryRef === record.geometryRef && current.avoiding === record.avoiding && (current.settled === record.settled || !settled)) return;
    storage.setItem(KEPT_ROUTE_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Not keeping it only costs a replan after a reload, as before.
  }
}

/** True when the answer on screen is a saved ride's own line (shows "Plan it again"). */
export function isSavedLineCandidate(candidate: Pick<RouteCandidate, "provider"> | undefined): boolean {
  return candidate?.provider.providerId === PREPARED_PROVIDER.saved;
}

/** True when the answer is a line someone made (Library, saved, imported): a new departure time must not swap it for another. */
export function isExactLineCandidate(candidate: Pick<RouteCandidate, "provider"> | undefined): boolean {
  const provider = candidate?.provider.providerId;
  return provider === PREPARED_PROVIDER.catalog || provider === PREPARED_PROVIDER.saved || provider === PREPARED_PROVIDER.import;
}

/** The answer the planner shows for the prepared ride, before any attempt. */
export function preparedRouteAnswer(prepared: PreparedRoute): RouteBundle {
  // A ride session only binds `route_…` identities (validateSessionRouteBinding),
  // so the handed-over line wears that prefix or Start ride is refused.
  const origin = prepared.origin ?? "catalog";
  const candidateId = asRouteCandidateId(
    origin === "catalog" ? `route_explore-${prepared.rideId}` : `route_${origin}-${prepared.rideId}`,
  );
  const providerId = PREPARED_PROVIDER[origin];
  const candidate: RouteCandidate = {
    id: candidateId,
    // Provenance for diagnostics only: where the line came from.
    provider: { providerId, profile: `${origin}-route` },
    geometryRef: prepared.geometryRef,
    distanceMeters: prepared.distanceMeters,
    durationSeconds: prepared.durationSeconds,
    eligibility: { eligible: true, failures: [] },
    // Only what was measured and kept with the line; a catalog line has none.
    evidence: prepared.evidence ?? {},
    ...(prepared.instructions === undefined ? {} : { instructions: prepared.instructions }),
    ...(prepared.publishedFacts === undefined ? {} : { publishedFacts: prepared.publishedFacts }),
    score: unscoredScore(),
    warnings: prepared.warnings ?? [],
    fingerprint: `${providerId}:${prepared.geometryRef}`,
  };
  return {
    rideId: prepared.rideId,
    rideRevision: prepared.rideRevision,
    planningGeneration: 1,
    policyVersion: UNSCORED_POLICY_VERSION,
    graphVersion: "unknown",
    evidenceVersion: "unknown",
    candidates: [candidate],
    selectedRouteId: candidateId,
    selectionSource: "automatic",
    roles: emptyRouteRoles(),
    createdAt: prepared.preparedAt,
  };
}

/** The session the planner shows while the prepared answer is the answer. */
export function preparedRouteSession(prepared: PreparedRoute): PlanningSessionSnapshot {
  const bundle = preparedRouteAnswer(prepared);
  return {
    identity: {
      rideId: prepared.rideId,
      rideRevision: prepared.rideRevision,
      planningGeneration: bundle.planningGeneration,
    },
    // `ready` is what the planner says for an answer it holds: "Ride ready."
    phase: "ready",
    lastGoodBundle: bundle,
    committedBundle: bundle,
    selectionSource: "automatic",
    selectedRouteId: bundle.selectedRouteId,
    error: null,
    diagnostics: [],
    startedAt: prepared.preparedAt,
    settledAt: prepared.preparedAt,
  };
}

/**
 * A planning service that answers with the prepared route until the session has
 * an answer of its own.
 *
 * It is a decorator, not a second session: every command (`begin`, `cancel`,
 * `selectRoute`, `dispose`) still goes to the real controller, and the prepared
 * answer is only shown while that controller holds nothing (idle, no bundle).
 * The first real attempt takes over completely, which is what keeps one plan
 * lifecycle — an edit made in the planner replans exactly as it always did.
 *
 * The answer is offered from the first read, before the container has had time
 * to ask for a plan: the ride document is restored asynchronously, so waiting
 * for anything else would let the restored-draft replan win the race and the
 * rider would be back to waiting for an answer they already had. The line was
 * written into the geometry store before the handoff was written, so the card
 * that appears has a line behind it.
 */
export function withPreparedRoute(
  service: ClientPlanningService,
  handed: PreparedRoute | null,
  options: {
    /** The ride moved on from its catalog line (an edit, or another ride). */
    readonly onDiverged?: () => void;
    /** Measures a line that came bare (a GPX, a ready-made ride): surface, bends, busy roads. */
    readonly measure?: (geometryRef: GeometryRef) => Promise<RouteEvidence | null>;
  } = {},
): ClientPlanningService {
  if (handed === null) return service;
  let prepared = handed;
  let preparedSession = preparedRouteSession(prepared);
  /** A real attempt has begun: the controller owns the answer from now on. */
  let live = false;
  /** The rider went back to this ride after others were planned: its line answers again. */
  let returned = false;
  const listeners = new Set<() => void>();

  const ownsAnswer = (inner: PlanningSessionSnapshot): boolean =>
    returned || !live
    && inner.phase === "idle"
    && inner.committedBundle === null
    && inner.lastGoodBundle === null
    && (inner.identity.rideId === null || inner.identity.rideId === prepared.rideId);

  /** The attempt this line answered, asked for real if the line turns out to be gone. */
  let answered: Parameters<ClientPlanningService["begin"]>[0] | null = null;
  // The line is not on this phone any more. Without it nothing can be drawn,
  // started or saved, so the ride is planned again like any other.
  const lineGone = (): void => {
    if (live && !returned) return;
    options.onDiverged?.();
    live = true;
    returned = false;
    for (const notify of [...listeners]) notify();
    if (answered !== null) void service.begin(answered);
  };

  let measuring = false;
  const measure = (): void => {
    if (measuring || prepared.instructions !== undefined || prepared.evidence?.["surfaceMix"] !== undefined) return;
    measuring = true;
    void options.measure?.(prepared.geometryRef).then((measured) => {
      if (measured === null) return;
      prepared = { ...prepared, evidence: { ...measured, ...prepared.evidence } };
      keepMeasured(prepared);
      preparedSession = preparedRouteSession(prepared);
      if (returned || !live) for (const notify of [...listeners]) notify();
    }).catch(() => undefined);
  };

  return {
    snapshot: (): PlanningSessionSnapshot => {
      const inner = service.snapshot();
      return ownsAnswer(inner) ? preparedSession : inner;
    },
    begin: (input): Promise<void> => {
      if (input.backTo === prepared.rideRevision && input.rideId === prepared.rideId) {
        prepared = { ...prepared, rideRevision: input.rideRevision };
        preparedSession = preparedRouteSession(prepared);
        returned = true;
        service.cancel();
        keepAgain(prepared);
        for (const notify of [...listeners]) notify();
        return Promise.resolve();
      }
      // The same ride at the same revision is the catalog ride, unchanged: a
      // restore after a reload asks for it again, and re-planning it would
      // replace the published line with a different one. Keep the line.
      if ((returned || !live) && input.fresh !== true && input.rideId === prepared.rideId && input.rideRevision === prepared.rideRevision) {
        answered = input;
        return Promise.resolve();
      }
      // An edit, another ride, or the rider's own "Plan it again" owns the answer from now on.
      if (input.fresh === true || input.rideId !== prepared.rideId || input.rideRevision !== prepared.rideRevision) {
        options.onDiverged?.();
      }
      live = true;
      returned = false;
      return service.begin(input);
    },
    cancel: (): void => service.cancel(),
    selectRoute: (routeId): void => service.selectRoute(routeId),
    dispose: (): void => service.dispose(),
    subscribe: (listener): (() => void) => {
      listeners.add(listener);
      const unsubscribe = service.subscribe(listener);
      // The container reads the prepared answer once, in this same tick, so it
      // caches the prepared line through `readGeometry` and draws it before the
      // ride document restore can ask for a fresh plan.
      queueMicrotask(() => {
        if (live) return;
        for (const notify of [...listeners]) notify();
        measure();
      });
      return (): void => {
        listeners.delete(listener);
        unsubscribe();
      };
    },
    readGeometry: async (ref): Promise<GeometryPayload | null> => {
      const line = await service.readGeometry(ref);
      if (line === null && ref === prepared.geometryRef) lineGone();
      return line;
    },
  };
}

/**
 * The prepared route for this page load, read at most once.
 *
 * The read is memoized here rather than in a component: a render pass that runs
 * twice must not consume the record and lose it.
 */
let pendingPreparedRoute: PreparedRoute | null | undefined;

export function takePreparedRouteOnce(activeRideId: string | null = null): PreparedRoute | null {
  // A fresh handoff from Explore replaces whatever this module read on an
  // earlier visit to the map in the same page life (see takeRideToRestoreRequestOnce).
  if (pendingPreparedRoute === undefined || hasStored(PREPARED_ROUTE_STORAGE_KEY)) {
    pendingPreparedRoute = takePreparedRoute() ?? readKeptRoute(activeRideId);
  }
  return pendingPreparedRoute;
}

/**
 * The geometry this page must not reclaim while it is in use.
 *
 * The prepared line is referenced by the ride session rather than by a library
 * row, so the storage sweep cannot tell it apart from an orphan. It is kept for
 * the life of the page, which is exactly as long as the ride that uses it.
 */
export function preparedRouteGeometryRefs(): readonly GeometryRef[] {
  const refs = new Set<GeometryRef>();
  // Read without consuming: the sweep can run before the planner has taken the
  // handoff, and must not decide what this page load opens.
  if (pendingPreparedRoute != null) refs.add(pendingPreparedRoute.geometryRef);
  // The kept line outlives the page: a reload opens the ride on it again.
  const kept = readAnyKeptRoute();
  if (kept !== null) refs.add(kept.geometryRef);
  return [...refs];
}

function readAnyKeptRoute(): PreparedRoute | null {
  try {
    const raw = keptStorage()?.getItem(KEPT_ROUTE_STORAGE_KEY) ?? null;
    return raw === null ? null : parsePreparedRoute(JSON.parse(raw));
  } catch {
    return null;
  }
}
