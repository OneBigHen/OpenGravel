/**
 * `POST /api/ride/stops-ahead`: the privacy and key boundary for "cool stuff
 * ahead" on a ride.
 *
 * - The provider key stays here; the provider gets a spot and a road, and
 *   nothing about who is asking.
 * - The spot and the line are rounded to about 100 m and the line thinned
 *   before they leave. Nothing here logs them.
 * - A provider that is down, slow or not set up is an honest `unavailable`
 *   (HTTP 200), never a 500: the ride goes on without it.
 */

import { eventTheme } from "@/application/discover/things";
import type { NearbyPlace, PlacesSource, RideAheadRequest, RideAheadResult } from "@/application/places";
import type { StopAhead, StopsAheadBody } from "@/application/ride-session/stops-ahead";
import type { Coordinate } from "@/domain/ride/types";
import { thinLine } from "@/infrastructure/places";
import { defaultPlacesSource } from "@/server/places/handler";

export const MAX_STOPS_AHEAD_POINTS = 5_000;
const SENT_POINTS = 200;
/** Riders close together share one answer this long: under the fastest re-ask. */
const CACHE_TTL_MS = 30_000;
const CACHE_MAX_ENTRIES = 256;

export interface StopsAheadDeps {
  readonly source?: PlacesSource | null;
  readonly now?: () => number;
}

const cache = new Map<string, { readonly body: StopsAheadBody; readonly expiresAt: number }>();

export function clearStopsAheadCache(): void {
  cache.clear();
}

function invalid(message: string): Response {
  return Response.json({ error: { code: "validation", message } }, { status: 400 });
}

function answer(body: StopsAheadBody): Response {
  return Response.json(body, { headers: { "cache-control": "no-store" } });
}

function unavailable(reason: string, retryable: boolean): Response {
  return answer({ availability: "unavailable", stops: [], reason, retryable });
}

const round = (value: number, places: number): number => Number(value.toFixed(places));

function point(value: unknown): Coordinate | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { lon, lat } = value as Record<string, unknown>;
  return typeof lon === "number" && Number.isFinite(lon) && lon >= -180 && lon <= 180
    && typeof lat === "number" && Number.isFinite(lat) && lat >= -90 && lat <= 90
    // About 100 m: enough to find what is ahead, not where someone is parked.
    ? { lon: round(lon, 3), lat: round(lat, 3) }
    : null;
}

function parseRequest(body: unknown): RideAheadRequest | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "A JSON body is required.";
  const input = body as Record<string, unknown>;
  const position = point(input["position"]);
  if (position === null) return "position must be a {lon, lat}.";
  const heading = input["headingDegrees"];
  if (heading !== undefined && !(typeof heading === "number" && heading >= 0 && heading <= 360)) {
    return "headingDegrees must be between 0 and 360.";
  }
  const speed = input["speedMph"];
  if (speed !== undefined && !(typeof speed === "number" && Number.isFinite(speed) && speed >= 0 && speed <= 200)) {
    return "speedMph must be between 0 and 200.";
  }
  const raw = input["line"];
  let line: readonly Coordinate[] | undefined;
  if (raw !== undefined) {
    if (!Array.isArray(raw) || raw.length < 2 || raw.length > MAX_STOPS_AHEAD_POINTS) {
      return `line must be 2–${MAX_STOPS_AHEAD_POINTS} {lon, lat} points.`;
    }
    const points = raw.map(point);
    if (points.some((entry) => entry === null)) return "line contains an invalid coordinate.";
    line = thinLine(points as Coordinate[], SENT_POINTS);
  }
  return {
    position,
    ...(heading === undefined ? {} : { headingDegrees: Math.round(heading) }),
    ...(line === undefined ? {} : { line }),
    // The provider wants an expected average between 5 and 90.
    ...(speed === undefined || speed < 5 ? {} : { speedMph: Math.min(90, Math.round(speed)) }),
  };
}

const GOOD = new Set(["on", "open", "soon", "unknown"]);
const GONE = new Set(["cancelled", "postponed", "sold_out"]);

/** Outdoor places told by the end of their name. A "Memorial Hall" or a "Park Museum" keeps hours and fails. */
const OPEN_AIR_NAMES: readonly (readonly [RegExp, string])[] = [
  [/\bnational (military|battlefield) park$|\bbattlefield$/i, "Battlefield"],
  [/\bnational historical park$/i, "Historical park"],
  [/\bnational park$/i, "National park"],
  [/\bstate park( natural area)?$/i, "State park"],
  [/\bhistoric district$/i, "Historic district"],
  [/\bmonument$/i, "Monument"],
  [/\bmemorial$/i, "Memorial"],
];

/** What an outdoor place is, for one that keeps no hours. The provider has already left out those reached after dark. */
function openAirWord({ kind, category, name }: NearbyPlace): string | null {
  if (kind !== "sight") return null;
  if (category === "viewpoint") return "Overlook";
  if (category === "waterfall") return "Waterfall";
  if (category !== "park" && category !== "historic") return null;
  // "Pennsylvania State Memorial, Gettysburg": the town is not part of what it is.
  const plain = name.split(",")[0]!.trim();
  return OPEN_AIR_NAMES.find(([ending]) => ending.test(plain))?.[1] ?? null;
}

function toStop(place: NearbyPlace): StopAhead | null {
  const arrival = place.onArrival;
  // With no judgement of the arrival there is nothing true to say about it.
  if (arrival === undefined || !GOOD.has(arrival.state)) return null;
  if (place.pick?.chore === true || GONE.has(place.eventStatus ?? "") || place.approximatePin === true) return null;
  if (place.kind === "event" && place.motorcycleSpecific !== true && eventTheme(place) === null) return null;
  const outdoors = arrival.state === "unknown" ? openAirWord(place) : null;
  return {
    id: place.id,
    kind: place.kind,
    name: place.name,
    coordinate: place.coordinate,
    state: arrival.state as StopAhead["state"],
    ...(outdoors === null ? {} : { openAir: true as const }),
    // Unknown hours are said as unknown, whatever words came with them.
    text: outdoors ?? (arrival.state === "unknown" && /\bopen\b/i.test(arrival.text) ? "Hours not known" : arrival.text),
    endsAt: place.kind === "event" && place.allDay !== true ? place.endUtc ?? null : null,
  };
}

/** Riders in about the same kilometre, heading and road share a key. */
function cellKey(source: string, ask: RideAheadRequest): string {
  const at = (c: Coordinate | undefined): string => (c === undefined ? "" : `${c.lat.toFixed(2)},${c.lon.toFixed(2)}`);
  const line = ask.line;
  return [
    source,
    at(ask.position),
    ask.headingDegrees === undefined ? "" : Math.round(ask.headingDegrees / 45) % 8,
    ask.speedMph === undefined ? "" : Math.round(ask.speedMph / 10),
    at(line?.[Math.floor(line.length / 2)]),
    at(line?.[line.length - 1]),
  ].join("|");
}

export async function handleStopsAheadRequest(request: Request, deps: StopsAheadDeps = {}): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return invalid("A JSON body is required.");
  }
  const ask = parseRequest(body);
  if (typeof ask === "string") return invalid(ask);
  try {
    const source = deps.source === undefined ? await defaultPlacesSource() : deps.source;
    if (source?.rideAhead === undefined) return unavailable("Stops ahead are not set up on this server.", false);
    const now = (deps.now ?? Date.now)();
    const key = cellKey(source.id, ask);
    const hit = cache.get(key);
    if (hit !== undefined && hit.expiresAt > now) return answer(hit.body);
    const result: RideAheadResult = await source.rideAhead(ask, request.signal);
    if (result.availability === "unavailable") return unavailable(result.reason, result.retryable);
    const out: StopsAheadBody = {
      availability: "available",
      stops: result.places.flatMap((place) => toStop(place) ?? []),
      askAgain: result.askAgain,
    };
    cache.set(key, { body: out, expiresAt: now + CACHE_TTL_MS });
    while (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value!);
    return answer(out);
  } catch {
    // Said without the error: it could carry the request, and so the rider's spot.
    return unavailable("Stops ahead could not be checked right now.", true);
  }
}
