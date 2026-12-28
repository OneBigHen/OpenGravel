import type { Coordinate } from "@/domain/ride/types";

import { isWaterCrossings, type WaterCrossings } from "./crossings";

/** The crossings on a line; `null` when nobody answered. */
export async function fetchWaterCrossings(line: readonly Coordinate[], fetchImpl: typeof fetch, signal: AbortSignal): Promise<WaterCrossings | null> {
  try {
    const response = await fetchImpl("/api/water-crossings", { method: "POST", headers: { "content-type": "application/json" }, signal, body: JSON.stringify({ line: line.map(({ lon, lat }) => [lon, lat]) }) });
    const water: unknown = response.ok ? await response.json() : null;
    return isWaterCrossings(water) ? water : null;
  } catch {
    return null;
  }
}
