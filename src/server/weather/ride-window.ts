/**
 * `POST /api/weather/ride-window`: the best time in the next three days to ride
 * this exact route (see `application/weather/ride-window.ts`).
 *
 * The body is `{ line, durationSeconds, distanceMeters?, timeZone? }`, the same
 * line and duration `/api/weather/route` takes. The server samples the route,
 * reads the hourly forecast for each sample's cell through the shared weather
 * cache (the conditions card has usually just warmed it), and scores every
 * whole-hour departure. A cell the provider did not answer leaves its
 * departures unknown, never dry; with no forecast at all the answer says
 * `unknown`.
 */

import {
  bestRideWindows,
  type RideWindowAnswer,
  type RideWindowPoint,
} from "@/application/weather/ride-window";
import { ridingSpeedMph } from "@/application/weather/ride-feel";
import {
  evenDurationProfile,
  isKnownTimeZone,
  routeLineMeters,
  sampleRouteWeatherPoints,
} from "@/application/weather/route-weather";
import type { WeatherForecastPeriod } from "@/application/preparation/providers";
import type { Coordinate } from "@/domain/ride/types";

import { weatherCell, type WeatherCell } from "./cache";
import type { HourlyForecastSource } from "./forecast-source";
import {
  coordinate,
  forecastSource,
  MAX_ROUTE_WEATHER_LINE_POINTS,
  readBody,
  safeForecast,
} from "./route-weather";

/** Six samples, as the strip: enough to see the ride, few enough cells to stay cheap. */
const RIDE_WINDOW_SAMPLES = 6;
/** A ride longer than this is a trip, not a "best time to ride" question. */
const MAX_RIDE_WINDOW_SECONDS = 14 * 3600;

export interface RideWindowHandlerDeps {
  readonly source?: HourlyForecastSource;
  readonly now?: () => number;
}

export interface RideWindowResponse {
  readonly answer: RideWindowAnswer;
  /** The speed the felt temperature was taken at, so the words can name it. */
  readonly speedMph: number;
}

function invalid(message: string): Response {
  return Response.json({ error: { code: "validation", message } }, { status: 400, headers: { "cache-control": "no-store" } });
}

/**
 * The browser-test server runs on a recorded forecast (`OGV_WEATHER_FIXTURE`),
 * which says nothing about the next three days: it answers unknown, and a test
 * that wants the line pins its own answer.
 */
function fixtureMode(): boolean {
  return process.env["OGV_WEATHER_FIXTURE"] === "1";
}

export async function handleRideWindowRequest(request: Request, deps: RideWindowHandlerDeps = {}): Promise<Response> {
  if (fixtureMode() && deps.source === undefined) {
    const response: RideWindowResponse = { answer: { status: "none", reason: "unknown", candidates: [] }, speedMph: 40 };
    return Response.json(response, { headers: { "cache-control": "no-store" } });
  }
  const read = await readBody(request);
  if (!read.ok) return Response.json({ error: { code: "validation", message: read.message } }, { status: read.status, headers: { "cache-control": "no-store" } });
  const body = read.value;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return invalid("The body must be a JSON object.");
  const record = body as Record<string, unknown>;
  const rawLine = record["line"];
  if (!Array.isArray(rawLine) || rawLine.length < 2 || rawLine.length > MAX_ROUTE_WEATHER_LINE_POINTS) {
    return invalid(`line must be 2–${MAX_ROUTE_WEATHER_LINE_POINTS} points.`);
  }
  const line: Coordinate[] = [];
  for (const entry of rawLine) {
    const point = coordinate(entry);
    if (point === null) return invalid("Every line point needs a finite lon and lat.");
    line.push(point);
  }
  const durationSeconds = record["durationSeconds"];
  if (typeof durationSeconds !== "number" || !Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > MAX_RIDE_WINDOW_SECONDS) {
    return invalid("durationSeconds must be the route's measured duration (up to 14 hours).");
  }
  const rawZone = record["timeZone"];
  if (rawZone !== undefined && rawZone !== null && (typeof rawZone !== "string" || !isKnownTimeZone(rawZone))) {
    return invalid("timeZone must be an IANA time zone such as America/New_York.");
  }
  const timeZone = typeof rawZone === "string" ? rawZone : null;
  const lineMeters = routeLineMeters(line);
  const rawDistance = record["distanceMeters"];
  const distanceMeters = typeof rawDistance === "number" && Number.isFinite(rawDistance) && rawDistance > 0 ? rawDistance : lineMeters;
  const speedMph = ridingSpeedMph(distanceMeters, durationSeconds);
  if (speedMph === null) return invalid("line must be a route with a measurable length.");

  // Departure 0: each sample's ETA is then just its time into the ride.
  const sampled = sampleRouteWeatherPoints({ line, durationProfile: evenDurationProfile(lineMeters, durationSeconds), departureMs: 0, count: RIDE_WINDOW_SAMPLES });
  if (sampled.length === 0) return invalid("line must be a route with a measurable length.");
  const cells = new Map<string, WeatherCell>();
  for (const point of sampled) {
    const cell = weatherCell("forecast", point.coordinate.lat, point.coordinate.lon);
    if (!cells.has(cell.key)) cells.set(cell.key, cell);
  }
  const source = deps.source ?? forecastSource();
  const forecasts = new Map<string, readonly WeatherForecastPeriod[] | null>(await Promise.all(
    [...cells.entries()].map(async ([key, cell]) => [key, await safeForecast(source, cell, request.signal)] as const),
  ));
  const points: RideWindowPoint[] = sampled.map((point) => ({
    coordinate: point.coordinate,
    elapsedSeconds: point.elapsedSeconds ?? 0,
    periods: forecasts.get(weatherCell("forecast", point.coordinate.lat, point.coordinate.lon).key) ?? null,
  }));
  const answer = bestRideWindows({ line, durationSeconds, points, speedMph, nowMs: (deps.now ?? Date.now)() }, timeZone);
  const response: RideWindowResponse = { answer, speedMph };
  return Response.json(response, { headers: { "cache-control": "private, no-store" } });
}
