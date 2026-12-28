/**
 * How cold the road itself is: roadside weather stations with a thermometer in
 * the pavement, collected from the states by the Iowa Environmental Mesonet
 * (free, no key). Pennsylvania's own words for the road ("Ice") are seen on
 * roads at 40°F, so only its temperature is used, and "dry" where a station
 * says so.
 */

import { haversine } from "@/domain/geometry/analysis";
import type { AheadPoint, ColdRoad } from "@/application/ride-ahead/sky";

const MESONET = "https://mesonet.agron.iastate.edu";
const KEEP_MS = 10 * 60_000;
const FRESH_MS = 90 * 60_000;
const NEAR_METERS = 16_000;
const MAX_BYTES = 3_000_000;
/** A pavement reading this far from the air beside it is a broken sensor. */
const ODD_F = 25;

/** States whose stations measured pavement when this was written, with the box around each. */
export const NETWORKS: readonly (readonly [id: string, west: number, south: number, east: number, north: number])[] = [
  ["PA", -80.6, 39.6, -74.6, 42.4], ["MD", -79.6, 37.8, -75.0, 39.8], ["OH", -84.9, 38.3, -80.4, 42.1],
  ["NY", -79.9, 40.4, -71.8, 45.1], ["DE", -75.9, 38.4, -75.0, 39.9], ["CO", -109.1, 36.9, -102.0, 41.1], ["MN", -97.3, 43.4, -89.4, 49.4],
];

interface Station { readonly lat: number; readonly lon: number; readonly name: string; readonly tempF: number; readonly dry: boolean; readonly atMs: number }
const kept = new Map<string, { readonly atMs: number; readonly stations: Promise<readonly Station[]> }>();
export function clearRoadCache(): void { kept.clear(); }

const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

function stationOf(value: unknown): readonly Station[] {
  const row = (typeof value === "object" && value !== null ? value : {}) as Readonly<Record<string, unknown>>;
  const [lat, lon, tempF, airF] = [number(row["lat"]), number(row["lon"]), number(row["tsf0"]), number(row["tmpf"])];
  const atMs = Date.parse(String(row["utc_valid"]));
  if (lat === null || lon === null || tempF === null || !Number.isFinite(atMs) || (airF !== null && Math.abs(airF - tempF) > ODD_F)) return [];
  return [{ lat, lon, tempF, atMs, name: String(row["name"] ?? ""), dry: row["scond0"] === "Dry" }];
}

async function load(id: string, deps: { readonly fetch: typeof fetch }, signal: AbortSignal): Promise<readonly Station[]> {
  const response = await deps.fetch(`${MESONET}/api/1/currents.json?network=${id}_RWIS`, { signal, headers: { accept: "application/json", "user-agent": "OpenGravel route planner (road temperature)" } });
  if (!response.ok) throw new Error(`Mesonet answered ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new Error("Mesonet answered too much");
  const rows = (JSON.parse(text) as { readonly data?: unknown } | null)?.data;
  if (!Array.isArray(rows)) throw new Error("Mesonet answered in another shape");
  return rows.flatMap(stationOf);
}

/** The coldest measured road near the way ahead; `null` when no station is near. */
export async function coldRoadNear(points: readonly AheadPoint[], deps: { readonly fetch: typeof fetch; readonly now: () => number }, signal: AbortSignal): Promise<ColdRoad | null> {
  const now = deps.now();
  const wanted = NETWORKS.filter(([, west, south, east, north]) => points.some(({ lat, lon }) => lon >= west && lon <= east && lat >= south && lat <= north));
  const answers = await Promise.allSettled(wanted.map(([id]) => {
    const had = kept.get(id);
    if (had !== undefined && now - had.atMs < KEEP_MS) return had.stations;
    const stations = load(id, deps, signal);
    kept.set(id, { atMs: now, stations });
    stations.catch(() => { if (kept.get(id)?.stations === stations) kept.delete(id); });
    return stations;
  }));
  const near = answers.flatMap((answer) => (answer.status === "fulfilled" ? answer.value : [])).filter(({ atMs }) => now - atMs < FRESH_MS).flatMap((station) => {
    const at = points.find((point) => haversine(point, station) < NEAR_METERS);
    return at === undefined ? [] : [{ inSeconds: at.inSeconds, tempF: station.tempF, dry: station.dry, name: station.name }];
  });
  // A wet cold road matters more than a colder dry one.
  return near.sort((a, b) => Number(a.dry) - Number(b.dry) || a.tempF - b.tempF)[0] ?? null;
}
