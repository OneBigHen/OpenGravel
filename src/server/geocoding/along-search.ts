/**
 * `/api/geocode/along`: a rider's own words, answered along the ride they have.
 *
 * "wawa" with a loop on the map means one the loop goes by, not the one nearest
 * home. The words are asked of our own place index at points along the line;
 * what is close enough to the road to stop at comes back in riding order. The
 * index holds no opening hours, so nothing here claims to be open. Ground it
 * does not stock finds nothing, and the rider gets the ordinary search.
 */

import { PLACE_QUERY_MAX_LENGTH, PLACE_QUERY_MIN_LENGTH, dedupePlaces, type PlaceMatch } from "@/application/geocoding/place-search";
import { lineLengthMeters, projectAlong, sampleLine, type LngLat } from "@/application/map-layers";
import type { GeocodeDependencies } from "@/server/geocoding/handler";
import { fixtureSearch, GEOCODE_FIXTURE_ENV } from "@/server/geocoding/fixture-places";
import { MAX_OFF_ROUTE_METERS, parseLine } from "@/server/map-layers/along";

const SAMPLE_SPACING_METERS = 6_000;
/** Each one is a look through the index, so a long tour is asked less often rather than longer. */
const MAX_SAMPLES = 16;
/** The ride is cut in this many stretches, and the list takes as many from each. */
const STRETCHES = 5;
const PER_STRETCH = 2;

export function searchAlong(search: (query: string, at: { readonly lat: number; readonly lon: number }) => readonly PlaceMatch[], query: string, line: readonly LngLat[]): readonly PlaceMatch[] {
  const found = new Map<string, PlaceMatch>();
  for (const [lon, lat] of sampleLine(line, SAMPLE_SPACING_METERS, MAX_SAMPLES)) for (const place of search(query, { lat, lon })) found.set(place.id, place);
  const total = lineLengthMeters(line);
  const placed = [...found.values()]
    .map((place) => ({ place, ...projectAlong(line, [place.coordinate.lon, place.coordinate.lat]) }))
    .filter(({ offMeters }) => offMeters <= MAX_OFF_ROUTE_METERS);
  // Ten pumps in the first town are no help at mile 50: the closest to the road of each stretch.
  const stretches = Array.from({ length: STRETCHES }, (_, at) => placed.filter(({ alongMeters }) => Math.min(STRETCHES - 1, Math.floor(alongMeters / total * STRETCHES)) === at)
    .sort((a, b) => a.offMeters - b.offMeters).slice(0, PER_STRETCH));
  return dedupePlaces(stretches.flat().sort((a, b) => a.alongMeters - b.alongMeters).map(({ place, alongMeters }) => ({ ...place, alongMeters: Math.round(alongMeters) })));
}

export async function handleGeocodeAlong(request: Request, dependencies: Pick<GeocodeDependencies, "index" | "env">): Promise<Response> {
  const reply = (status: number, body: unknown): Response => Response.json(body, { status, headers: { "cache-control": "private, no-store" } });
  const body = await request.json().catch(() => null) as { readonly q?: unknown; readonly line?: unknown } | null;
  const query = typeof body?.q === "string" ? body.q.trim() : "";
  const line = parseLine(body?.line);
  if (line === null || query.length < PLACE_QUERY_MIN_LENGTH || query.length > PLACE_QUERY_MAX_LENGTH) return reply(400, { error: { message: "That search is not valid." } });
  if ((dependencies.env ?? process.env)[GEOCODE_FIXTURE_ENV] === "1") return reply(200, { places: searchAlong((words) => fixtureSearch(words), query, line) });
  const index = dependencies.index?.() ?? null;
  if (index === null) return reply(503, { error: { message: "Nothing here can look along a ride." } });
  // Not sure of the words, the index leaves them to the ordinary search.
  return reply(200, { places: searchAlong((words, at) => { const { places, sure } = index.search(words, at); return sure ? places : []; }, query, line) });
}
