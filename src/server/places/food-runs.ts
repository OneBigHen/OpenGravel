/**
 * `GET /api/places/runs?kind=ice-cream&lat=40.63&lon=-75.99`: candidates for a
 * food run (see `application/places/food-runs.ts`). The browser ranks them; the
 * server only asks the providers, so the keys stay here.
 *
 * - POI kinds ask TomTom around six points on a ring about 19 mi out, each
 *   with a 14 mi radius, so the answer covers the 8–40 mi a run means instead
 *   of the nearest ten places in town. Ring points fail independently.
 * - "happy-hour" and "events" ask the configured places feed
 *   (events.henning.rodeo) for today's happy hours (with their specials) or
 *   this week's events in a box around the rider.
 *
 * Answers are cached per kind and ~1 km cell for three hours. A provider that
 * is missing or down is `unavailable` with a reason, never an empty list.
 */

import {
  foodRunKind,
  type FoodRunAnswer,
  type FoodRunPlace,
} from "@/application/places/food-runs";
import type { PlacesSource } from "@/application/places/places-source";
import type { NearbyPlace } from "@/application/places/types";
import type { Coordinate } from "@/domain/ride/types";
import type { TomTomPlaceSearch } from "@/infrastructure/geocoding/tomtom";

export const FOOD_RUN_RING_METERS = 30_000;
export const FOOD_RUN_RING_RADIUS_METERS = 22_000;
export const FOOD_RUN_RING_POINTS = 6;
export const FOOD_RUN_CACHE_TTL_MS = 3 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;
/** Half the happy-hour box: 0.55° of latitude is ~38 mi; longitude stays under the feed's 1.5° side. */
const HAPPY_BOX_HALF_LAT = 0.55;
const HAPPY_BOX_HALF_LON = 0.74;

export interface FoodRunDeps {
  readonly tomtom?: TomTomPlaceSearch | undefined;
  readonly places?: PlacesSource | null | undefined;
  readonly now?: () => number;
}

export interface FoodRunResult {
  readonly status: number;
  readonly body: FoodRunAnswer | { readonly error: { readonly code: "validation"; readonly message: string } };
}

const cache = new Map<string, { readonly answer: FoodRunAnswer; readonly expiresAt: number }>();

export function clearFoodRunCache(): void {
  cache.clear();
}

/** The point `meters` from `from` on `bearing` degrees (spherical Earth). */
export function pointFrom(from: Coordinate, bearing: number, meters: number): Coordinate {
  const radius = 6_371_008.8;
  const delta = meters / radius;
  const theta = bearing * Math.PI / 180;
  const lat1 = from.lat * Math.PI / 180;
  const lon1 = from.lon * Math.PI / 180;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(delta) + Math.cos(lat1) * Math.sin(delta) * Math.cos(theta));
  const lon2 = lon1 + Math.atan2(Math.sin(theta) * Math.sin(delta) * Math.cos(lat1), Math.cos(delta) - Math.sin(lat1) * Math.sin(lat2));
  return { lat: lat2 * 180 / Math.PI, lon: ((lon2 * 180 / Math.PI + 540) % 360) - 180 };
}

/** Six ring points, north first, clockwise. */
export function ringCenters(at: Coordinate): Coordinate[] {
  return Array.from({ length: FOOD_RUN_RING_POINTS }, (_, index) =>
    pointFrom(at, index * 360 / FOOD_RUN_RING_POINTS, FOOD_RUN_RING_METERS));
}

function validation(message: string): FoodRunResult {
  return { status: 400, body: { error: { code: "validation", message } } };
}

function happyHourCandidate(place: NearbyPlace): FoodRunPlace {
  return {
    place: {
      id: String(place.id),
      name: place.name,
      label: [place.name, place.city].filter(Boolean).join(", "),
      context: [place.category, place.address || place.city].filter(Boolean).join(" · "),
      coordinate: place.coordinate,
      provider: "places",
    },
    specials: place.specials,
    fromUtc: place.startUtc ?? null,
    untilUtc: place.endUtc ?? null,
    schedule: place.schedule,
  };
}

function eventCandidate(place: NearbyPlace): FoodRunPlace {
  return {
    ...happyHourCandidate(place),
    specials: [],
    when: place.label || null,
    about: [place.venue, place.category].filter(Boolean).join(" · ") || null,
    ...(place.motorcycleSpecific === true ? { motorcycle: true } : {}),
  };
}

/** Today's happy hours, or this week's events, from the places feed in a box around the rider. */
async function fromFeed(places: PlacesSource, kind: "happy-hour" | "events", at: Coordinate, signal?: AbortSignal): Promise<FoodRunAnswer> {
  const feedKind = kind === "happy-hour" ? "happy_hour" : "event";
  const result = await places.inExtent({
    west: at.lon - HAPPY_BOX_HALF_LON,
    east: at.lon + HAPPY_BOX_HALF_LON,
    south: at.lat - HAPPY_BOX_HALF_LAT,
    north: at.lat + HAPPY_BOX_HALF_LAT,
  }, { kinds: [feedKind], window: kind === "happy-hour" ? "today" : "week" }, signal);
  if (result.availability !== "available") return { status: "unavailable", kind, reason: result.reason };
  const mine = result.places.filter((place) => place.kind === feedKind);
  return { status: "ok", kind, places: mine.map(kind === "happy-hour" ? happyHourCandidate : eventCandidate) };
}

async function ringSearch(tomtom: TomTomPlaceSearch, kind: FoodRunAnswer["kind"], query: string, at: Coordinate, signal?: AbortSignal): Promise<FoodRunAnswer> {
  const answers = await Promise.allSettled(ringCenters(at).map((center) =>
    tomtom.search({ query, center, radiusMeters: FOOD_RUN_RING_RADIUS_METERS, limit: 10, ...(signal ? { signal } : {}) })));
  const found = answers.flatMap((answer) => (answer.status === "fulfilled" ? answer.value : []));
  if (found.length === 0 && answers.every((answer) => answer.status === "rejected")) {
    return { status: "unavailable", kind, reason: "Place search is unavailable right now." };
  }
  const seen = new Set<string>();
  const places = found.filter((place) => (seen.has(place.id) ? false : (seen.add(place.id), true)));
  return { status: "ok", kind, places: places.map((place) => ({ place })) };
}

export async function handleFoodRunRequest(url: URL, deps: FoodRunDeps, signal?: AbortSignal): Promise<FoodRunResult> {
  const kind = foodRunKind(url.searchParams.get("kind"));
  if (kind === null) return validation("kind must be one of ice-cream, diner, coffee, bakery, bbq, brewery, happy-hour, events.");
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  if (!url.searchParams.has("lat") || !url.searchParams.has("lon") || !Number.isFinite(lat) || !Number.isFinite(lon)
    || lat < -85 || lat > 85 || lon < -180 || lon > 180) return validation("lat and lon must be a real place.");
  const at = { lat, lon };
  const now = (deps.now ?? Date.now)();
  const key = `${kind.id}|${lat.toFixed(2)}|${lon.toFixed(2)}`;
  const cached = cache.get(key);
  if (cached !== undefined && cached.expiresAt > now) return { status: 200, body: cached.answer };

  let answer: FoodRunAnswer;
  if (kind.query === null) {
    const feed = kind.id === "events" ? "events" : "happy-hour";
    const what = feed === "events" ? "Events" : "Happy hours";
    answer = deps.places
      ? await fromFeed(deps.places, feed, at, signal).catch(() => ({ status: "unavailable", kind: kind.id, reason: `${what} are unavailable right now.` } as const))
      : { status: "unavailable", kind: kind.id, reason: `${what} aren't set up on this server.` };
  } else {
    answer = deps.tomtom
      ? await ringSearch(deps.tomtom, kind.id, kind.query, at, signal)
      : { status: "unavailable", kind: kind.id, reason: "Place search isn't set up on this server." };
  }
  if (answer.status === "ok") {
    if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value!);
    cache.set(key, { answer, expiresAt: now + FOOD_RUN_CACHE_TTL_MS });
  }
  return { status: 200, body: answer };
}
