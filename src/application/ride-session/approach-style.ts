/**
 * How a rider wants to reach a ride that starts far away (#532): the fastest
 * way, twisty roads, or gravel. The choice is made on the ride's page, before
 * the ride exists, and carried to the ride screen, which plans the way there
 * from the live fix with the router. It holds no geometry: every leg is the
 * router's, and this only picks which of its profiles to ask.
 */

import { METERS_PER_MILE } from "@/application/planner/measurements";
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

/** Past this, straight as the crow flies, only the fastest way is worth asking for. */
export const VERY_FAR_METERS = 300 * METERS_PER_MILE;

/** The ways this bike may be sent over that distance. */
export function waysFor(bike: BikeLimits | null | undefined, meters: number): readonly ApproachStyle[] {
  return meters > VERY_FAR_METERS ? APPROACH_STYLES.slice(0, 1) : approachStylesFor(bike);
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

/** What the rider picked for the day around a far ride: the way there and, when they want one, the way back. */
export interface DayPick {
  readonly there: ApproachStyle;
  /** Back to where they set out from, after the ride; absent ends the day where the ride ends. */
  readonly back?: ApproachStyle;
}

/** Remember the ways picked on a ride's page, by the page's ride id. */
export function rememberDay(entryId: string, pick: DayPick, options: { readonly storage?: StyleStorage | null; readonly now?: number } = {}): void {
  const storage = options.storage === undefined ? sessionStore() : options.storage;
  try {
    storage?.setItem(APPROACH_STYLE_STORAGE_KEY, JSON.stringify({ entryId, style: pick.there, back: pick.back, at: options.now ?? Date.now() }));
  } catch {
    // Without it Start plans the way there as before.
  }
}

/** The ways picked on this ride's page, or null. Only ways in `allowed`: the rider may have changed bikes since. */
export function pickedDay(entryId: string, allowed: readonly ApproachStyle[], options: { readonly storage?: StyleStorage | null; readonly now?: number } = {}): DayPick | null {
  const storage = options.storage === undefined ? sessionStore() : options.storage;
  try {
    const raw = storage?.getItem(APPROACH_STYLE_STORAGE_KEY) ?? null;
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as { entryId?: unknown; style?: unknown; back?: unknown; at?: unknown };
    const now = options.now ?? Date.now();
    if (parsed.entryId !== entryId || typeof parsed.at !== "number" || now - parsed.at > APPROACH_STYLE_TTL_MS || !isApproachStyle(parsed.style) || !allowed.includes(parsed.style)) return null;
    return { there: parsed.style, ...(isApproachStyle(parsed.back) && allowed.includes(parsed.back) ? { back: parsed.back } : {}) };
  } catch {
    return null;
  }
}

export function isApproachStyle(value: unknown): value is ApproachStyle {
  return value === "fastest" || value === "twisty" || value === "gravel";
}
