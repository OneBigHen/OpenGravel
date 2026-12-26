/**
 * How a rider wants to reach a ride that starts far away (#532): the fastest
 * way, twisty roads, or gravel. The choice is made on the ride's page, before
 * the ride exists, and carried to the ride screen, which plans the way there
 * from the live fix with the router. It holds no geometry: every leg is the
 * router's, and this only picks which of its profiles to ask.
 */

import type { ProviderRouteRequest } from "@/application/planner/route-provider";
import type { BikeConstraintSnapshot, Coordinate } from "@/domain/ride/types";
import { characterProfileFor } from "@/infrastructure/routing/graphhopper/profiles";

export type ApproachStyle = "fastest" | "twisty" | "gravel";

export const APPROACH_STYLES: readonly ApproachStyle[] = ["fastest", "twisty", "gravel"];

export const APPROACH_STYLE_WORDS: Readonly<Record<ApproachStyle, string>> = {
  fastest: "Fastest",
  twisty: "Twisty",
  gravel: "Gravel",
};

type BikeLimits = Pick<BikeConstraintSnapshot, "category" | "maintainedGravel" | "roughTracks">;

/** The ways worth offering: gravel only for a bike known to take it. Unknown is never "fine for gravel". */
export function approachStylesFor(bike: BikeLimits | null | undefined): readonly ApproachStyle[] {
  const gravel = bike != null && bike.maintainedGravel === "allow" && bike.category !== "street";
  return gravel ? APPROACH_STYLES : APPROACH_STYLES.filter((style) => style !== "gravel");
}

const ROAD_CHARACTER = { fastest: "efficient", twisty: "curvy", gravel: "balanced" } as const;
const SURFACE = { fastest: "mostly-pavement", twisty: "mostly-pavement", gravel: "dirt-preferred" } as const;

/** The router profile one way there asks for. Gravel is the adventure profile, as a dirt-seeking ride is. */
export function approachProfile(style: ApproachStyle): string {
  return style === "gravel" ? "motorcycle_adventure" : characterProfileFor(ROAD_CHARACTER[style]);
}

/** A request already built for the ride, re-aimed at one style: same ends, same avoid areas. */
export function withApproachStyle(request: ProviderRouteRequest, style: ApproachStyle): ProviderRouteRequest {
  return {
    ...request,
    profile: approachProfile(style),
    options: { ...request.options, roadCharacter: ROAD_CHARACTER[style], surfacePreference: SURFACE[style] },
  };
}

/** One way from the rider to a ride's first point, for the ride page's choices. */
export function approachRequest(args: {
  readonly requestId: string;
  readonly origin: Coordinate;
  readonly start: Coordinate;
  readonly style: ApproachStyle;
  readonly bike?: BikeLimits | null;
}): ProviderRouteRequest {
  const { requestId, origin, start, style, bike } = args;
  return withApproachStyle({
    requestId: `${requestId}-${style}`,
    origin,
    destination: start,
    stops: [],
    shaping: [],
    profile: approachProfile(style),
    avoidPolygons: [],
    options: {
      includeAlternatives: false,
      avoidHighways: false,
      tollPolicy: "allow-with-warning",
      departureNow: true,
      vehicle: "motorcycle",
      ...(bike == null ? {} : { bike: { category: bike.category, maintainedGravel: bike.maintainedGravel, roughTracks: bike.roughTracks } }),
    },
  }, style);
}

export const APPROACH_STYLE_STORAGE_KEY = "opengravel.ride.approach-style";
/** A pick made on a ride's page and not followed by Start goes stale. */
export const APPROACH_STYLE_TTL_MS = 3 * 60 * 60_000;

export interface StyleStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function sessionStore(): StyleStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** Remember the way there picked on a ride's page, by the page's ride id. */
export function rememberApproachStyle(entryId: string, style: ApproachStyle, options: { readonly storage?: StyleStorage | null; readonly now?: number } = {}): void {
  const storage = options.storage === undefined ? sessionStore() : options.storage;
  try {
    storage?.setItem(APPROACH_STYLE_STORAGE_KEY, JSON.stringify({ entryId, style, at: options.now ?? Date.now() }));
  } catch {
    // Without it Start plans the way there as before.
  }
}

/** The way there picked on this ride's page, or null. */
export function pickedApproachStyle(entryId: string, options: { readonly storage?: StyleStorage | null; readonly now?: number } = {}): ApproachStyle | null {
  const storage = options.storage === undefined ? sessionStore() : options.storage;
  try {
    const raw = storage?.getItem(APPROACH_STYLE_STORAGE_KEY) ?? null;
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as { entryId?: unknown; style?: unknown; at?: unknown };
    const now = options.now ?? Date.now();
    if (parsed.entryId !== entryId || typeof parsed.at !== "number" || now - parsed.at > APPROACH_STYLE_TTL_MS) return null;
    return isApproachStyle(parsed.style) ? parsed.style : null;
  } catch {
    return null;
  }
}

export function isApproachStyle(value: unknown): value is ApproachStyle {
  return value === "fastest" || value === "twisty" || value === "gravel";
}

/** The way home picked on a far ride's page (#533), and where home is. */
export interface HomeWay {
  readonly style: ApproachStyle;
  readonly home: Coordinate;
}

export const HOME_WAY_STORAGE_KEY = "opengravel.ride.home-way";
/** Long enough for the way there, a long ride and the stops: the rest of a riding day. */
const HOME_WAY_TTL_MS = 16 * 60 * 60_000;

/** Remember the way home, keyed by the page's ride id until the ride opens, then by the ride's own id. */
export function rememberHomeWay(key: string, way: HomeWay | null, options: { readonly storage?: StyleStorage | null; readonly now?: number } = {}): void {
  const storage = options.storage === undefined ? sessionStore() : options.storage;
  try {
    if (way === null) storage?.removeItem(HOME_WAY_STORAGE_KEY);
    else storage?.setItem(HOME_WAY_STORAGE_KEY, JSON.stringify({ key, style: way.style, home: { lon: way.home.lon, lat: way.home.lat }, at: options.now ?? Date.now() }));
  } catch {
    // Without it the ride screen simply offers no way home of its own.
  }
}

/** The way home remembered under this key, or null. */
export function homeWayFor(key: string, options: { readonly storage?: StyleStorage | null; readonly now?: number } = {}): HomeWay | null {
  const storage = options.storage === undefined ? sessionStore() : options.storage;
  try {
    const raw = storage?.getItem(HOME_WAY_STORAGE_KEY) ?? null;
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as { key?: unknown; style?: unknown; home?: { lon?: unknown; lat?: unknown }; at?: unknown };
    const now = options.now ?? Date.now();
    if (parsed.key !== key || typeof parsed.at !== "number" || now - parsed.at > HOME_WAY_TTL_MS || !isApproachStyle(parsed.style)) return null;
    const lon = parsed.home?.lon;
    const lat = parsed.home?.lat;
    if (typeof lon !== "number" || typeof lat !== "number" || Math.abs(lon) > 180 || Math.abs(lat) > 90) return null;
    return { style: parsed.style, home: { lon, lat } };
  } catch {
    return null;
  }
}
