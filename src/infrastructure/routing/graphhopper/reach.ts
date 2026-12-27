/**
 * Whether the places a loop is about to be sent through can be ridden to in a
 * small search. With tolls avoided, the far bank of the Hudson is a 3 to 6 hour
 * ride from Kingston, NY: a loop aimed there came back at 4 to 6 hours for 2
 * asked, and every try cost the router seconds (2026-12-27).
 *
 * The answer is in the size of the search, not in a time: around ten towns a
 * place 15 to 30 km off was found within 125 junctions per square km of its
 * distance squared, or, across the water, not at all.
 */

import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

const NODES_PER_SQUARE_KM = 150;
const LEAST_NODES = 10_000;
/** A router too busy to say is no reason to turn a way down. */
const TIMEOUT_MS = 1_500;
const CUT_OFF = /maximum nodes exceeded|connection between locations not found|cannot find point 1/i;

export async function reachesPlace(
  baseUrl: string,
  origin: Coordinate,
  place: Coordinate,
  avoidTolls: boolean,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const km = haversine(origin, place) / 1_000;
  try {
    const response = await fetcher(`${baseUrl.replace(/\/+$/, "")}/route`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        profile: "motorcycle_fastest", points: [[origin.lon, origin.lat], [place.lon, place.lat]],
        instructions: false, calc_points: false, "ch.disable": true,
        max_visited_nodes: Math.max(LEAST_NODES, Math.round(NODES_PER_SQUARE_KM * km * km)),
        ...(avoidTolls ? { custom_model: { priority: [{ if: "toll == ALL", multiply_by: "0" }] } } : {}),
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
    if (response.ok) return true;
    const { message } = (await response.json()) as { readonly message?: string };
    return !CUT_OFF.test(message ?? "");
  } catch {
    return true;
  }
}
