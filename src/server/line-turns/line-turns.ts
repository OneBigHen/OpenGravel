/**
 * Asks the router which turns a stored line makes (`/api/line-turns`).
 *
 * The engine's own map matching does the work; `turnsAlongLine` decides what may
 * be shown. Anything short of a good match is `null`: the ride still starts and
 * follows its line, as it always did, with no invented turn.
 */

import { createHash } from "node:crypto";

import { turnsAlongLine, type LineTurns } from "@/application/planner/line-turns";
import type { Coordinate } from "@/domain/ride/types";
import { graphHopperUrlFromEnv } from "@/infrastructure/routing/graphhopper/config";
import { parseGraphHopperPath, type GraphHopperResponse } from "@/infrastructure/routing/graphhopper/response-parser";

/** Our longest ready-made ride has under 5,000 points. */
export const MAX_LINE_POINTS = 12_000;
/** A 250-mile ride takes about 13 s to match. */
const MATCH_TIMEOUT_MS = 30_000;
const REMEMBERED = 200;
/** The profile that knows the most roads, dirt included. */
const PROFILE = "motorcycle_adventure";

/** Answers by line: every rider who opens the same ready-made ride asks the same question. */
const answers = new Map<string, LineTurns | null>();

export function parseLine(body: unknown): readonly Coordinate[] | null {
  const line = typeof body === "object" && body !== null ? (body as { readonly line?: unknown }).line : null;
  if (!Array.isArray(line) || line.length < 2 || line.length > MAX_LINE_POINTS) return null;
  const out: Coordinate[] = [];
  for (const pair of line as readonly unknown[]) {
    if (!Array.isArray(pair)) return null;
    const [lon, lat] = pair as readonly unknown[];
    if (typeof lon !== "number" || typeof lat !== "number" || !(Math.abs(lon) <= 180) || !(Math.abs(lat) <= 90)) return null;
    out.push({ lon, lat });
  }
  return out;
}

export async function lineTurns(
  line: readonly Coordinate[],
  options: { readonly fetcher?: typeof fetch; readonly signal?: AbortSignal; readonly url?: string } = {},
): Promise<LineTurns | null> {
  const points = line.map(({ lon, lat }) => `<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"/>`).join("");
  const key = createHash("sha256").update(points).digest("base64");
  const known = answers.get(key);
  if (known !== undefined) return known;
  const query = new URLSearchParams({ profile: PROFILE, type: "json", instructions: "true", points_encoded: "false", gps_accuracy: "20" });
  const timeout = AbortSignal.timeout(MATCH_TIMEOUT_MS);
  try {
    const response = await (options.fetcher ?? fetch)(`${(options.url ?? graphHopperUrlFromEnv()).replace(/\/$/, "")}/match?${query}`, {
      method: "POST",
      headers: { "content-type": "application/gpx+xml" },
      body: `<gpx version="1.1"><trk><trkseg>${points}</trkseg></trk></gpx>`,
      signal: options.signal === undefined ? timeout : AbortSignal.any([timeout, options.signal]),
    });
    // 4xx: the engine could not follow this line, and never will.
    if (!response.ok && response.status >= 500) return null;
    const path = response.ok ? ((await response.json()) as GraphHopperResponse).paths?.[0] : undefined;
    let turns: LineTurns | null = null;
    if (path !== undefined) {
      const matched = parseGraphHopperPath(path, { providerId: "graphhopper", profile: PROFILE, index: 0, engineVersion: "unknown" });
      turns = turnsAlongLine(line, { geometry: matched.geometry, instructions: matched.instructions ?? [] });
    }
    if (answers.size >= REMEMBERED) answers.delete(answers.keys().next().value!);
    answers.set(key, turns);
    return turns;
  } catch {
    // Router down, too slow, or the rider moved on: no turns this time, ask again next time.
    return null;
  }
}
