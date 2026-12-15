/**
 * `GET /api/passport/places`: every place a rider can collect in the Ride
 * Passport, from the same OSM index Discover reads (`OGV_DISCOVER_OSM_PLACES`).
 *
 * The browser fetches this once and matches it against the rider's own
 * recordings on the device, so nothing about a ride is ever sent here.
 * A server with no index answers 200 `{ status: "unavailable" }` so the page can
 * say so honestly instead of showing an empty passport.
 */

import { readFile } from "node:fs/promises";

import { normalizedName } from "@/application/discover/dedupe";
import { classifyPassportPlace } from "@/application/passport/collections";
import { haversine } from "@/domain/geometry/analysis";
import type { PassportPlace } from "@/application/passport/types";

type Env = Readonly<Record<string, string | undefined>>;

export interface PassportPlacesBody {
  readonly status: "ok";
  readonly version: number;
  readonly builtAt: string;
  readonly places: readonly PassportPlace[];
}

export interface PassportUnavailableBody {
  readonly status: "unavailable";
  readonly reason: string;
}

export interface PassportHandlerResult {
  readonly status: number;
  readonly body: PassportPlacesBody | PassportUnavailableBody;
}

interface RawIndex {
  readonly version?: unknown;
  readonly builtAt?: unknown;
  readonly places?: unknown;
}

interface RawPlace {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly c?: unknown;
  readonly at?: unknown;
}

const READY_TTL_MS = 10 * 60_000;
/** A missing index is retried soon: it may only be mid-rebuild. */
const MISSING_TTL_MS = 60_000;
const DUPLICATE_METERS = 500;

/** Pure: the passport view of a parsed OSM index, or null when it is not an index. */
export function passportPlacesFromIndex(raw: unknown): PassportPlacesBody | null {
  if (typeof raw !== "object" || raw === null) return null;
  const index = raw as RawIndex;
  if (!Array.isArray(index.places)) return null;
  const places: PassportPlace[] = [];
  const seen = new Set<string>();
  const sameName = new Map<string, PassportPlace[]>();
  for (const entry of index.places as readonly RawPlace[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const { id, name, c, at } = entry;
    if (typeof id !== "string" || typeof name !== "string" || !Array.isArray(c) || !Array.isArray(at) || seen.has(id)) continue;
    const lon = Number(at[0]);
    const lat = Number(at[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) continue;
    const trimmed = name.trim();
    if (trimmed === "") continue;
    const collection = classifyPassportPlace(c.filter((value): value is string => typeof value === "string"), trimmed);
    if (collection === null) continue;
    seen.add(id);
    // OSM often maps one bridge or falls twice (a node and a way, "Sheards Mill" and
    // "Sheard's Mill"): the same name in the same collection within 500 m is one stamp.
    const key = `${collection}|${normalizedName(trimmed).replace(/\s+/g, "")}`;
    const twin = sameName.get(key)?.find((other) => haversine(other, { lon, lat }) <= DUPLICATE_METERS);
    if (twin !== undefined) continue;
    // Five decimals is about a metre: enough to match, smaller to send.
    const place = { id, name: trimmed, collection, lon: Math.round(lon * 1e5) / 1e5, lat: Math.round(lat * 1e5) / 1e5 };
    places.push(place);
    sameName.set(key, [...(sameName.get(key) ?? []), place]);
  }
  return {
    status: "ok",
    version: typeof index.version === "number" ? index.version : 1,
    builtAt: typeof index.builtAt === "string" ? index.builtAt : "",
    places,
  };
}

let cached: { readonly path: string; readonly expiresAt: number; readonly result: PassportHandlerResult } | null = null;

export function clearPassportCache(): void {
  cached = null;
}

export interface PassportHandlerDeps {
  readonly env?: Env;
  readonly now?: () => number;
  readonly read?: (path: string) => Promise<string>;
}

export async function handlePassportPlaces(deps: PassportHandlerDeps = {}): Promise<PassportHandlerResult> {
  const now = (deps.now ?? Date.now)();
  const path = (deps.env ?? process.env)["OGV_DISCOVER_OSM_PLACES"]?.trim() ?? "";
  if (cached !== null && cached.path === path && cached.expiresAt > now) return cached.result;
  const unavailable = (reason: string): PassportHandlerResult => ({ status: 200, body: { status: "unavailable", reason } });
  let result: PassportHandlerResult;
  let ttl = MISSING_TTL_MS;
  if (path === "") {
    result = unavailable("The places index is not set up on this server.");
  } else {
    try {
      const body = passportPlacesFromIndex(JSON.parse(await (deps.read ?? ((file: string) => readFile(file, "utf8")))(path)));
      if (body === null || body.places.length === 0) {
        result = unavailable("The places index is empty.");
      } else {
        result = { status: 200, body };
        ttl = READY_TTL_MS;
      }
    } catch {
      result = unavailable("The places index could not be read.");
    }
  }
  cached = { path, expiresAt: now + ttl, result };
  return result;
}
