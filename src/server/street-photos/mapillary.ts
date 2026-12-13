/**
 * Street photos for a place card (MAP-EXPERIENCE-NEXT §16): the few nearest
 * Mapillary images around a coordinate, so a rider sees the road or the
 * pull-off before riding to it.
 *
 * The token (`MAPILLARY_ACCESS_TOKEN`, a client token) stays on the server: the
 * browser asks `/api/street-photos` and gets thumbnail URLs only. Without a
 * token, or when Mapillary fails or has nothing near, the answer is
 * `{ available: false }` or an empty list and the card shows no strip.
 */

import type { StreetPhoto, StreetPhotosAnswer } from "@/application/street-photos/types";

export type { StreetPhoto, StreetPhotosAnswer };

/**
 * Half the search box's side, in degrees. Mapillary does not sort by distance,
 * so a wide box on a well-photographed road can return 100 frames from one
 * drive at its edge: look tight first (about 55 m), widen (about 220 m) only
 * when nothing is that close.
 */
export const STREET_PHOTO_NEAR_DEG = 0.0005;
export const STREET_PHOTO_RADIUS_DEG = 0.002;
export const STREET_PHOTO_LIMIT = 4;
/**
 * Every photo in the tight box is close, so a few dozen are plenty, and a dense
 * city block answers 200 only after 5-6 s. The wide box runs only where the
 * tight one is empty, i.e. sparse roads, where a bigger page stays fast.
 */
const NEAR_FETCH_LIMIT = 40;
const WIDE_FETCH_LIMIT = 200;
/** Per request: the wide look gets its own time, not what the tight one left. */
const TIMEOUT_MS = 8_000;
/** Thumbnails are signed CDN links: keep answers well inside their life. */
const CACHE_TTL_MS = 6 * 60 * 60 * 1_000;
/** A refusal or outage is remembered briefly, so every card open does not retry it. */
const FAILURE_TTL_MS = 60 * 1_000;
const CACHE_MAX = 500;
const GRAPH_URL = "https://graph.mapillary.com/images";

const cache = new Map<string, { readonly at: number; readonly ttl: number; readonly answer: StreetPhotosAnswer }>();

/** Test hook: forget cached answers. */
export function clearStreetPhotoCache(): void {
  cache.clear();
}

function metresBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.sqrt(x * x + y * y) * 6_371_000;
}

interface RawImage {
  readonly id?: unknown;
  readonly thumb_1024_url?: unknown;
  readonly captured_at?: unknown;
  readonly computed_geometry?: { readonly coordinates?: unknown };
  readonly geometry?: { readonly coordinates?: unknown };
}

function pointOf(image: RawImage): { lat: number; lon: number } | null {
  const coordinates = image.computed_geometry?.coordinates ?? image.geometry?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null;
  const [lon, lat] = coordinates as unknown[];
  return typeof lon === "number" && typeof lat === "number" && Number.isFinite(lon) && Number.isFinite(lat) ? { lat, lon } : null;
}

/** Mapillary's `data` list → the nearest usable photos, one per spot. */
export function nearestStreetPhotos(raw: unknown, at: { lat: number; lon: number }): readonly StreetPhoto[] {
  const data = (raw as { readonly data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return [];
  const photos: StreetPhoto[] = [];
  for (const image of data as RawImage[]) {
    const point = pointOf(image);
    const id = typeof image.id === "string" || typeof image.id === "number" ? String(image.id) : null;
    const thumb = typeof image.thumb_1024_url === "string" && image.thumb_1024_url.startsWith("https://") ? image.thumb_1024_url : null;
    if (point === null || id === null || !/^\d+$/.test(id) || thumb === null) continue;
    const when = typeof image.captured_at === "number" || typeof image.captured_at === "string" ? new Date(image.captured_at) : null;
    // An out-of-range date must not throw away the whole answer.
    const captured = when !== null && Number.isFinite(when.getTime()) ? when.toISOString() : null;
    photos.push({
      id,
      thumbUrl: thumb,
      capturedAt: captured,
      lat: point.lat,
      lon: point.lon,
      distanceMeters: Math.round(metresBetween(at, point)),
      viewerUrl: `https://www.mapillary.com/app/?pKey=${id}&focus=photo`,
    });
  }
  photos.sort((a, b) => a.distanceMeters - b.distanceMeters);
  // Photos a few metres apart are the same view from one drive: keep one.
  const spread: StreetPhoto[] = [];
  for (const photo of photos) {
    if (spread.some((kept) => metresBetween(kept, photo) < 15)) continue;
    spread.push(photo);
    if (spread.length === STREET_PHOTO_LIMIT) break;
  }
  return spread;
}

function parseCoordinate(value: string | null, limit: number): number | null {
  if (value === null || value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && Math.abs(number) <= limit ? number : null;
}

function json(body: StreetPhotosAnswer | { readonly error: string }, status: number, maxAge: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": maxAge > 0 ? `public, max-age=${maxAge}` : "no-store",
    },
  });
}

export async function handleStreetPhotosRequest(
  request: Request,
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<Response> {
  const url = new URL(request.url);
  const lat = parseCoordinate(url.searchParams.get("lat"), 90);
  const lon = parseCoordinate(url.searchParams.get("lon"), 180);
  if (lat === null || lon === null) return json({ error: "lat and lon are required" }, 400, 0);
  const token = env.MAPILLARY_ACCESS_TOKEN?.trim() ?? "";
  // Short: once the token is set, street photos appear within a minute.
  if (token === "") return json({ available: false, photos: [] }, 200, 60);

  // ~11 m buckets: two cards for the same place share one Mapillary call.
  const at = { lat: Math.round(lat * 1e4) / 1e4, lon: Math.round(lon * 1e4) / 1e4 };
  const key = `${at.lat},${at.lon}`;
  const hit = cache.get(key);
  if (hit !== undefined && now() - hit.at < hit.ttl) return json(hit.answer, 200, hit.answer.available ? 1800 : 0);

  const remember = (answer: StreetPhotosAnswer, ttl: number): void => {
    cache.delete(key);
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(key, { at: now(), ttl, answer });
  };
  const search = async (radius: number, limit: number): Promise<readonly StreetPhoto[] | null> => {
    const query = new URLSearchParams({
      fields: "id,thumb_1024_url,captured_at,computed_geometry,geometry",
      bbox: [at.lon - radius, at.lat - radius, at.lon + radius, at.lat + radius].map((value) => value.toFixed(5)).join(","),
      limit: String(limit),
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetchImpl(`${GRAPH_URL}?${query.toString()}`, {
        headers: { authorization: `OAuth ${token}`, accept: "application/json" },
        signal: controller.signal,
      });
      return response.ok ? nearestStreetPhotos(await response.json(), at) : null;
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    let photos = await search(STREET_PHOTO_NEAR_DEG, NEAR_FETCH_LIMIT);
    if (photos !== null && photos.length === 0) photos = await search(STREET_PHOTO_RADIUS_DEG, WIDE_FETCH_LIMIT);
    // A refused or broken answer is "no photos right now", never an error page.
    if (photos === null) {
      const off: StreetPhotosAnswer = { available: false, photos: [] };
      remember(off, FAILURE_TTL_MS);
      return json(off, 200, 0);
    }
    const answer: StreetPhotosAnswer = { available: true, photos };
    remember(answer, CACHE_TTL_MS);
    return json(answer, 200, 1800);
  } catch {
    const off: StreetPhotosAnswer = { available: false, photos: [] };
    remember(off, FAILURE_TTL_MS);
    return json(off, 200, 0);
  }
}
