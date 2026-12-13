/**
 * "What the road looks like" (MAP-EXPERIENCE-NEXT §16): the few spots on a
 * planned ride worth a street photo before riding it — the middle of the
 * longest gravel or dirt stretch, the tightest bend, and halfway. The planner
 * asks `/api/street-photos` at each and shows the photo taken on the road.
 *
 * Pure: the route line, its surface runs (shares of the distance) and its
 * length in; at most three spots out, in ride order, never two within a
 * kilometre of each other.
 */

import { routeBends } from "@/application/ride-session/curves-ahead";
import { formatDistance } from "@/application/planner/measurements";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

export type RoadLookKind = "gravel" | "dirt" | "bend" | "halfway";

export interface RoadLookSpot {
  readonly kind: RoadLookKind;
  /** "Gravel · 12 mi in", "Hairpin · 31 mi in", "Halfway · 25 mi in". */
  readonly label: string;
  readonly alongMeters: number;
  readonly coordinate: Coordinate;
}

/** A stretch shorter than this is a driveway, not the ride's gravel. */
export const ROAD_LOOK_MIN_UNPAVED_METERS = 400;
/** Two spots closer than this would show the same photo. */
export const ROAD_LOOK_MIN_GAP_METERS = 1_000;
export const ROAD_LOOK_MAX_SPOTS = 3;
/**
 * A bend must turn over at least this much road: a turn at a crossroads
 * happens at one point of the line (0-10 m here), and must never be called a
 * hairpin, while a 15 m switchback still turns over about 30 m.
 */
export const ROAD_LOOK_MIN_BEND_SPAN_METERS = 20;
/** The ride's first and last stretch are town streets and driveways. */
export const ROAD_LOOK_END_QUIET_METERS = 300;

/** The coordinate `meters` along the line, interpolated; `null` past its end. */
export function pointAtMeters(line: readonly Coordinate[], meters: number): Coordinate | null {
  if (line.length === 0 || !(meters >= 0)) return null;
  let walked = 0;
  for (let index = 1; index < line.length; index += 1) {
    const a = line[index - 1]!;
    const b = line[index]!;
    const step = haversine(a, b);
    if (walked + step >= meters) {
      const t = step === 0 ? 0 : (meters - walked) / step;
      return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
    }
    walked += step;
  }
  return meters <= walked ? line[line.length - 1]! : null;
}

export interface RoadLookInput {
  readonly line: readonly Coordinate[];
  /** Surface runs as shares of the distance (`from`/`to` in 0..1), as route cards carry them. */
  readonly surfaceRuns?: readonly { readonly kind: string; readonly from: number; readonly to: number }[] | undefined;
  readonly distanceMeters?: number | undefined;
}

export function roadLookSpots({ line, surfaceRuns, distanceMeters }: RoadLookInput): readonly RoadLookSpot[] {
  if (line.length < 2 || distanceMeters === undefined || !(distanceMeters > 0)) return [];
  // Every position is measured along the drawn line: the engine's distance can
  // differ from it by a few percent, which on a long ride puts a spot on the
  // wrong road. `distanceMeters` only says the ride is measured.
  let length = 0;
  for (let index = 1; index < line.length; index += 1) length += haversine(line[index - 1]!, line[index]!);
  if (!(length > 0)) return [];
  const candidates: { kind: RoadLookKind; alongMeters: number; word: string }[] = [];

  let unpaved: { kind: "gravel" | "dirt"; from: number; to: number } | null = null;
  for (const run of surfaceRuns ?? []) {
    if (run.kind !== "gravel" && run.kind !== "dirt") continue;
    const from = run.from * length;
    const to = run.to * length;
    if (to - from < ROAD_LOOK_MIN_UNPAVED_METERS) continue;
    if (unpaved === null || to - from > unpaved.to - unpaved.from) unpaved = { kind: run.kind, from, to };
  }
  if (unpaved !== null) {
    candidates.push({ kind: unpaved.kind, alongMeters: (unpaved.from + unpaved.to) / 2, word: unpaved.kind === "gravel" ? "Gravel" : "Dirt" });
  }

  const bends = routeBends(line).filter((bend) =>
    bend.endMeters - bend.startMeters >= ROAD_LOOK_MIN_BEND_SPAN_METERS &&
    bend.startMeters >= ROAD_LOOK_END_QUIET_METERS &&
    bend.endMeters <= length - ROAD_LOOK_END_QUIET_METERS);
  const tightest = bends.reduce<(typeof bends)[number] | null>((best, bend) => (best === null || bend.radiusMeters < best.radiusMeters ? bend : best), null);
  if (tightest !== null) {
    candidates.push({
      kind: "bend",
      alongMeters: (tightest.startMeters + tightest.endMeters) / 2,
      word: tightest.severity === "hairpin" ? "Hairpin" : "Tightest bend",
    });
  }

  candidates.push({ kind: "halfway", alongMeters: length / 2, word: "Halfway" });

  const kept: RoadLookSpot[] = [];
  for (const candidate of candidates) {
    if (kept.length === ROAD_LOOK_MAX_SPOTS) break;
    if (kept.some((spot) => Math.abs(spot.alongMeters - candidate.alongMeters) < ROAD_LOOK_MIN_GAP_METERS)) continue;
    const coordinate = pointAtMeters(line, candidate.alongMeters);
    if (coordinate === null) continue;
    kept.push({
      kind: candidate.kind,
      label: `${candidate.word} · ${formatDistance(candidate.alongMeters)} in`,
      alongMeters: candidate.alongMeters,
      coordinate,
    });
  }
  return kept.sort((a, b) => a.alongMeters - b.alongMeters);
}
