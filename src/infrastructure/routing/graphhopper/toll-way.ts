/**
 * What staying off toll roads costs a trip. Rides avoid tolls unless the rider
 * says otherwise, and one small bridge can be worth 50 miles: Newton, NJ to
 * Milford, PA is 21 miles over the toll bridge and 71 without it (2026-12-24).
 */

import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

import { isTollForBikes } from "./road-details";

export interface TollWay {
  /** The toll road or bridge the quickest way takes, or `null` when the map gives it no name. */
  readonly road: string | null;
  /** How much longer the quickest way without tolls is. */
  readonly extraMeters: number;
  readonly extraSeconds: number;
}

/** Below either of these a toll is not worth a word. */
const WORTH_METERS = 8_000;
const WORTH_SECONDS = 600;
const TIMEOUT_MS = 12_000;

type Detail = readonly (readonly [number, number, unknown])[];
interface Path {
  readonly distance: number;
  readonly time: number;
  readonly points?: { readonly coordinates?: readonly (readonly [number, number])[] };
  readonly details?: { readonly toll?: Detail; readonly street_name?: Detail; readonly street_ref?: Detail };
}

/** The named road with the most toll metres: a bridge's approach ramps do not name it. */
function tollRoadOf({ points, details }: Path): string | null {
  const line = (points?.coordinates ?? []).map(([lon, lat]) => ({ lon, lat }));
  const meters = new Map<string, number>();
  for (const [from, to, value] of details?.toll ?? []) {
    if (!isTollForBikes(value)) continue;
    for (const names of [details?.street_name, details?.street_ref]) {
      let named = false;
      for (const [start, end, name] of names ?? []) {
        if (typeof name !== "string" || name.trim() === "" || start >= to || end <= from) continue;
        named = true;
        let length = 0;
        for (let at = Math.max(from, start); at < Math.min(to, end); at += 1) length += haversine(line[at]!, line[at + 1]!);
        meters.set(name.trim(), (meters.get(name.trim()) ?? 0) + length);
      }
      // A route number stands in only where the road has no name.
      if (named) break;
    }
  }
  return [...meters].sort((left, right) => right[1] - left[1])[0]?.[0] ?? null;
}

/** `null` when tolls make no real difference to this trip, or the router could not say. */
export async function tollWay(baseUrl: string, points: readonly Coordinate[], signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<TollWay | null> {
  const ask = async (body: Readonly<Record<string, unknown>>): Promise<Path | null> => {
    const response = await fetcher(`${baseUrl.replace(/\/+$/, "")}/route`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ profile: "motorcycle_fastest", points: points.map(({ lon, lat }) => [lon, lat]), points_encoded: false, instructions: false, ...body }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
    return response.ok ? ((await response.json()) as { readonly paths?: readonly Path[] }).paths?.[0] ?? null : null;
  };
  const quickest = await ask({ details: ["toll", "street_name", "street_ref"] });
  if (quickest === null || !(quickest.details?.toll ?? []).some(([, , value]) => isTollForBikes(value))) return null;
  const free = await ask({ custom_model: { priority: [{ if: "toll == ALL", multiply_by: "0" }] } });
  if (free === null) return null;
  const extraMeters = free.distance - quickest.distance;
  const extraSeconds = (free.time - quickest.time) / 1000;
  return extraMeters < WORTH_METERS || extraSeconds < WORTH_SECONDS ? null
    : { road: tollRoadOf(quickest), extraMeters: Math.round(extraMeters), extraSeconds: Math.round(extraSeconds) };
}
