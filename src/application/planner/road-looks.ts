/**
 * "What the road looks like" (MAP-EXPERIENCE-NEXT §16): the few spots on a
 * planned ride worth a street photo before riding it — the middle of the
 * longest gravel or dirt stretch, of the longest stretch whose surface nobody
 * recorded, the tightest bend, and halfway. The planner asks
 * `/api/street-photos` at each and shows the photo taken on the road.
 *
 * Pure: the route line, its surface runs (shares of the distance) and its
 * length in; at most three spots out, in ride order, never two within a
 * kilometre of each other. {@link roadLookSpares} gives more places to ask,
 * since most back roads were photographed only in parts.
 */

import { bendsBetweenTurns, routeBends } from "@/application/ride-session/curves-ahead";
import { formatDistance } from "@/application/planner/measurements";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

export type RoadLookKind = "gravel" | "dirt" | "unknown" | "bend" | "halfway" | "along";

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
  /**
   * Line vertex indexes where the engine gives a turn instruction. A bend is
   * only offered away from every turn (as the ride's curve callouts are): from
   * the line alone, two right turns a block apart look like a hairpin.
   * `undefined` (no instructions) offers no bend at all.
   */
  readonly turnIndexes?: readonly number[] | undefined;
}

export function roadLookSpots({ line, surfaceRuns, distanceMeters, turnIndexes }: RoadLookInput): readonly RoadLookSpot[] {
  if (line.length < 2 || distanceMeters === undefined || !(distanceMeters > 0)) return [];
  // Every position is measured along the drawn line: the engine's distance can
  // differ from it by a few percent, which on a long ride puts a spot on the
  // wrong road. `distanceMeters` only says the ride is measured.
  const along = [0];
  for (let index = 1; index < line.length; index += 1) along.push(along[index - 1]! + haversine(line[index - 1]!, line[index]!));
  const length = along[along.length - 1]!;
  if (!(length > 0)) return [];
  const candidates: { kind: RoadLookKind; alongMeters: number; word: string }[] = [];

  let unpaved: { kind: "gravel" | "dirt"; from: number; to: number } | null = null;
  let unknown: { from: number; to: number } | null = null;
  for (const run of surfaceRuns ?? []) {
    if (run.kind !== "gravel" && run.kind !== "dirt" && run.kind !== "unknown") continue;
    const from = run.from * length;
    const to = run.to * length;
    if (to - from < ROAD_LOOK_MIN_UNPAVED_METERS) continue;
    if (run.kind === "unknown") {
      if (unknown === null || to - from > unknown.to - unknown.from) unknown = { from, to };
      continue;
    }
    if (unpaved === null || to - from > unpaved.to - unpaved.from) unpaved = { kind: run.kind, from, to };
  }
  if (unpaved !== null) {
    candidates.push({ kind: unpaved.kind, alongMeters: (unpaved.from + unpaved.to) / 2, word: unpaved.kind === "gravel" ? "Gravel" : "Dirt" });
  }

  // Where the map cannot say what is under the wheels, a photo can.
  if (unknown !== null) candidates.push({ kind: "unknown", alongMeters: (unknown.from + unknown.to) / 2, word: "Surface unknown" });

  const turnMeters = (turnIndexes ?? []).flatMap((index) => along[index] === undefined ? [] : [along[index]!]);
  const bends = turnIndexes === undefined ? [] : bendsBetweenTurns(routeBends(line), turnMeters).filter((bend) =>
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

/** Where else to ask when the telling spots have no photo: spread out first, then between. */
const SPARE_SHARES = [0.25, 0.75, 0.125, 0.875, 0.375, 0.625, 0.1875, 0.8125, 0.3125, 0.6875];

/** More spots along the line, apart from `spots` and from each other, in the order worth asking. */
export function roadLookSpares(line: readonly Coordinate[], spots: readonly RoadLookSpot[]): readonly RoadLookSpot[] {
  if (spots.length === 0) return [];
  let length = 0;
  for (let index = 1; index < line.length; index += 1) length += haversine(line[index - 1]!, line[index]!);
  const spares: RoadLookSpot[] = [];
  for (const share of SPARE_SHARES) {
    const alongMeters = share * length;
    if ([...spots, ...spares].some((spot) => Math.abs(spot.alongMeters - alongMeters) < ROAD_LOOK_MIN_GAP_METERS)) continue;
    const coordinate = pointAtMeters(line, alongMeters);
    if (coordinate !== null) spares.push({ kind: "along", label: `${formatDistance(alongMeters)} in`, alongMeters, coordinate });
  }
  return spares;
}
