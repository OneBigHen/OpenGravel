/**
 * `POST /api/weather/recent-rain`: how much rain already fell on the route's
 * dirt (see `src/application/weather/dirt-after-rain.ts` for the verdict).
 *
 * Body: `{ "points": [{ "lon": -77.8, "lat": 40.9 }, …] }`, at most
 * {@link MAX_RECENT_RAIN_POINTS}. Answer: `{ "readings": [{ "inches48h": 0.8,
 * "hoursSinceRain": 3 }, …] }`, one per point and in the same order.
 *
 * Open-Meteo (free, no key) measures the last 48 hours; every point shares one
 * upstream call and each forecast cell is cached for half an hour. The provider
 * is optional: a point it cannot answer reads `null`, never dry.
 */

import type { DirtRainReading } from "@/application/weather/dirt-after-rain";
import type { Coordinate } from "@/domain/ride/types";
import { readWeatherCache, weatherCell, writeWeatherCache, type WeatherCell } from "./cache";

export const MAX_RECENT_RAIN_POINTS = 6;
export const RECENT_RAIN_CACHE_TTL_MS = 30 * 60 * 1000;
export const OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const UPSTREAM_TIMEOUT_MS = 8_000;
const MAX_BODY_BYTES = 16 * 1024;
const TRACE_INCHES = 0.02;

export interface RecentRainDeps {
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

const UNKNOWN: DirtRainReading = { inches48h: null, hoursSinceRain: null };

function finitePoint(value: unknown): Coordinate | null {
  if (typeof value !== "object" || value === null) return null;
  const { lon, lat } = value as Record<string, unknown>;
  if (typeof lon !== "number" || typeof lat !== "number" || !Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  if (Math.abs(lon) > 180 || Math.abs(lat) > 90) return null;
  return { lon, lat };
}

function bad(message: string, status = 400): Response {
  return Response.json({ error: { code: "validation", message } }, { status, headers: { "cache-control": "no-store" } });
}

/** One location's hourly series → the reading, measured up to `nowSeconds`. */
export function readingFromHourly(hourly: unknown, nowSeconds: number): DirtRainReading {
  if (typeof hourly !== "object" || hourly === null) return UNKNOWN;
  const { time, precipitation } = hourly as Record<string, unknown>;
  if (!Array.isArray(time) || !Array.isArray(precipitation) || time.length !== precipitation.length) return UNKNOWN;
  let total = 0, measured = 0, lastWet: number | null = null;
  for (let index = 0; index < time.length; index += 1) {
    const at = time[index], amount = precipitation[index];
    if (typeof at !== "number" || at > nowSeconds || at < nowSeconds - 48 * 3600) continue;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) continue;
    total += amount;
    measured += 1;
    if (amount >= TRACE_INCHES) lastWet = lastWet === null ? at : Math.max(lastWet, at);
  }
  // Fewer than a day and a half of hours is not a 48-hour reading.
  if (measured < 36) return UNKNOWN;
  return {
    inches48h: Math.round(total * 100) / 100,
    // An hour's amount is the sum of the hour before its label, so the rain ended at or before it.
    hoursSinceRain: lastWet === null ? null : Math.max(0, Math.floor((nowSeconds - lastWet) / 3600)),
  };
}

async function fetchCells(cells: readonly WeatherCell[], deps: Required<RecentRainDeps>): Promise<(DirtRainReading | null)[]> {
  const url = new URL(OPEN_METEO_FORECAST_URL);
  url.searchParams.set("latitude", cells.map((cell) => cell.lat.toFixed(2)).join(","));
  url.searchParams.set("longitude", cells.map((cell) => cell.lon.toFixed(2)).join(","));
  url.searchParams.set("hourly", "precipitation");
  url.searchParams.set("past_hours", "48");
  url.searchParams.set("forecast_hours", "1");
  url.searchParams.set("precipitation_unit", "inch");
  url.searchParams.set("timeformat", "unixtime");
  try {
    const response = await deps.fetch(url, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS), headers: { accept: "application/json" } });
    if (!response.ok) return cells.map(() => null);
    const body: unknown = await response.json();
    const locations = Array.isArray(body) ? body : [body];
    if (locations.length !== cells.length) return cells.map(() => null);
    const nowSeconds = Math.floor(deps.now() / 1000);
    return locations.map((location) => {
      const reading = readingFromHourly((location as Record<string, unknown> | null)?.["hourly"], nowSeconds);
      return reading.inches48h === null ? null : reading;
    });
  } catch {
    return cells.map(() => null);
  }
}

export async function handleRecentRainRequest(request: Request, deps: RecentRainDeps = {}): Promise<Response> {
  const resolved: Required<RecentRainDeps> = { fetch: deps.fetch ?? fetch, now: deps.now ?? Date.now };
  const declared = request.headers.get("content-length");
  if (declared !== null && !(Number(declared) <= MAX_BODY_BYTES)) return bad("The body is too large.", 413);
  let value: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return bad("The body is too large.", 413);
    value = JSON.parse(text) as unknown;
  } catch {
    return bad("The body must be JSON.");
  }
  const raw = typeof value === "object" && value !== null ? (value as Record<string, unknown>)["points"] : undefined;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_RECENT_RAIN_POINTS) {
    return bad(`points must be 1–${MAX_RECENT_RAIN_POINTS} places.`);
  }
  const points: Coordinate[] = [];
  for (const entry of raw) {
    const point = finitePoint(entry);
    if (point === null) return bad("Every point needs a finite lon and lat.");
    points.push(point);
  }

  const now = resolved.now();
  const cells = points.map((point) => weatherCell("rain", point.lat, point.lon));
  const known = new Map<string, DirtRainReading | null>();
  for (const cell of cells) {
    const cached = readWeatherCache<DirtRainReading>(cell, now);
    if (cached !== null) known.set(cell.key, cached);
  }
  const missing = [...new Map(cells.filter((cell) => !known.has(cell.key)).map((cell) => [cell.key, cell])).values()];
  if (missing.length > 0) {
    const fetched = await fetchCells(missing, resolved);
    missing.forEach((cell, index) => {
      const reading = fetched[index] ?? null;
      known.set(cell.key, reading);
      // An outage is never cached: the next ask tries again.
      if (reading !== null) writeWeatherCache(cell, reading, RECENT_RAIN_CACHE_TTL_MS, now);
    });
  }
  const readings = cells.map((cell) => known.get(cell.key) ?? UNKNOWN);
  return Response.json({ readings }, { headers: { "cache-control": "no-store" } });
}
