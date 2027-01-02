/**
 * "Keep for no signal" (R3-7): one saved ride, kept on this device so its map,
 * line, turns and surface still work in airplane mode.
 *
 * What a kept ride is, and nothing more:
 *
 * - **Map tiles** for a corridor half a mile either side of the line, zooms 8
 *   to 14, from OpenGravel's own Protomaps basemap (`/api/offline/tiles`).
 *   Mapbox's style is never cached: its terms forbid bulk caching, so with no
 *   signal the map redraws on the Protomaps style (`offline-basemap.ts`).
 * - **The ride's data**: its line, turn instructions, measured surface runs and
 *   posted speed limits when the saved ride holds them, in IndexedDB.
 *
 * It is not a region, it plans nothing and it reroutes nothing: off the line
 * the ride screen shows the way back to it.
 *
 * Honesty rule: a ride is "kept" only when `rideIsKept` finds every one of its
 * tiles on the device, not because a flag says so. A keep that runs out of
 * storage or loses a tile says so and leaves the ride not kept.
 */

import type { LineFacts, LineTurns } from "@/application/planner/line-turns";
import type { Coordinate } from "@/domain/ride/types";
import type { RouteEvidence, RouteInstruction, SpeedLimitSpan } from "@/domain/route/types";
import type { SurfaceRunSpan } from "@/application/ride-session/surface-ahead";
import type { WaterCrossings } from "@/application/water/crossings";
import type { BendCrashes } from "@/application/water/bend-crashes";
import type { RoadGrip } from "@/application/water/grip";
import type { LaneApproach } from "@/application/water/lanes";
import type { WayOff } from "@/application/ride-session/ways-off";
import type { RideInterestPoint } from "@/application/ride-interest/types";
import { withWaysHome } from "@/application/ride-session/ways-off-memory";

export const RIDE_PACK_MIN_ZOOM = 8;
export const RIDE_PACK_MAX_ZOOM = 14;
/** Half a mile either side of the line: a one-mile-wide corridor. */
export const RIDE_PACK_HALF_WIDTH_METERS = 805;
/** A 60 mi loop is about 450 tiles; this refuses a cross-country trip. */
export const MAX_RIDE_PACK_TILES = 4_000;
/** Where the tiles are served and, as a cache key, where they are kept. */
export const RIDE_TILE_PATH = "/api/offline/tiles";

const EARTH_CIRCUMFERENCE_METERS = 40_075_016.686;
const MAX_MERCATOR_LAT = 85.05112878;

export interface RideTile {
  readonly z: number;
  readonly x: number;
  readonly y: number;
}

export interface RideCorridorOptions {
  readonly minZoom?: number;
  readonly maxZoom?: number;
  readonly halfWidthMeters?: number;
}

function tileX(lon: number, n: number): number {
  return ((Math.min(180, Math.max(-180, lon)) + 180) / 360) * n;
}

function tileY(lat: number, n: number): number {
  const radians = (Math.min(MAX_MERCATOR_LAT, Math.max(-MAX_MERCATOR_LAT, lat)) * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(radians) + 1 / Math.cos(radians)) / Math.PI) / 2) * n;
}

/** The tile holding one point, at one zoom. */
export function tileAt(point: Coordinate, z: number): RideTile {
  const n = 2 ** z;
  return {
    z,
    x: Math.min(n - 1, Math.max(0, Math.floor(tileX(point.lon, n)))),
    y: Math.min(n - 1, Math.max(0, Math.floor(tileY(point.lat, n)))),
  };
}

export function tileKey(tile: RideTile): string {
  return `${tile.z}/${tile.x}/${tile.y}`;
}

function validLine(line: readonly Coordinate[]): boolean {
  return line.length >= 2 && line.every((point) =>
    Number.isFinite(point.lon) && Number.isFinite(point.lat) &&
    point.lon >= -180 && point.lon <= 180 && point.lat >= -90 && point.lat <= 90);
}

/**
 * Every tile within `halfWidthMeters` of the line, zoom by zoom, sorted by
 * zoom, then x, then y, so the same line always gives the same list.
 *
 * The line is walked in tile units with steps no longer than a quarter tile
 * (or the corridor's own width, whichever is smaller), and each step adds the
 * square of tiles around it. The square is a little wider than the corridor
 * at its corners, never narrower, so no point of the line is left without
 * its tile.
 */
export function rideCorridorTiles(line: readonly Coordinate[], options: RideCorridorOptions = {}): readonly RideTile[] {
  if (!validLine(line)) return [];
  const minZoom = options.minZoom ?? RIDE_PACK_MIN_ZOOM;
  const maxZoom = options.maxZoom ?? RIDE_PACK_MAX_ZOOM;
  const halfWidth = Math.max(0, options.halfWidthMeters ?? RIDE_PACK_HALF_WIDTH_METERS);
  const tiles = new Map<string, RideTile>();
  for (let z = minZoom; z <= maxZoom; z += 1) {
    const n = 2 ** z;
    const add = (fx: number, fy: number, radius: number): void => {
      const x0 = Math.max(0, Math.floor(fx - radius));
      const x1 = Math.min(n - 1, Math.floor(fx + radius));
      const y0 = Math.max(0, Math.floor(fy - radius));
      const y1 = Math.min(n - 1, Math.floor(fy + radius));
      for (let x = x0; x <= x1; x += 1) {
        for (let y = y0; y <= y1; y += 1) {
          const tile = { z, x, y };
          tiles.set(tileKey(tile), tile);
        }
      }
    };
    for (let index = 0; index < line.length; index += 1) {
      const a = line[index]!;
      const b = line[index + 1];
      // The corridor in tile units at this latitude (a tile is narrower in
      // metres the further north it is).
      const tileMeters = (EARTH_CIRCUMFERENCE_METERS * Math.cos((a.lat * Math.PI) / 180)) / n;
      const radius = tileMeters > 0 ? halfWidth / tileMeters : 0;
      const ax = tileX(a.lon, n);
      const ay = tileY(a.lat, n);
      add(ax, ay, radius);
      if (b === undefined) continue;
      const bx = tileX(b.lon, n);
      const by = tileY(b.lat, n);
      const step = Math.max(1e-6, Math.min(0.25, radius > 0 ? radius : 0.25));
      const steps = Math.ceil(Math.hypot(bx - ax, by - ay) / step);
      for (let s = 1; s < steps; s += 1) {
        const t = s / steps;
        add(ax + (bx - ax) * t, ay + (by - ay) * t, radius);
      }
    }
  }
  return [...tiles.values()].sort((p, q) => p.z - q.z || p.x - q.x || p.y - q.y);
}

/** The URL a tile is fetched from and kept under. */
export function rideTilePath(tile: RideTile, basePath = ""): string {
  return `${basePath}${RIDE_TILE_PATH}/${tile.z}/${tile.x}/${tile.y}`;
}

/** The kept map's tiles around a view, one of which is on the phone when a kept ride runs there. */
export function rideTilePathsAround(view: { readonly lat: number; readonly lon: number; readonly zoom: number }): readonly string[] {
  const z = Math.min(RIDE_PACK_MAX_ZOOM, Math.max(RIDE_PACK_MIN_ZOOM, Math.floor(view.zoom)));
  const n = 2 ** z;
  const [cx, cy] = [Math.floor(tileX(view.lon, n)), Math.floor(tileY(view.lat, n))];
  return [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => ({ z, x: cx + dx, y: cy + dy })))
    .filter(({ x, y }) => x >= 0 && y >= 0 && x < n && y < n)
    .map((tile) => rideTilePath(tile));
}

/** One small question our own server can answer, to learn whether anything gets through. */
export function linkCheckPath(lat: number, lon: number, basePath = ""): string {
  const n = 2 ** RIDE_PACK_MIN_ZOOM;
  return rideTilePath({ z: RIDE_PACK_MIN_ZOOM, x: Math.floor(tileX(lon, n)), y: Math.floor(tileY(lat, n)) }, basePath);
}

/**
 * A short fingerprint of a line, so the ride screen can tell whether the line
 * it is following is a kept one. Exact coordinates, rounded to about a metre.
 */
export function rideLineKey(line: readonly Coordinate[]): string {
  let hash = 0x811c9dc5;
  const mix = (value: number): void => {
    const text = String(Math.round(value * 1e5));
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    hash ^= 0x2c;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  };
  for (const point of line) {
    mix(point.lon);
    mix(point.lat);
  }
  return `${line.length}-${hash.toString(36)}`;
}

/** What a saved ride gives the keep: its line and the facts that ride with it. */
export interface KeepSource {
  readonly rideId: string;
  readonly title: string;
  readonly line: readonly Coordinate[];
  readonly instructions?: readonly RouteInstruction[];
  readonly surfaceRuns?: readonly SurfaceRunSpan[];
  readonly speedLimits?: readonly SpeedLimitSpan[];
  /** Turns and surface for a line that has none of its own (a GPX), asked for while the map downloads. */
  readonly facts?: (signal: AbortSignal) => Promise<LineFacts | null>;
  /** Early ways home along the ride, given one by one as they are found. */
  readonly waysHome?: (ride: Pick<RidePackRecord, "line" | "instructions" | "surfaceRuns">, found: (way: WayOff) => void, signal: AbortSignal) => Promise<void>;
  /** Gas, food and coffee along the line. */
  readonly stops?: (signal: AbortSignal) => Promise<readonly RideInterestPoint[]>;
  /** How far along the line each mapped water crossing is, and its angled tracks and steel decks. */
  readonly water?: (signal: AbortSignal) => Promise<Pick<WaterCrossings, "alongMeters" | "grip" | "bends" | "lanes"> | null>;
}

/** One kept ride on the device. */
export interface RidePackRecord {
  readonly version: 1;
  readonly rideId: string;
  readonly title: string;
  readonly keptAt: string;
  readonly lineKey: string;
  readonly line: readonly Coordinate[];
  readonly instructions?: readonly RouteInstruction[];
  readonly surfaceRuns?: readonly SurfaceRunSpan[];
  readonly speedLimits?: readonly SpeedLimitSpan[];
  /** Turns found for a line that came with none, on that line with a point at each. */
  readonly turns?: LineTurns;
  /** Surface and road facts measured on this line, for one that came with none. */
  readonly evidence?: RouteEvidence;
  /** Early ways home, the nearest first: asked for with signal, taken without. */
  readonly waysHome?: readonly WayOff[];
  /** Gas, food and coffee along it, as they were when it was kept. */
  readonly stops?: readonly RideInterestPoint[];
  /** How far along it each mapped water crossing is. The river levels are left out: they would be old. */
  readonly water?: readonly number[];
  /** Where rails cross it at a sharp angle and where a bridge has a steel deck. */
  readonly grip?: RoadGrip;
  /** Its bends with repeated motorcycle crashes, when it has any. */
  readonly bends?: BendCrashes;
  /** The lanes painted before its junctions. */
  readonly lanes?: readonly LaneApproach[];
  /** The tile URLs this ride needs, as `rideTilePath` gives them. */
  readonly tiles: readonly string[];
  /** Bytes of map stored for this ride (tiles shared with another ride count for both). */
  readonly bytes: number;
}

export interface KeptRideSummary {
  readonly rideId: string;
  readonly title: string;
  readonly keptAt: string;
  readonly bytes: number;
  /** Whether its turns are on the device too, or only its map and line. */
  readonly turns: boolean;
  /** How many early ways home are kept with it, when there are any. */
  readonly waysHome?: number;
  /** How many gas, food and coffee stops are kept with it, when there are any. */
  readonly stops?: number;
}

/** The tiles' half: Cache Storage in the browser. */
export interface RideTileStorePort {
  /** Fetches one tile and keeps it; resolves to its stored bytes. */
  fetchAndKeep(path: string, signal?: AbortSignal): Promise<number>;
  /** The paths in `paths` that are not on the device. */
  missing(paths: readonly string[]): Promise<readonly string[]>;
  remove(paths: readonly string[]): Promise<void>;
  /** Stored bytes of one tile already on the device (0 when unknown). */
  sizeOf(path: string): Promise<number>;
  /** The glyphs and sprites the offline style needs, so labels draw too. */
  keepMapAssets(): Promise<void>;
  /** Whether those assets are all on the device. */
  hasMapAssets(): Promise<boolean>;
}

/** The data half: IndexedDB in the browser. */
export interface RidePackStorePort {
  get(rideId: string): Promise<RidePackRecord | null>;
  put(record: RidePackRecord): Promise<void>;
  delete(rideId: string): Promise<void>;
  list(): Promise<readonly RidePackRecord[]>;
}

export class RideTileError extends Error {
  constructor(
    readonly code: "not-covered" | "network" | "quota",
    message: string,
  ) {
    super(message);
    this.name = "RideTileError";
  }
}

export type KeepFailure = "no-line" | "too-long" | "not-covered" | "storage-full" | "network" | "cancelled";

export type KeepOutcome =
  | { readonly status: "kept"; readonly bytes: number; readonly tiles: number; readonly turns: boolean; readonly waysHome?: number; readonly stops?: number }
  | { readonly status: "failed"; readonly reason: KeepFailure; readonly message: string };

export interface KeepProgress {
  readonly done: number;
  readonly total: number;
  readonly bytes: number;
  /** The map is on the device; only the turns are still asked for. */
  readonly turnsLeft?: boolean;
  /** Only the ways home are still looked for. */
  readonly waysLeft?: boolean;
}

export const KEEP_MESSAGES: Readonly<Record<KeepFailure, string>> = {
  "no-line": "This ride has no saved line to keep.",
  "too-long": "This ride is too long to keep for no signal.",
  "not-covered": "The no-signal map does not reach every part of this ride yet.",
  "storage-full": "There is not enough storage on this phone to keep this ride.",
  network: "Part of the map did not download. Try again with signal.",
  cancelled: "Keeping this ride was stopped.",
};

export interface RidePackServiceDeps {
  /** The saved ride's line and facts, or `null` when it has none. */
  readonly loadRide: (rideId: string) => Promise<KeepSource | null>;
  readonly tiles: RideTileStorePort;
  readonly packs: RidePackStorePort;
  /** Whether the device can hold this many more bytes. */
  readonly hasSpaceFor?: (bytes: number) => Promise<boolean>;
  readonly now?: () => string;
  readonly basePath?: string;
  /** Downloads at once; a weak phone connection is not flooded. */
  readonly concurrency?: number;
  readonly turnsWaitMs?: number;
  readonly waysWaitMs?: number;
  readonly stopsWaitMs?: number;
}

/** A first guess at a tile's size, only to refuse a keep that cannot fit. */
const ESTIMATED_TILE_BYTES = 40_000;
/** Once the map is in, the turns get this much longer. The ride is worth keeping without them. */
export const TURNS_WAIT_MS = 15_000;
/** And the ways home this much longer; those found by then are kept. */
export const WAYS_WAIT_MS = 15_000;
/** The stops were asked for at the very start: a slow answer is not waited for long. */
export const STOPS_WAIT_MS = 5_000;
/** An added point sits on the road between the line's own points, or it is another ride. */
const ADDED_POINT_METERS = 3;

export interface RidePackService {
  keepRide(rideId: string, options?: { readonly onProgress?: (progress: KeepProgress) => void; readonly signal?: AbortSignal }): Promise<KeepOutcome>;
  dropRide(rideId: string): Promise<void>;
  /** True only when the ride's data and every one of its tiles are on the device. */
  rideIsKept(rideId: string): Promise<boolean>;
  /** Kept rides that are complete, newest first. */
  keptRides(): Promise<readonly KeptRideSummary[]>;
  /** The complete kept ride following exactly this line, if any. */
  keptPackForLine(line: readonly Coordinate[]): Promise<RidePackRecord | null>;
  /** Adds turns and surface found later to the ride kept on exactly this line, so they are there with no signal. */
  keepFacts(line: readonly Coordinate[], facts: LineFacts): Promise<void>;
  /** What the router says today of the ways home from `fromMeters` on, for the ride kept on this line: those it no longer finds go. */
  keepWaysHome(line: readonly Coordinate[], ways: readonly WayOff[], fromMeters: number): Promise<void>;
}

/** A line read back from the router's answer has its points to about a centimetre. */
const SAME_POINT_METERS = 0.5;

/**
 * Whether `line` is `kept` with points added between its own, as a line gets when
 * turns are joined to it (`turnsAlongLine`). It is the same ride on the same map:
 * every point of its own is there, and the added ones only ever go on, never back.
 */
function isSameLineWithTurns(kept: readonly Coordinate[], line: readonly Coordinate[]): boolean {
  if (line.length < kept.length) return false;
  let next = 0;
  let reached = 0;
  for (const point of line) {
    const own = kept[next];
    if (own !== undefined && ontoSegment(point, own, own).off <= SAME_POINT_METERS) { next += 1; reached = 0; continue; }
    if (next === 0) return false;
    const { off, along } = ontoSegment(point, kept[next - 1]!, own ?? kept[next - 1]!);
    if (off > ADDED_POINT_METERS || along < reached - SAME_POINT_METERS) return false;
    reached = along;
  }
  return next === kept.length;
}

/** How far a point is off a piece of the line, and how far along that piece. */
function ontoSegment(point: Coordinate, from: Coordinate, to: Coordinate): { readonly off: number; readonly along: number } {
  const perDegree = EARTH_CIRCUMFERENCE_METERS / 360;
  const across = perDegree * Math.cos((from.lat * Math.PI) / 180);
  const [px, py] = [(point.lon - from.lon) * across, (point.lat - from.lat) * perDegree];
  const [dx, dy] = [(to.lon - from.lon) * across, (to.lat - from.lat) * perDegree];
  const length = dx * dx + dy * dy;
  const share = length === 0 ? 0 : Math.min(1, Math.max(0, (px * dx + py * dy) / length));
  return { off: Math.hypot(px - dx * share, py - dy * share), along: Math.sqrt(length) * share };
}

/** The turns found, when they are on this very line. */
function turnsOn(line: readonly Coordinate[], facts: LineFacts | null): LineTurns | null {
  return facts?.turns != null && isSameLineWithTurns(line, facts.turns.line) ? facts.turns : null;
}

/** Whether a kept ride can call its turns with no signal. */
function hasTurns(pack: Pick<RidePackRecord, "instructions" | "turns">): boolean {
  return (pack.instructions?.length ?? 0) > 0 || (pack.turns?.instructions.length ?? 0) > 0;
}

const waysOf = (pack: Pick<RidePackRecord, "waysHome">): { readonly waysHome?: number } => (pack.waysHome === undefined || pack.waysHome.length === 0 ? {} : { waysHome: pack.waysHome.length });

const stopsOf = (pack: Pick<RidePackRecord, "stops">): { readonly stops?: number } => (pack.stops === undefined || pack.stops.length === 0 ? {} : { stops: pack.stops.length });

/** The answer, or `null` once the rider stops waiting or `waitMs` is up. */
async function withinTime<T>(answer: Promise<T | null>, waitMs: number, signal: AbortSignal | undefined): Promise<T | null> {
  if (signal?.aborted) return null;
  let give: (value: null) => void = () => undefined;
  const stop = (): void => give(null);
  const over = new Promise<null>((resolve) => { give = resolve; });
  const timer = setTimeout(stop, waitMs);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([answer, over]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

const changed = new Set<() => void>();
/** Told when a kept ride is given its turns, or more ways home, after it was kept. */
export function onKeptTurns(listener: () => void): () => void {
  changed.add(listener);
  return () => { changed.delete(listener); };
}

/**
 * One keep at a time on this page. One that is stopped takes its tiles away
 * again, and another that had just counted on them would be kept with holes.
 */
let keeping: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const mine = keeping.then(job, job);
  keeping = mine.catch(() => undefined);
  return mine;
}

/** One change to a kept ride's record at a time, each on what the one before left. Short, and never waits for a keep. */
let writing: Promise<unknown> = Promise.resolve();
function written<T>(job: () => Promise<T>): Promise<T> {
  const mine = writing.then(job, job);
  writing = mine.catch(() => undefined);
  return mine;
}

export function createRidePackService(deps: RidePackServiceDeps): RidePackService {
  const now = deps.now ?? (() => new Date().toISOString());
  const basePath = deps.basePath ?? "";
  const concurrency = Math.max(1, deps.concurrency ?? 4);

  /** Tiles no other kept ride needs: safe to delete with this one. */
  async function unsharedTiles(rideId: string, paths: readonly string[]): Promise<readonly string[]> {
    const others = (await deps.packs.list()).filter((pack) => pack.rideId !== rideId);
    const shared = new Set(others.flatMap((pack) => pack.tiles));
    return paths.filter((path) => !shared.has(path));
  }

  async function complete(pack: RidePackRecord | null): Promise<boolean> {
    if (pack === null || pack.tiles.length === 0 || pack.line.length < 2) return false;
    if ((await deps.tiles.missing(pack.tiles)).length > 0) return false;
    return deps.tiles.hasMapAssets();
  }

  return {
    keepRide: (rideId, options = {}) => inTurn(async () => {
      const failed = (reason: KeepFailure): KeepOutcome => ({ status: "failed", reason, message: KEEP_MESSAGES[reason] });
      if (options.signal?.aborted) return failed("cancelled");
      const source = await deps.loadRide(rideId).catch(() => null);
      if (source === null || !validLine(source.line)) return failed("no-line");
      const tiles = rideCorridorTiles(source.line).map((tile) => rideTilePath(tile, basePath));
      if (tiles.length === 0) return failed("no-line");
      if (tiles.length > MAX_RIDE_PACK_TILES) return failed("too-long");
      const missing = await deps.tiles.missing(tiles);
      if (deps.hasSpaceFor !== undefined && !(await deps.hasSpaceFor(missing.length * ESTIMATED_TILE_BYTES).catch(() => true))) {
        return failed("storage-full");
      }
      const fetched: string[] = [];
      let bytes = 0;
      let done = 0;
      // Asked while the map downloads, and let go as soon as the rider stops or it takes too long.
      const asking = new AbortController();
      const stopAsking = (): void => asking.abort();
      options.signal?.addEventListener("abort", stopAsking, { once: true });
      const answer = source.facts === undefined || options.signal?.aborted ? null : source.facts(asking.signal).catch(() => null);
      const stopLook = source.stops === undefined || options.signal?.aborted ? null : source.stops(asking.signal).catch(() => null);
      const waterLook = source.water === undefined || options.signal?.aborted ? null : source.water(asking.signal).catch(() => null);
      let waysHome: readonly WayOff[] = [];
      const lookHome = async (line: readonly Coordinate[], instructions: readonly RouteInstruction[] | undefined): Promise<true> => {
        if (instructions !== undefined) await source.waysHome?.({ line, instructions, ...(source.surfaceRuns === undefined ? {} : { surfaceRuns: source.surfaceRuns }) }, (way) => { waysHome = withWaysHome([way], waysHome); }, asking.signal).catch(() => undefined);
        return true;
      };
      // A way home is joined to the ride's own turns: without them there is nothing to look for.
      const homeLook = answer === null ? lookHome(source.line, source.instructions)
        : answer.then((facts) => { const own = turnsOn(source.line, facts); return own === null ? true as const : lookHome(own.line, own.instructions); });
      const queue = [...tiles];
      const missingSet = new Set(missing);
      let failure: KeepFailure | null = null;
      options.onProgress?.({ done, total: tiles.length, bytes });
      const worker = async (): Promise<void> => {
        while (queue.length > 0 && failure === null) {
          if (options.signal?.aborted) { failure = "cancelled"; return; }
          const path = queue.shift()!;
          try {
            // A tile another kept ride already holds is not downloaded twice,
            // but its size still counts toward this ride's.
            // Read the size first: `bytes += await …` would add to a stale total
            // while another download runs.
            const size = missingSet.has(path)
              ? await deps.tiles.fetchAndKeep(path, options.signal)
              : await deps.tiles.sizeOf(path).catch(() => 0);
            bytes += size;
            if (missingSet.has(path)) fetched.push(path);
          } catch (error) {
            if (options.signal?.aborted) failure = "cancelled";
            else if (error instanceof RideTileError) failure = error.code === "quota" ? "storage-full" : error.code === "not-covered" ? "not-covered" : "network";
            else failure = isQuota(error) ? "storage-full" : "network";
            return;
          }
          done += 1;
          options.onProgress?.({ done, total: tiles.length, bytes });
        }
      };
      await Promise.all(Array.from({ length: concurrency }, worker));
      if (failure === null) {
        try {
          await deps.tiles.keepMapAssets();
          if (!(await deps.tiles.hasMapAssets())) failure = "network";
        } catch (error) {
          failure = isQuota(error) ? "storage-full" : "network";
        }
      }
      if (failure === null && (await deps.tiles.missing(tiles)).length > 0) failure = "network";
      // Stays off: nothing half-kept is left behind under this ride's name.
      const giveUp = async (reason: KeepFailure): Promise<KeepOutcome> => {
        stopAsking();
        await deps.tiles.remove(await unsharedTiles(rideId, fetched)).catch(() => undefined);
        return failed(reason);
      };
      if (options.signal?.aborted) failure = "cancelled";
      if (failure !== null) return giveUp(failure);
      if (answer !== null) options.onProgress?.({ done, total: tiles.length, bytes, turnsLeft: true });
      const found = answer === null ? null : await withinTime(answer, deps.turnsWaitMs ?? TURNS_WAIT_MS, options.signal);
      // Turns on any other line would lead the rider somewhere they did not keep.
      const turns = turnsOn(source.line, found);
      if (source.waysHome !== undefined && (turns !== null || source.instructions !== undefined)) {
        options.onProgress?.({ done, total: tiles.length, bytes, waysLeft: true });
        await withinTime(homeLook, deps.waysWaitMs ?? WAYS_WAIT_MS, options.signal);
      }
      const stops = stopLook === null ? null : await withinTime(stopLook, deps.stopsWaitMs ?? STOPS_WAIT_MS, options.signal);
      const water = waterLook === null ? null : await withinTime(waterLook, deps.stopsWaitMs ?? STOPS_WAIT_MS, options.signal);
      stopAsking();
      options.signal?.removeEventListener("abort", stopAsking);
      if (options.signal?.aborted) return giveUp("cancelled");
      // While the turns were asked for, letting go of another ride can have taken a shared tile.
      if ((await deps.tiles.missing(tiles)).length > 0) return giveUp("network");
      const before = await deps.packs.get(rideId).catch(() => null);
      const record: RidePackRecord = {
        version: 1,
        rideId,
        title: source.title,
        keptAt: now(),
        lineKey: rideLineKey(source.line),
        line: source.line,
        ...(source.instructions === undefined ? {} : { instructions: source.instructions }),
        ...(source.surfaceRuns === undefined ? {} : { surfaceRuns: source.surfaceRuns }),
        ...(source.speedLimits === undefined ? {} : { speedLimits: source.speedLimits }),
        ...(turns === null ? {} : { turns }),
        ...(found?.evidence == null ? {} : { evidence: found.evidence }),
        ...(waysHome.length === 0 ? {} : { waysHome }),
        ...(stops === null || stops.length === 0 ? {} : { stops }),
        ...(water === null || water.alongMeters.length === 0 ? {} : { water: water.alongMeters }),
        ...(water?.grip === undefined ? {} : { grip: water.grip }),
        ...(water?.bends === undefined ? {} : { bends: water.bends }),
        ...(water?.lanes === undefined ? {} : { lanes: water.lanes }),
        tiles,
        bytes,
      };
      try {
        await written(() => deps.packs.put(record));
      } catch (error) {
        return giveUp(isQuota(error) ? "storage-full" : "network");
      }
      if (options.signal?.aborted) {
        // Stopped while it was being written: what was there before is put back.
        await written(() => (before === null ? deps.packs.delete(rideId) : deps.packs.put(before))).catch(() => undefined);
        return giveUp("cancelled");
      }
      return { status: "kept", bytes: record.bytes, tiles: tiles.length, turns: hasTurns(record), ...waysOf(record), ...stopsOf(record) };
    }),

    dropRide: (rideId) => written(async () => {
      const pack = await deps.packs.get(rideId);
      if (pack === null) return;
      const unshared = await unsharedTiles(rideId, pack.tiles);
      await deps.packs.delete(rideId);
      await deps.tiles.remove(unshared);
    }),

    async rideIsKept(rideId) {
      try {
        return await complete(await deps.packs.get(rideId));
      } catch {
        return false;
      }
    },

    async keptRides() {
      const packs = await deps.packs.list().catch(() => [] as readonly RidePackRecord[]);
      const kept: KeptRideSummary[] = [];
      for (const pack of packs) {
        if (await complete(pack).catch(() => false)) {
          kept.push({ rideId: pack.rideId, title: pack.title, keptAt: pack.keptAt, bytes: pack.bytes, turns: hasTurns(pack), ...waysOf(pack), ...stopsOf(pack) });
        }
      }
      return kept.sort((a, b) => b.keptAt.localeCompare(a.keptAt));
    },

    async keptPackForLine(line) {
      if (!validLine(line)) return null;
      const key = rideLineKey(line);
      const packs = await deps.packs.list().catch(() => [] as readonly RidePackRecord[]);
      for (const pack of packs) {
        if ((pack.lineKey === key || isSameLineWithTurns(pack.line, line)) && (await complete(pack).catch(() => false))) return pack;
      }
      return null;
    },

    keepFacts: (line, facts) => written(async () => {
      if (!validLine(line)) return;
      const key = rideLineKey(line);
      for (const pack of await deps.packs.list().catch(() => [] as readonly RidePackRecord[])) {
        if (pack.lineKey !== key || pack.instructions !== undefined) continue;
        const turns = turnsOn(pack.line, facts);
        if (turns === null && facts.evidence === null) continue;
        await deps.packs.put({ ...pack, ...(turns === null ? {} : { turns }), ...(facts.evidence === null ? {} : { evidence: facts.evidence }) });
        changed.forEach((listener) => listener());
      }
    }),

    keepWaysHome: (line, ways, fromMeters) => written(async () => {
      if (!validLine(line)) return;
      const key = rideLineKey(line);
      for (const pack of await deps.packs.list().catch(() => [] as readonly RidePackRecord[])) {
        if (pack.lineKey !== key && !isSameLineWithTurns(pack.line, line)) continue;
        const before = pack.waysHome ?? [];
        if (before.length === 0 && ways.length === 0) continue;
        await deps.packs.put({ ...pack, waysHome: withWaysHome(before.filter(({ leaveMeters }) => leaveMeters < fromMeters), ways) });
        changed.forEach((listener) => listener());
      }
    }),
  };
}

function isQuota(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = (error as { readonly name?: unknown }).name;
  return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED";
}

/** "31 MB", "800 KB": the size a rider reads beside the switch. */
export function formatKeptSize(bytes: number): string {
  if (!(bytes > 0)) return "0 MB";
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1_000))} KB`;
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
}
