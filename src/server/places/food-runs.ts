/**
 * `GET /api/places/runs?kind=ice-cream&lat=40.63&lon=-75.99`: candidates for a
 * food run (see `application/places/food-runs.ts`). The browser ranks them; the
 * server only asks the providers, so the keys stay here.
 *
 * - POI kinds are answered by our own place file (`./indexed-stops.ts`) inside
 *   its area. Elsewhere they ask TomTom around eight points on a ring about 22 mi out, each
 *   with a 16 mi radius and up to 25 answers, so the answer covers the 8–40 mi
 *   a run means (the whole band out to ~34 mi, and on the spokes to 40) instead
 *   of the nearest ten places in town. TomTom answers about five searches a
 *   second and refuses the rest, so the ring asks four at a time, a second
 *   apart, and asks a refused point once more. Ring points fail independently.
 * - "happy-hour" and "events" ask the configured places feed
 *   (events.henning.rodeo) for today's happy hours (with their specials) or
 *   this week's events in a box around the rider.
 * - "sunset" and "sunrise" read the measured overlooks
 *   (`./sunset-overlooks.ts`): those in reach that face the next sunset (or
 *   sunrise) at least 25 minutes off, with the forecast sky then. They are
 *   not cached here: the answer turns over with the sun, and both inputs are
 *   cached where they are read.
 *
 * Answers are cached per kind and ~1 km cell for three hours (happy hours one hour). A provider that
 * is missing or down is `unavailable` with a reason, never an empty list.
 */

import type { PlaceMatch } from "@/application/geocoding/place-search";
import {
  FOOD_RUN_IDS,
  foodRunKind,
  SUN_RUN_LOOKAHEAD_MS,
  type FoodRunAnswer,
  type FoodRunPlace,
} from "@/application/places/food-runs";
import type { PlacesSource } from "@/application/places/places-source";
import type { NearbyPlace } from "@/application/places/types";
import type { Coordinate } from "@/domain/ride/types";
import type { TomTomPlaceSearch } from "@/infrastructure/geocoding/tomtom";
import type { HourlyForecastSource } from "@/server/weather/forecast-source";

import { upcomingNights } from "@/application/sky/night-sky";

import type { PlaceIndex } from "@/server/geocoding/place-index";

import { indexedRun } from "./indexed-stops";
import { darkSkyCandidates, nightFacts, type TownLights } from "./dark-sky";
import { skyOutlook, sunriseCandidates, sunsetCandidates, upcomingSunMoments, type OverlookSpots } from "./sunset-overlooks";

export const FOOD_RUN_RING_METERS = 36_000;
export const FOOD_RUN_RING_RADIUS_METERS = 26_000;
export const FOOD_RUN_RING_POINTS = 8;
/** Per ring point: enough that a busy town's chains cannot fill every slot before the local places. */
export const FOOD_RUN_RING_LIMIT = 25;
export const FOOD_RUN_CACHE_TTL_MS = 3 * 60 * 60 * 1000;
/** TomTom Search takes about five requests a second; a ring asks this many at once, then pauses. */
export const FOOD_RUN_RING_BATCH = 4;
export const FOOD_RUN_RING_PAUSE_MS = 1_050;
/** Happy hours are today's windows: an answer lives an hour, so last night's are gone long before the next happy hour. */
export const HAPPY_HOUR_CACHE_TTL_MS = 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;
/** A sun run looks this many sunsets (or sunrises) ahead: about what the hourly forecast covers. */
export const SUN_OUTLOOK_DAYS = 7;
/** A dark-sky run looks back this far for tonight's dusk, so a ride after midnight still plans for the night it is in. */
const NIGHT_LOOKBACK_MS = 12 * 60 * 60 * 1000;
/** A night is still worth riding out into with this much of it left: the ride (up to 60 mi) and time under the stars. */
const NIGHT_LEFT_MS = 3 * 60 * 60 * 1000;
/** A later day's overlooks are measured from this long before its sun: after the day before's, before its own. */
const SUN_DAY_LEAD_MS = 3 * 60 * 60 * 1000;
/** Half the happy-hour box: 0.55° of latitude is ~38 mi; longitude stays under the feed's 1.5° side. */
const HAPPY_BOX_HALF_LAT = 0.55;
const HAPPY_BOX_HALF_LON = 0.74;

export interface FoodRunDeps {
  /** Our own place file, asked before any provider. */
  readonly index?: () => PlaceIndex | null;
  readonly tomtom?: TomTomPlaceSearch | undefined;
  readonly places?: PlacesSource | null | undefined;
  readonly now?: () => number;
  /** Waits between ring batches; tests pass one that does not wait. */
  readonly pause?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** The measured overlooks, for the sunset run. */
  readonly overlooks?: () => Promise<OverlookSpots>;
  /** The hourly forecast, for the sky at sunset. */
  readonly forecast?: HourlyForecastSource | undefined;
  /** The town lights, for how dark a dark-sky overlook's sky is. */
  readonly townLights?: () => Promise<TownLights>;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); }
    signal?.addEventListener("abort", done, { once: true });
  });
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

/** The ring points, north first, clockwise. */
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

async function ringSearch(
  tomtom: TomTomPlaceSearch,
  kind: FoodRunAnswer["kind"],
  query: string,
  at: Coordinate,
  pause: (ms: number, signal?: AbortSignal) => Promise<void>,
  signal?: AbortSignal,
): Promise<FoodRunAnswer> {
  const centers = ringCenters(at);
  const answers: PromiseSettledResult<PlaceMatch[]>[] = centers.map(() => ({ status: "rejected", reason: new Error("not asked") }));
  let pending = centers.map((_, index) => index);
  let asked = 0;
  const stopped = (): boolean => signal?.aborted === true;
  // A first pass in paced batches, then one more try for the points TomTom refused.
  for (let pass = 0; pass < 2 && pending.length > 0 && !stopped(); pass += 1) {
    const refused: number[] = [];
    for (let start = 0; start < pending.length && !stopped(); start += FOOD_RUN_RING_BATCH) {
      if (asked > 0) await pause(FOOD_RUN_RING_PAUSE_MS, signal);
      const batch = pending.slice(start, start + FOOD_RUN_RING_BATCH);
      asked += batch.length;
      const settled = await Promise.allSettled(batch.map((index) => tomtom.search({
        query, center: centers[index]!, radiusMeters: FOOD_RUN_RING_RADIUS_METERS, limit: FOOD_RUN_RING_LIMIT, exact: true, ...(signal ? { signal } : {}),
      })));
      settled.forEach((answer, position) => {
        const index = batch[position]!;
        answers[index] = answer;
        if (answer.status === "rejected") refused.push(index);
      });
    }
    pending = refused;
  }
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
  if (kind === null) return validation(`kind must be one of ${FOOD_RUN_IDS.join(", ")}.`);
  const lat = Number(url.searchParams.get("lat"));
  const lon = Number(url.searchParams.get("lon"));
  if (!url.searchParams.has("lat") || !url.searchParams.has("lon") || !Number.isFinite(lat) || !Number.isFinite(lon)
    || lat < -85 || lat > 85 || lon < -180 || lon > 180) return validation("lat and lon must be a real place.");
  const at = { lat, lon };
  const now = (deps.now ?? Date.now)();
  const key = `${kind.id}|${lat.toFixed(2)}|${lon.toFixed(2)}`;
  const cached = cache.get(key);
  if (cached !== undefined && cached.expiresAt > now) return { status: 200, body: cached.answer };

  if (kind.id === "sunset" || kind.id === "sunrise") {
    const nthRaw = url.searchParams.get("nth");
    const nth = nthRaw === null ? 0 : Number(nthRaw);
    if (!Number.isInteger(nth) || nth < 0 || nth >= SUN_OUTLOOK_DAYS) return validation(`nth must be a whole number from 0 to ${SUN_OUTLOOK_DAYS - 1}.`);
    const spots = deps.overlooks ? await deps.overlooks().catch((): OverlookSpots => ({ status: "unavailable", reason: "Overlooks are unavailable right now." }))
      : { status: "unavailable", reason: "Overlooks aren't set up on this server." } as const;
    if (spots.status !== "ok") return { status: 200, body: { status: "unavailable", kind: kind.id, reason: spots.reason } };
    // Too close to it, every overlook is too late: plan for the next one. A later day (`nth`) is
    // measured from a few hours before its own sun.
    const moments = upcomingSunMoments(at, now + SUN_RUN_LOOKAHEAD_MS, kind.id, SUN_OUTLOOK_DAYS);
    const planned = moments[nth];
    if (planned === undefined) return { status: 200, body: { status: "ok", kind: kind.id, places: [], sky: null, outlook: [], nth } };
    const from = nth === 0 ? now + SUN_RUN_LOOKAHEAD_MS : planned - SUN_DAY_LEAD_MS;
    const places = kind.id === "sunset" ? sunsetCandidates(spots.spots, at, from) : sunriseCandidates(spots.spots, at, from);
    const outlook = deps.forecast && places.length > 0 ? await skyOutlook(deps.forecast, at, moments, signal) : [];
    const sky = outlook.find((entry) => entry.nth === nth) ?? null;
    return { status: 200, body: { status: "ok", kind: kind.id, places, sky, outlook, nth } };
  }

  if (kind.id === "dark-sky") {
    const nthRaw = url.searchParams.get("nth");
    const nth = nthRaw === null ? 0 : Number(nthRaw);
    if (!Number.isInteger(nth) || nth < 0 || nth >= SUN_OUTLOOK_DAYS) return validation(`nth must be a whole number from 0 to ${SUN_OUTLOOK_DAYS - 1}.`);
    const [spots, towns] = await Promise.all([
      deps.overlooks ? deps.overlooks().catch((): OverlookSpots => ({ status: "unavailable", reason: "Overlooks are unavailable right now." }))
        : Promise.resolve<OverlookSpots>({ status: "unavailable", reason: "Overlooks aren't set up on this server." }),
      deps.townLights ? deps.townLights().catch((): TownLights => ({ status: "unavailable", reason: "Dark-sky estimates are unavailable right now." }))
        : Promise.resolve<TownLights>({ status: "unavailable", reason: "Dark-sky estimates aren't set up on this server." }),
    ]);
    if (spots.status !== "ok") return { status: 200, body: { status: "unavailable", kind: kind.id, reason: spots.reason } };
    if (towns.status !== "ok") return { status: 200, body: { status: "unavailable", kind: kind.id, reason: towns.reason } };
    // Tonight, even after midnight while it is still dark; a night with too little dark left to ride out for is over.
    const nights = upcomingNights(at, now - NIGHT_LOOKBACK_MS, SUN_OUTLOOK_DAYS + 1).filter((night) => night.dawnMs > now + NIGHT_LEFT_MS).slice(0, SUN_OUTLOOK_DAYS);
    const places = darkSkyCandidates(spots.spots, towns.towns, at);
    const skies = deps.forecast && places.length > 0
      // The sky when the dark begins, or now when it already has (the forecast holds no past hours).
      ? await skyOutlook(deps.forecast, at, nights.map((night) => Math.max(now, night.dark?.fromMs ?? night.duskMs)), signal)
      : [];
    return { status: 200, body: { status: "ok", kind: kind.id, places, nights: nightFacts(nights, skies), nth } };
  }

  let answer: FoodRunAnswer;
  if (kind.query === null) {
    const feed = kind.id === "events" ? "events" : "happy-hour";
    const what = feed === "events" ? "Events" : "Happy hours";
    answer = deps.places
      ? await fromFeed(deps.places, feed, at, signal).catch(() => ({ status: "unavailable", kind: kind.id, reason: `${what} are unavailable right now.` } as const))
      : { status: "unavailable", kind: kind.id, reason: `${what} aren't set up on this server.` };
  } else {
    const index = deps.index?.() ?? null;
    const ours = index === null ? null : indexedRun(index, kind.id, at);
    answer = ours !== null ? { status: "ok", kind: kind.id, places: ours.map((place) => ({ place })) } : deps.tomtom
      ? await ringSearch(deps.tomtom, kind.id, kind.query, at, deps.pause ?? sleep, signal)
      : { status: "unavailable", kind: kind.id, reason: "Place search isn't set up on this server." };
  }
  if (answer.status === "ok") {
    if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value!);
    cache.set(key, { answer, expiresAt: now + (kind.id === "happy-hour" ? HAPPY_HOUR_CACHE_TTL_MS : FOOD_RUN_CACHE_TTL_MS) });
  }
  return { status: 200, body: answer };
}
