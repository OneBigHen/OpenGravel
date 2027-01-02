/** `POST /api/water-crossings` with `{ line: [[lon, lat], …] }`: the mapped crossings on it, and the river nearest to them today. */

import type { CrossingRiver, RiverLevel, WaterCrossings } from "@/application/water/crossings";
import { haversine } from "@/domain/geometry/analysis";
import { boundingBoxOf } from "@/domain/geometry/line-index";
import type { Coordinate } from "@/domain/ride/types";
import { riverGauges } from "@/server/rivers/gauges";
import { bendCrashesOn, loadBendCrashes, type BendCrashList } from "./bend-crashes";
import { crossingsOn, lanesOn, loadFords, loadGrip, loadLanes, type Crossing, type FordList, type GripLists, type LaneList } from "./fords";

const MAX_POINTS = 20_000;
const MAX_BYTES = 1_000_000;
const RIVER_TIMEOUT_MS = 8_000;
const NEAR_METERS = 15 * 1609.344;
const PAD_DEGREES = 0.25;
/** A ride across four states asks about the rivers around its middle, not all of them. */
const WIDEST_DEGREES = 3;
const RANK: Readonly<Record<RiverLevel, number>> = { "very-high": 4, high: 3, normal: 2, low: 1, "very-low": 0 };

export interface WaterDeps { readonly fetch: typeof fetch; readonly now: () => number; readonly fords: () => Promise<FordList>; readonly grip: () => Promise<GripLists>; readonly lanes?: () => Promise<LaneList>; readonly bends?: () => Promise<BendCrashList> }

function lineOf(text: string): readonly Coordinate[] | null {
  try {
    const raw = (JSON.parse(text) as { readonly line?: unknown } | null)?.line;
    if (!Array.isArray(raw) || raw.length < 2 || raw.length > MAX_POINTS) return null;
    const line = raw.map((point: unknown) => {
      const [lon, lat] = Array.isArray(point) ? point as readonly unknown[] : [];
      return typeof lon === "number" && typeof lat === "number" && Math.abs(lon) <= 180 && Math.abs(lat) <= 85 ? { lon, lat } : null;
    });
    // A step longer than a county is a made-up line, and would search the whole country's squares.
    return line.every((point, nth) => point !== null && (nth === 0 || haversine(line[nth - 1]!, point) < 50_000)) ? line as readonly Coordinate[] : null;
  } catch {
    return null;
  }
}

/** The highest river of those nearest to each crossing: one flooded creek on the way is what matters. `undefined`: too long a ride to have asked everywhere. */
async function riverBy(crossings: readonly Crossing[], deps: WaterDeps, signal: AbortSignal): Promise<CrossingRiver | null | undefined> {
  const box = boundingBoxOf(crossings.map(({ coordinate }) => coordinate));
  const near = crossings[Math.floor(crossings.length / 2)]!.coordinate;
  const within = (low: number, high: number, middle: number): readonly [number, number] => (high - low > WIDEST_DEGREES ? [middle - WIDEST_DEGREES / 2, middle + WIDEST_DEGREES / 2] : [low - PAD_DEGREES, high + PAD_DEGREES]);
  const [west, east] = within(box.west, box.east, near.lon);
  const [south, north] = within(box.south, box.north, near.lat);
  const gauges = await riverGauges({ west, south, east, north }, { near, most: 200 }, deps, signal);
  const nearest = crossings.flatMap(({ coordinate }) => {
    const [first] = gauges.map(({ name, level, coordinate: at }) => ({ name, level, awayMeters: haversine(coordinate, at) })).sort((a, b) => a.awayMeters - b.awayMeters);
    return first === undefined || first.awayMeters > NEAR_METERS ? [] : [first];
  });
  const askedEverywhere = Math.max(box.east - box.west, box.north - box.south) <= WIDEST_DEGREES;
  return nearest.sort((a, b) => RANK[b.level] - RANK[a.level] || a.awayMeters - b.awayMeters)[0] ?? (askedEverywhere ? null : undefined);
}

export async function handleWaterCrossings(request: Request, deps: WaterDeps = { fetch: (...args) => fetch(...args), now: Date.now, fords: loadFords, grip: loadGrip, lanes: loadLanes, bends: loadBendCrashes }): Promise<Response> {
  const headers = { "cache-control": "private, no-store" };
  const text = await request.text().catch(() => "");
  const line = text.length > MAX_BYTES ? null : lineOf(text);
  if (line === null) return Response.json({ error: { code: "validation", message: `line must be 2 to ${MAX_POINTS} [lon, lat] points.` } }, { status: 400, headers });
  const crossings = crossingsOn(line, await deps.fords());
  const alongMeters = crossings.map((crossing) => Math.round(crossing.alongMeters));
  const along = (list: FordList): readonly number[] => crossingsOn(line, list).map((place) => Math.round(place.alongMeters));
  const lists = await deps.grip().catch(() => null);
  const [rails, decks] = lists === null ? [[], []] : [along(lists.rails), along(lists.decks)];
  const grip = rails.length + decks.length === 0 ? {} : { grip: { rails, decks } };
  const marked = deps.lanes === undefined ? [] : await deps.lanes().then((list) => lanesOn(line, list), () => []);
  const lanes = marked.length === 0 ? {} : { lanes: marked };
  const crashed = deps.bends === undefined ? null : await deps.bends().then((list) => bendCrashesOn(line, list), () => null);
  const bends = crashed === null ? {} : { bends: crashed };
  if (crossings.length === 0) return Response.json({ alongMeters, river: null, riversRead: false, ...grip, ...bends, ...lanes } satisfies WaterCrossings, { headers });
  const river = await riverBy(crossings, deps, AbortSignal.timeout(RIVER_TIMEOUT_MS)).catch(() => undefined);
  return Response.json({ alongMeters, river: river ?? null, riversRead: river !== undefined, ...grip, ...bends, ...lanes } satisfies WaterCrossings, { headers });
}
