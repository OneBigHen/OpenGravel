/** `POST /api/ride-ahead` with `{ points: [[lon, lat, inSeconds], …] }`: the sky, the cold road and the warnings on the way in the coming hour. Each part fails alone. */

import type { AheadPoint, AheadReport, SkySample, SkyWarning } from "@/application/ride-ahead/sky";
import type { WeatherAlert } from "@/application/preparation/providers";
import { parseNwsAlerts } from "@/infrastructure/weather/nws";
import { OPEN_METEO_FORECAST_URL } from "@/server/weather/recent-rain";
import { coldRoadNear } from "./roads";

const MAX_POINTS = 8;
const MAX_SECONDS = 2 * 3600;
const MAX_BODY = 2_000;
const TIMEOUT_MS = 7_000;
const QUARTER = 900;
/** What a rider gets off the road for. Boat, heat and watch-level notices stay in the planner. */
const RIDER_WARNINGS = /^(tornado|severe thunderstorm|flash flood|snow squall|ice storm|winter storm|blizzard|high wind|dust storm|extreme wind) warning$/i;

export interface AheadDeps { readonly fetch: typeof fetch; readonly now: () => number }

function pointsOf(text: string): readonly AheadPoint[] | null {
  try {
    const raw = (JSON.parse(text) as { readonly points?: unknown } | null)?.points;
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_POINTS) return null;
    const points = raw.map((point: unknown) => {
      const [lon, lat, inSeconds] = Array.isArray(point) ? point as readonly unknown[] : [];
      return typeof lon === "number" && typeof lat === "number" && typeof inSeconds === "number" && Math.abs(lon) <= 180 && Math.abs(lat) <= 85 && inSeconds >= 0 && inSeconds <= MAX_SECONDS
        // About a kilometre: enough for the sky, and not where the rider is.
        ? { lon: Math.round(lon * 100) / 100, lat: Math.round(lat * 100) / 100, inSeconds } : null;
    });
    return points.every((point) => point !== null) ? points : null;
  } catch {
    return null;
  }
}

async function skyAt(points: readonly AheadPoint[], deps: AheadDeps, signal: AbortSignal): Promise<readonly SkySample[]> {
  const query = new URLSearchParams({
    latitude: points.map(({ lat }) => lat).join(","), longitude: points.map(({ lon }) => lon).join(","),
    minutely_15: "precipitation,snowfall,wind_gusts_10m,temperature_2m,weather_code,cloud_cover_low,cloud_cover_mid,cloud_cover_high", past_minutely_15: "1", forecast_minutely_15: "10",
    temperature_unit: "fahrenheit", wind_speed_unit: "mph", timeformat: "unixtime",
  });
  const response = await deps.fetch(`${OPEN_METEO_FORECAST_URL}?${query}`, { signal, headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`forecast answered ${response.status}`);
  const body = await response.json() as unknown;
  const places = Array.isArray(body) ? body as readonly unknown[] : [body];
  if (places.length !== points.length) throw new Error("forecast answered for other places");
  const nowSeconds = deps.now() / 1000;
  return points.map(({ inSeconds }, nth) => {
    const series = ((places[nth] as { readonly minutely_15?: unknown } | null)?.minutely_15 ?? {}) as Readonly<Record<string, unknown>>;
    const times = Array.isArray(series["time"]) ? series["time"] as readonly unknown[] : [];
    // Each number is about the quarter hour before its time.
    const slot = times.findIndex((time) => typeof time === "number" && time >= nowSeconds + inSeconds && time < nowSeconds + inSeconds + QUARTER);
    const read = (name: string): number | null => { const value = slot < 0 || !Array.isArray(series[name]) ? null : (series[name] as readonly unknown[])[slot]; return typeof value === "number" && Number.isFinite(value) ? value : null; };
    // The sun shines through thin high cloud, so that counts for half.
    const [low, mid, high] = [read("cloud_cover_low"), read("cloud_cover_mid"), read("cloud_cover_high")];
    const cloudPct = low === null || mid === null || high === null ? null : Math.round(Math.max(low, mid, high / 2));
    return { inSeconds, cloudPct, tempF: read("temperature_2m"), rainMm: read("precipitation"), snow: (read("snowfall") ?? 0) > 0, thunder: (read("weather_code") ?? 0) >= 95, gustMph: read("wind_gusts_10m") };
  });
}

/** The first place an alert names, short enough for the line: "Northern Virginia Blue Ridge" → "N. Virginia Blue Ridge". */
function placeOf(area: string): { readonly place?: string } {
  const place = (area.split(";")[0] ?? "").trim().replace(/^(North|South|East|West)ern\b/, (word) => `${word[0]!}.`);
  return place === "" || place.length > 34 ? {} : { place };
}

/** Asked for where the rider is, in half an hour and in an hour. */
async function warningsAt(points: readonly AheadPoint[], deps: AheadDeps, signal: AbortSignal): Promise<readonly SkyWarning[]> {
  const asked = [...new Map([points[0]!, points[Math.floor(points.length / 2)]!, points.at(-1)!].reverse().map((point) => [`${point.lat},${point.lon}`, point])).values()].reverse();
  const lists = await Promise.all(asked.map(async ({ lat, lon, inSeconds }) => {
    const response = await deps.fetch(`https://api.weather.gov/alerts/active?point=${lat},${lon}`, { signal, headers: { accept: "application/geo+json", "user-agent": "OpenGravel route planner" } });
    if (!response.ok) throw new Error(`warnings answered ${response.status}`);
    const there = deps.now() + inSeconds * 1000;
    const applies = ({ event, onset, ends }: WeatherAlert): boolean => RIDER_WARNINGS.test(event) && (ends === null || Date.parse(ends) > there) && (onset === null || Date.parse(onset) <= there + 1_800_000);
    return parseNwsAlerts(await response.json()).filter(applies).map(({ event, area }) => ({ event, inSeconds, ...placeOf(area) }));
  }));
  return lists.flat().sort((a, b) => a.inSeconds - b.inSeconds);
}

export async function handleRideAhead(request: Request, deps: AheadDeps = { fetch: (...args) => fetch(...args), now: Date.now }): Promise<Response> {
  const headers = { "cache-control": "private, no-store" };
  const text = await request.text().catch(() => "");
  const points = text.length > MAX_BODY ? null : pointsOf(text);
  if (points === null) return Response.json({ error: { code: "validation", message: `points must be 1 to ${MAX_POINTS} [lon, lat, inSeconds].` } }, { status: 400, headers });
  // The browser tests' own server has no weather of its own: nothing answered.
  if (process.env.OGV_WEATHER_FIXTURE === "1") return Response.json({ askedAtMs: deps.now(), sky: null, road: null, warnings: null } satisfies AheadReport, { headers });
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const [sky, road, warnings] = await Promise.all([skyAt(points, deps, signal), coldRoadNear(points, deps, signal), warningsAt(points, deps, signal)].map((part) => part.catch(() => null))) as [AheadReport["sky"], AheadReport["road"], AheadReport["warnings"]];
  return Response.json({ askedAtMs: deps.now(), sky, road, warnings } satisfies AheadReport, { headers });
}
