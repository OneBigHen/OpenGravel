/**
 * USGS stream gauges with how high each runs for the date: today's flow beside
 * every year's flow on this day. Free, no key. A gauge that has stopped
 * reporting, or has too few years to compare with, is left out.
 */

import { haversine } from "@/domain/geometry/analysis";
import type { RiverLevel } from "@/application/water/crossings";
import type { Coordinate } from "@/domain/ride/types";

const USGS_WATER = "https://api.waterdata.usgs.gov";
const FRESH_MS = 24 * 3_600_000;
const MAX_BYTES = 4_000_000;
/** Gauges asked about in one request: the address must stay a sane length. */
const BATCH = 50;
/** What is usual on a date changes once a year; the day is part of the key. */
const usualKept = new Map<string, Usual | null>();
const MAX_KEPT = 20_000;

export type { RiverLevel };
export const LEVEL_WORDS: Readonly<Record<RiverLevel, string>> = {
  "very-high": "Very high for the time of year", high: "High for the time of year", normal: "Normal for the time of year",
  low: "Low for the time of year", "very-low": "Very low for the time of year",
};

export interface RiverGauge { readonly id: string; readonly name: string; readonly level: RiverLevel; readonly coordinate: Coordinate; readonly at: number }
interface Usual { readonly name: string; readonly percentiles: readonly (readonly [percent: number, flow: number])[] }
export interface RiverBox { readonly west: number; readonly south: number; readonly east: number; readonly north: number }

type Fields = Readonly<Record<string, unknown>>;
const fields = (value: unknown): Fields => (typeof value === "object" && value !== null ? value as Fields : {});
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const number = (value: unknown): number | null => {
  const read = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(read) ? read : null;
};

async function features(path: string, deps: { readonly fetch: typeof fetch }, signal: AbortSignal): Promise<readonly Fields[]> {
  const response = await deps.fetch(`${USGS_WATER}${path}`, { signal, headers: { accept: "application/json", "user-agent": "OpenGravel route planner (river levels)" } });
  if (!response.ok) throw new Error(`USGS answered ${response.status}`);
  const body = await response.text();
  if (body.length > MAX_BYTES) throw new Error("USGS answered too much");
  const found = fields(JSON.parse(body))["features"];
  if (!Array.isArray(found)) throw new Error("USGS answered in another shape");
  return found.map(fields);
}

/** Where today's flow stands among every year's on this date. */
export function flowLevel(flow: number, percentiles: Usual["percentiles"]): RiverLevel | null {
  const at = (wanted: number): number | undefined => percentiles.find(([percent]) => percent === wanted)?.[1];
  const [p10, p25, p75, p90] = [at(10), at(25), at(75), at(90)];
  if (p10 === undefined || p25 === undefined || p75 === undefined || p90 === undefined) return null;
  // A creek that is usually dry on this date is not "very high" for being dry.
  if (p10 === p90) return flow > p90 ? "very-high" : "normal";
  return flow >= p90 ? "very-high" : flow > p75 ? "high" : flow <= p10 ? "very-low" : flow < p25 ? "low" : "normal";
}

/** "SOUTH BRANCH POTOMAC RIVER AT FRANKLIN, WV" as a sign would write it. */
export function riverName(name: string): string {
  const bare = name.replace(/,?\s+[A-Z]{2}$/, "");
  return bare !== bare.toUpperCase() ? bare : bare.toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase()).replace(/ (At|Near|Above|Below|Of|The|Nr|Bl|Ab)\b/g, (word) => word.toLowerCase());
}

async function usualFor(ids: readonly string[], day: string, deps: { readonly fetch: typeof fetch }, signal: AbortSignal): Promise<void> {
  const missing = ids.filter((id) => !usualKept.has(`${day}:${id}`));
  const batches = Array.from({ length: Math.ceil(missing.length / BATCH) }, (_, nth) => missing.slice(nth * BATCH, (nth + 1) * BATCH));
  await Promise.all(batches.map(async (batch) => {
    const query = new URLSearchParams({ parameter_code: "00060", start_date: day, end_date: day, computation_type: "percentile" });
    for (const id of batch) query.append("monitoring_location_id", id);
    const found = new Map((await features(`/statistics/v0/observationNormals?${query}`, deps, signal)).map((feature) => {
      const said = fields(feature["properties"]);
      const row = list(fields(list(said["data"])[0])["values"]).map(fields).find((entry) => entry["computation"] === "percentile") ?? {};
      const values = list(row["values"]).map(number);
      const percentiles = list(row["percentiles"]).map(number).flatMap((percent, nth): (readonly [number, number])[] => { const flow = values[nth]; return percent === null || flow == null ? [] : [[percent, flow]]; });
      return [text(said["monitoring_location_id"]), { name: text(said["monitoring_location_name"]), percentiles }] as const;
    }));
    for (const id of batch) {
      usualKept.set(`${day}:${id}`, found.get(id) ?? null);
      if (usualKept.size > MAX_KEPT) usualKept.delete(usualKept.keys().next().value!);
    }
  }));
}

export function clearRiverCache(): void { usualKept.clear(); }

export async function riverGauges(box: RiverBox, want: { readonly near: Coordinate; readonly most: number }, deps: { readonly fetch: typeof fetch; readonly now: () => number }, signal: AbortSignal): Promise<readonly RiverGauge[]> {
  const now = deps.now();
  const query = new URLSearchParams({ f: "json", bbox: [box.west, box.south, box.east, box.north].map((edge) => edge.toFixed(4)).join(","), site_type_code: "ST", parameter_code: "00060", limit: "500" });
  const seen = new Map((await features(`/ogcapi/v0/collections/latest-continuous/items?${query}`, deps, signal)).flatMap((feature) => {
    const said = fields(feature["properties"]);
    const [lon, lat] = list(fields(feature["geometry"])["coordinates"]).map(number);
    const flow = number(said["value"]), id = text(said["monitoring_location_id"]), at = Date.parse(text(said["time"]));
    return lon == null || lat == null || flow === null || !/^USGS-\d+$/.test(id) || !(now - at < FRESH_MS) ? [] : [[id, { id, flow, at, coordinate: { lon, lat } }] as const];
  }));
  const nearest = [...seen.values()].sort((a, b) => haversine(want.near, a.coordinate) - haversine(want.near, b.coordinate)).slice(0, want.most);
  if (nearest.length === 0) return [];
  const day = new Date(now).toISOString().slice(5, 10);
  await usualFor(nearest.map(({ id }) => id), day, deps, signal);
  return nearest.flatMap(({ id, flow, at, coordinate }) => {
    const usual = usualKept.get(`${day}:${id}`);
    const level = usual == null ? null : flowLevel(flow, usual.percentiles);
    return usual == null || level === null || usual.name === "" ? [] : [{ id, name: riverName(usual.name), level, coordinate, at }];
  });
}
