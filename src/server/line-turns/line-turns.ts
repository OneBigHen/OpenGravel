/**
 * Asks the router which turns a stored line makes, and what its roads are made of
 * (`/api/line-turns`).
 *
 * The engine's own map matching does the work; `turnsAlongLine` decides what may
 * be shown. Anything short of a good match is `null`: the ride still starts and
 * follows its line, as it always did, with no invented turn.
 *
 * A Library ride that leaves our own map is matched by the basic router instead,
 * so it has its turns anywhere in the country (#305). Those are turns only: what
 * the roads are made of stays unknown. That router is somebody else's server, so
 * it is only ever shown a line that is already public: a rider's own file or
 * recording can start at their door.
 */

import { createHash } from "node:crypto";

import { detailsAlongLine, turnsAlongLine, type LineFacts, type RoadsAlong } from "@/application/planner/line-turns";
import { MAX_ROAD_UNDER_POINTS } from "@/application/planner/road-under";
import { engineRoadEvidence } from "@/application/roads/engine-road-evidence";
import { analyzeBends } from "@/domain/geometry/bends";
import type { Coordinate } from "@/domain/ride/types";
import type { RouteEvidence } from "@/domain/route/types";
import { engineCoverage, insideCoverage, type CoverageBox } from "@/infrastructure/routing/graphhopper/fallback-provider";
import { graphHopperUrlFromEnv } from "@/infrastructure/routing/graphhopper/config";
import { parseGraphHopperPath, type GraphHopperPath, type GraphHopperResponse } from "@/infrastructure/routing/graphhopper/response-parser";
import { summarizeRoadDetails } from "@/infrastructure/routing/graphhopper/road-details";
import { packHasLine } from "@/server/route-library/pack";
import { createValhallaRouter, ValhallaRoutingError, type BasicRoute, type ValhallaRouter } from "@/infrastructure/routing/valhalla/router";

/** Our longest ready-made ride has under 5,000 points. */
export const MAX_LINE_POINTS = 12_000;
/** A 250-mile ride takes about 13 s to match. */
const MATCH_TIMEOUT_MS = 30_000;
const REMEMBERED = 200;
/** The profile that knows the most roads, dirt included. */
const PROFILE = "motorcycle_adventure";
/** What surface, rough track, busy road and town facts are read from. */
const DETAILS = ["surface", "road_class", "road_class_link", "road_environment", "urban_density", "track_type", "smoothness"];
const NOTHING: LineFacts = { turns: null, evidence: null };

/** Answers by line: every rider who opens the same ready-made ride asks the same question. */
const answers = new Map<string, LineFacts>();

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

function trackPoints(line: readonly Coordinate[]): string {
  return line.map(({ lon, lat }) => `<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"/>`).join("");
}

/** The router's road facts on the rider's own line; `null` when it mostly went another way. */
export function roadsAlong(line: readonly Coordinate[], path: GraphHopperPath): RoadsAlong | null {
  // The facts count the router's own points, repeats included.
  const geometry = (path.points?.coordinates ?? []).map(([lon, lat]) => ({ lon, lat }));
  return path.details === undefined ? null : detailsAlongLine(line, { geometry, details: path.details });
}

/** What a planned route is told about its roads, for a line that came bare. */
export function roadEvidence({ geometry, details, road }: RoadsAlong): RouteEvidence {
  const summary = summarizeRoadDetails(geometry, details);
  if (summary === null) return {};
  const bends = analyzeBends(road);
  return engineRoadEvidence(
    { ...summary, bendMeters: bends.bendMeters, longestBendRunMeters: bends.longestRunMeters, bendRunCount: bends.runCount }, "mixed",
  );
}

function factsOf(line: readonly Coordinate[], path: GraphHopperPath): LineFacts {
  const matched = parseGraphHopperPath(path, { providerId: "graphhopper", profile: PROFILE, index: 0, engineVersion: "unknown" });
  const roads = roadsAlong(line, path);
  const evidence = roads === null ? {} : roadEvidence(roads);
  return {
    turns: turnsAlongLine(line, { geometry: matched.geometry, instructions: matched.instructions ?? [] }),
    evidence: evidence["surfaceMix"] === undefined ? null : evidence,
    ...(line.length <= MAX_ROAD_UNDER_POINTS ? { road: matched.geometry } : {}),
  };
}

interface MatchOptions {
  readonly fetcher?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly url?: string;
}

/** The router's own path along the line, with its turns and road facts. */
export async function matchLine(line: readonly Coordinate[], options: MatchOptions = {}): Promise<{ readonly status: number; readonly path?: GraphHopperPath }> {
  const query = new URLSearchParams({ profile: PROFILE, type: "json", instructions: "true", points_encoded: "false", gps_accuracy: "20" });
  for (const detail of DETAILS) query.append("details", detail);
  const timeout = AbortSignal.timeout(MATCH_TIMEOUT_MS);
  const response = await (options.fetcher ?? fetch)(`${(options.url ?? graphHopperUrlFromEnv()).replace(/\/$/, "")}/match?${query}`, {
    method: "POST",
    headers: { "content-type": "application/gpx+xml" },
    body: `<gpx version="1.1"><trk><trkseg>${trackPoints(line)}</trkseg></trk></gpx>`,
    signal: options.signal === undefined ? timeout : AbortSignal.any([timeout, options.signal]),
  });
  const path = response.ok ? ((await response.json()) as GraphHopperResponse).paths?.[0] : undefined;
  return { status: response.status, ...(path === undefined ? {} : { path }) };
}

/** Who answers for a Library ride that leaves our own map. */
export interface Elsewhere {
  /** Whether anybody can already read this line. */
  readonly isPublic: (line: readonly Coordinate[]) => boolean;
  readonly coverage: () => Promise<CoverageBox | null>;
  readonly router: Pick<ValhallaRouter, "match">;
}

let shared: Elsewhere | null = null;

export function elsewhereFromEnv(): Elsewhere {
  shared ??= { isPublic: packHasLine, coverage: engineCoverage({ baseUrl: graphHopperUrlFromEnv() }), router: createValhallaRouter({ env: process.env }) };
  return shared;
}

/** Turns from the basic router, held to the same test as our own: they must lie on the rider's line. */
async function factsElsewhere(line: readonly Coordinate[], router: Elsewhere["router"], signal: AbortSignal): Promise<LineFacts> {
  let matched: BasicRoute;
  try {
    matched = await router.match(line, signal);
  } catch (error) {
    if (error instanceof ValhallaRoutingError && error.code === "no-route") return NOTHING;
    throw error;
  }
  return { turns: turnsAlongLine(line, matched), evidence: null };
}

/** `null` when the router did not answer: worth asking again, unlike a line it cannot follow. */
export async function lineFacts(line: readonly Coordinate[], options: MatchOptions & { readonly elsewhere?: Elsewhere } = {}): Promise<LineFacts | null> {
  const key = createHash("sha256").update(trackPoints(line)).digest("base64");
  const known = answers.get(key);
  if (known !== undefined) return known;
  try {
    const box = await options.elsewhere?.coverage() ?? null;
    let facts: LineFacts;
    if (options.elsewhere !== undefined && box !== null && line.some((point) => !insideCoverage(box, point)) && options.elsewhere.isPublic(line)) {
      const timeout = AbortSignal.timeout(MATCH_TIMEOUT_MS);
      facts = await factsElsewhere(line, options.elsewhere.router, options.signal === undefined ? timeout : AbortSignal.any([timeout, options.signal]));
    } else {
      const { status, path } = await matchLine(line, options);
      // 4xx: the engine could not follow this line, and never will.
      if (status >= 500) return null;
      facts = path === undefined ? NOTHING : factsOf(line, path);
      // Nobody said where our map ends just now, so a Library ride beyond it is worth asking about again.
      if (path === undefined && box === null && options.elsewhere?.isPublic(line) === true) return facts;
    }
    if (answers.size >= REMEMBERED) answers.delete(answers.keys().next().value!);
    answers.set(key, facts);
    return facts;
  } catch {
    // Router down, too slow, or the rider moved on: no turns this time, ask again next time.
    return null;
  }
}
