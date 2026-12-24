import type { Coordinate } from "@/domain/ride/types";

/** Farther than this from the point, the road there is not the one asked about. */
const ON_ROAD_METERS = 12;
const TIMEOUT_MS = 5_000;

interface Answer {
  readonly paths?: readonly {
    readonly snapped_waypoints?: { readonly coordinates?: readonly (readonly [number, number])[] };
    readonly details?: { readonly street_name?: readonly (readonly [number, number, string | null])[] };
  }[];
}

/** The name of the road the routing graph has at a point, or `null`: no road there, no name, or no answer. */
export async function roadNameAt(baseUrl: string, at: Coordinate, fetcher: typeof fetch = fetch): Promise<string | null> {
  // A short ride away from the point: its first road is the one under the point.
  const query = new URLSearchParams({ profile: "motorcycle_adventure", points_encoded: "false", instructions: "false", details: "street_name" });
  query.append("point", `${at.lat},${at.lon}`);
  query.append("point", `${at.lat + 0.0012},${at.lon + 0.0012}`);
  const response = await fetcher(`${baseUrl.replace(/\/+$/, "")}/route?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) return null;
  const path = ((await response.json()) as Answer).paths?.[0];
  const snapped = path?.snapped_waypoints?.coordinates?.[0];
  if (snapped === undefined) return null;
  const away = Math.hypot((snapped[0] - at.lon) * 111_320 * Math.cos((at.lat * Math.PI) / 180), (snapped[1] - at.lat) * 111_320);
  return away > ON_ROAD_METERS ? null : path?.details?.street_name?.[0]?.[2]?.trim() || null;
}
