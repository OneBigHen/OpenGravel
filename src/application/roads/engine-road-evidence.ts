/**
 * Route evidence from the routing engine's own road attributes (M3, OGV-D-263).
 *
 * The engine already knows, per edge, the OSM surface tag, the road class and a
 * curvature ratio. Before M3 none of it reached a card, so every route read
 * "Surface unknown" and curvature was guessed from the drawn line. This module
 * is the one place that decides what those raw values mean:
 *
 * - **surface** — a tagged edge is its tag; an *untagged* edge on a numbered or
 *   town road (motorway … tertiary, residential) is counted as paved but kept
 *   apart as `inferredPavedMeters`, because in PA/NJ those are paved and a
 *   rider deserves the estimate — while an untagged unclassified road, service
 *   road or track stays unknown, since that is exactly where gravel hides;
 * - **road class** — continuous road character over recognized classes, with coverage;
 * - **curvature** — the share of metres ridden through bends, measured on the
 *   route line (`bendMeters`, UX rework 2); an engine without it falls back to
 *   the metres on edges whose straight-line/road-length ratio is at or below
 *   `CURVY_RATIO`.
 *
 * Status is always `estimated`: OSM is a good source, not a survey.
 */

import { milesWords, ROUNDING_METERS } from "@/application/planner/surface-facts";
import type { ProviderRoadRun, ProviderRoadSummary } from "@/application/planner/route-provider";
import { isUsableEvidence, type EvidenceSource, type EvidenceValue } from "@/domain/evidence/types";
import type { SurfaceIntent } from "@/domain/ride/types";
import type { RouteEvidence } from "@/domain/route/types";

type SurfacePreference = SurfaceIntent["preference"];

const PAVED_TAGS = new Set(["asphalt", "concrete", "paved", "paving_stones", "sett", "cobblestone", "chipseal", "metal", "wood"]);
const GRAVEL_TAGS = new Set(["compacted", "fine_gravel", "gravel", "pebblestone"]);
const DIRT_TAGS = new Set(["unpaved", "ground", "dirt", "earth", "grass", "sand", "mud", "rock"]);
/** Untagged edges of these classes are counted as (inferred) paved. */
const PAVED_BY_CLASS = new Set(["motorway", "trunk", "primary", "secondary", "tertiary", "residential"]);
/** Simple road-character prior, not a traffic or access claim. In PA/NJ the
 * tertiary and unclassified roads are the classic riding roads; residential is
 * mostly subdivision streets, and service roads are poor through-ride backroads. */
const ROAD_CHARACTER: Readonly<Record<string, number>> = {
  motorway: 0, trunk: 0.05, primary: 0.25, secondary: 0.6,
  tertiary: 0.85, unclassified: 0.9, residential: 0.45, track: 0.9, service: 0.2,
};

/** An edge this bent or more counts as a curve (`1` is dead straight). */
export const CURVY_RATIO = 0.9;
/** A route with this share of curvy metres scores as fully curvy. */
const FULLY_CURVY_SHARE = 0.5;
/**
 * The same for the line-measured bends: Old Mine Road, about as twisty as a
 * paved road gets around here, measures 19%.
 */
const FULLY_BENDY_SHARE = 0.2;
/** Tagged OSM surface; an inferred share lowers it toward `INFERRED_CONFIDENCE`. */
const TAGGED_CONFIDENCE = 0.8;
const INFERRED_CONFIDENCE = 0.55;

const OSM_SURFACE_SOURCE: EvidenceSource = {
  id: "osm",
  label: "OpenStreetMap surface and road tags",
  category: "osm",
  authoritativeFor: ["surface"],
};
const OSM_ROAD_SOURCE: EvidenceSource = {
  id: "osm-roads",
  label: "OpenStreetMap road classes",
  category: "osm",
};
const OSM_DENSITY_SOURCE: EvidenceSource = {
  id: "osm-density",
  label: "OpenStreetMap buildings around each road",
  category: "osm",
};
const OSM_CURVATURE_SOURCE: EvidenceSource = {
  id: "osm-curvature",
  label: "Road geometry from OpenStreetMap",
  category: "osm",
};
const OSM_TRACK_SOURCE: EvidenceSource = {
  id: "osm-track",
  label: "OpenStreetMap track grade and smoothness",
  category: "osm",
};

/** The `surfaceMix` value this module writes. `surface` is the dominant class. */
export interface EngineSurfaceMix {
  readonly surface: "paved" | "gravel" | "dirt" | "unknown";
  readonly pavedMeters: number;
  /** Part of `pavedMeters` that is inferred from the road class, not tagged. */
  readonly inferredPavedMeters: number;
  readonly gravelMeters: number;
  readonly dirtMeters: number;
  readonly unknownMeters: number;
  /** Preference fit over the measured surface metres, `0..1`. */
  readonly unit: number;
  /** Unpaved metres / all route metres; unknown never counts as unpaved. */
  readonly unpavedShare: number;
  /** Where each surface is, in travel order, as `[metres, surface]` runs; absent from older answers. */
  readonly runs?: readonly (readonly [number, SurfaceRunKind])[];
}

export type SurfaceRunKind = "paved" | "gravel" | "dirt" | "unknown";

/** At most this many runs are kept; shorter ones fold into their neighbour. */
const MAX_SURFACE_RUNS = 120;

/**
 * The provider's keyed runs as surface classes, exactly as long as they are:
 * a strip of asphalt between two gravel roads is two gravel roads. Only a ride
 * with too many of them has its slivers folded into the run before, and one
 * nobody measured is never folded into a surface somebody did.
 */
function classifyRuns(runs: readonly (readonly [number, string])[], totalMeters: number): readonly (readonly [number, SurfaceRunKind])[] {
  // Every stretch as it is, as long as there are few enough of them.
  let minimum = 10;
  let merged = foldRuns(runs, 0);
  // Folding harder, never cutting the end off: the strip must still end where the ride does.
  while (merged.length > MAX_SURFACE_RUNS && minimum < totalMeters) merged = foldRuns(runs, minimum *= 2);
  return merged.map(([meters, surface]) => [Math.max(0.1, Math.round(meters * 10) / 10), surface] as const);
}

function foldRuns(runs: readonly (readonly [number, string])[], minimum: number): readonly (readonly [number, SurfaceRunKind])[] {
  const merged: [number, SurfaceRunKind][] = [];
  for (const [meters, key] of runs) {
    if (!(meters > 0)) continue;
    const [tag = "missing", roadClass = "missing"] = key.split("|");
    const kind = classifySurface(tag, roadClass);
    const surface: SurfaceRunKind = kind === "inferred" ? "paved" : kind;
    const last = merged[merged.length - 1];
    if (last !== undefined && (last[1] === surface || (meters < minimum && surface !== "unknown"))) last[0] += meters;
    else merged.push([meters, surface]);
  }
  return merged;
}

export interface EngineCurvature {
  readonly curvyMeters: number;
  readonly totalMeters: number;
  readonly unit: number;
  /**
   * Sustained-bend diagnostics from the returned geometry. Null means an older
   * provider answer did not carry the continuity measurement.
   */
  readonly longestRunMeters?: number;
  readonly runCount?: number;
  /** Longest run / all bend metres, 0..1; absent when continuity is unavailable. */
  readonly continuityShare?: number;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function classifySurface(tag: string, roadClass: string): "paved" | "inferred" | "gravel" | "dirt" | "unknown" {
  if (PAVED_TAGS.has(tag)) return "paved";
  if (GRAVEL_TAGS.has(tag)) return "gravel";
  if (DIRT_TAGS.has(tag)) return "dirt";
  if (tag === "missing" && PAVED_BY_CLASS.has(roadClass)) return "inferred";
  return "unknown";
}

/**
 * How well an unpaved share fits a preference: Paved wants none, Mostly paved
 * tolerates up to 20 %, Mixed (the default) takes anything up to half, Dirt OK
 * wants more.
 */
export function surfaceFit(preference: SurfacePreference, unpavedShare: number): number {
  switch (preference) {
    case "pavement":
      return clamp01(1 - unpavedShare * 5);
    case "mostly-pavement":
      return clamp01(1 - Math.max(0, unpavedShare - 0.2) * 2.5);
    case "mixed":
      return clamp01(1 - Math.max(0, unpavedShare - 0.5) * 2);
    case "dirt-preferred":
      return clamp01(unpavedShare * 2);
  }
}

export function engineSurfaceMix(
  summary: ProviderRoadSummary,
  preference: SurfacePreference,
): EngineSurfaceMix {
  let pavedMeters = 0;
  let inferredPavedMeters = 0;
  let gravelMeters = 0;
  let dirtMeters = 0;
  let unknownMeters = 0;
  for (const [key, meters] of Object.entries(summary.surfaceByRoadClassMeters)) {
    const [tag = "missing", roadClass = "missing"] = key.split("|");
    switch (classifySurface(tag, roadClass)) {
      case "paved":
        pavedMeters += meters;
        break;
      case "inferred":
        pavedMeters += meters;
        inferredPavedMeters += meters;
        break;
      case "gravel":
        gravelMeters += meters;
        break;
      case "dirt":
        dirtMeters += meters;
        break;
      case "unknown":
        unknownMeters += meters;
        break;
    }
  }
  const known = pavedMeters + gravelMeters + dirtMeters;
  // Metres the answer never mentioned are unknown too, but not what is only left over from adding up fractions.
  const unsaid = summary.totalMeters - known - unknownMeters;
  if (unsaid > ROUNDING_METERS) unknownMeters += unsaid;
  const measuredUnpavedShare = known > 0 ? (gravelMeters + dirtMeters) / known : 0;
  const unpavedShare = summary.totalMeters > 0
    ? clamp01((gravelMeters + dirtMeters) / summary.totalMeters) : 0;
  const dominant = known === 0
    ? "unknown"
    : pavedMeters >= gravelMeters && pavedMeters >= dirtMeters
      ? "paved"
      : gravelMeters >= dirtMeters
        ? "gravel"
        : "dirt";
  return {
    surface: dominant,
    pavedMeters,
    inferredPavedMeters,
    gravelMeters,
    dirtMeters,
    unknownMeters,
    unit: surfaceFit(preference, measuredUnpavedShare),
    unpavedShare,
    ...(summary.surfaceRuns === undefined || summary.surfaceRuns.length === 0
      ? {}
      : { runs: classifyRuns(summary.surfaceRuns, summary.totalMeters) }),
  };
}

export function engineCurvature(summary: ProviderRoadSummary): EngineCurvature {
  if (summary.bendMeters !== undefined && Number.isFinite(summary.bendMeters) && summary.totalMeters > 0) {
    const bends = Math.max(0, summary.bendMeters);
    const longestRunMeters =
      summary.longestBendRunMeters !== undefined &&
      Number.isFinite(summary.longestBendRunMeters)
        ? Math.max(0, summary.longestBendRunMeters)
        : null;
    const runCount =
      summary.bendRunCount !== undefined &&
      Number.isSafeInteger(summary.bendRunCount) &&
      summary.bendRunCount >= 0
        ? summary.bendRunCount
        : null;
    return {
      curvyMeters: bends,
      totalMeters: summary.totalMeters,
      unit: clamp01(bends / summary.totalMeters / FULLY_BENDY_SHARE),
      ...(longestRunMeters === null ? {} : { longestRunMeters }),
      ...(runCount === null ? {} : { runCount }),
      ...(longestRunMeters === null || !(bends > 0)
        ? {}
        : { continuityShare: clamp01(longestRunMeters / bends) }),
    };
  }
  let curvyMeters = 0;
  let measured = 0;
  for (const [ratio, meters] of Object.entries(summary.curvatureMeters)) {
    const value = Number(ratio);
    if (!Number.isFinite(value)) continue;
    measured += meters;
    if (value <= CURVY_RATIO + 1e-9) curvyMeters += meters;
  }
  return {
    curvyMeters,
    totalMeters: measured,
    unit: measured > 0 ? clamp01(curvyMeters / measured / FULLY_CURVY_SHARE) : 0,
  };
}

/** The classes a rider reads as a busy road, whatever their surface. */
const BUSY_ROAD_CLASSES = new Set(["motorway", "trunk", "primary"]);

/**
 * The share of the line ridden on a busy road: motorway, trunk or primary, a
 * link of one, or any run through a city — the rule the ride formula uses to
 * read a busy road. It is deliberately measured on the ordered road runs: a
 * class tally knows the road class but not the urban density, so a main street
 * through town would read as quiet. An answer without road runs therefore
 * measures nothing here instead of understating the share.
 */
export function engineBusyRoads(
  summary: ProviderRoadSummary,
): { readonly share: number; readonly coverage: number } | null {
  const runs = summary.roadRuns;
  if (runs === undefined || runs.length === 0) return null;
  let busyMeters = 0;
  let measuredMeters = 0;
  for (const run of runs) {
    if (!Number.isFinite(run.meters) || run.meters <= 0) continue;
    measuredMeters += run.meters;
    if (
      BUSY_ROAD_CLASSES.has(run.roadClass.toLowerCase()) ||
      run.roadClassLink === true ||
      run.urbanDensity.toLowerCase() === "city"
    ) busyMeters += run.meters;
  }
  if (!(measuredMeters > 0)) return null;
  return {
    share: clamp01(busyMeters / measuredMeters),
    coverage: summary.totalMeters > 0 ? clamp01(measuredMeters / summary.totalMeters) : 0,
  };
}

/**
 * How much of a town each kind of built-up area costs a ride. The engine marks
 * every edge `rural`, `residential` (suburbs and small towns) or `city` from
 * the density of buildings around it. Suburban streets are most of the way to a
 * city street for a rider out for back roads: stop signs, driveways, school
 * zones, no view. A main road (motorway, trunk, primary or a link) costs half
 * a city street even out in the country, so leaving town on a highway is not
 * free, but it is still better than a loop through the suburbs.
 */
const URBAN_FRICTION: Readonly<Record<string, number>> = { rural: 0, residential: 0.7, city: 1 };
const MAIN_ROAD_FRICTION = 0.5;

/**
 * The metre-weighted built-up share of the line (0 all country back roads, 1
 * all city streets), with the share of the line the engine
 * described. `null` when no run
 * carries a density, so the score keeps it unknown rather than calling it rural.
 */
export function engineUrbanFriction(
  summary: ProviderRoadSummary | undefined,
): { readonly unit: number; readonly coverage: number } | null {
  const runs = summary?.roadRuns;
  if (summary === undefined || runs === undefined || runs.length === 0) return null;
  let friction = 0;
  let measured = 0;
  for (const run of runs) {
    const density = URBAN_FRICTION[run.urbanDensity.toLowerCase()];
    if (density === undefined || !Number.isFinite(run.meters) || run.meters <= 0) continue;
    const mainRoad = BUSY_ROAD_CLASSES.has(run.roadClass.toLowerCase()) || run.roadClassLink === true;
    const weight = mainRoad ? Math.max(MAIN_ROAD_FRICTION, density) : density;
    measured += run.meters;
    friction += weight * run.meters;
  }
  if (!(measured > 0)) return null;
  return {
    unit: clamp01(friction / measured),
    coverage: summary.totalMeters > 0 ? clamp01(measured / summary.totalMeters) : 0,
  };
}

/**
 * The `urbanFriction` evidence entry: time in towns and on main roads, scored as the
 * `junctionFriction` cost. A loop from the edge of a city otherwise scores the
 * same whether it heads into the suburbs or out to the farms.
 */
export function engineUrbanFrictionEvidence(summary: ProviderRoadSummary | undefined): RouteEvidence {
  const urban = engineUrbanFriction(summary);
  if (urban === null) return {};
  return {
    urbanFriction: {
      value: Number(urban.unit.toFixed(3)),
      coverage: urban.coverage,
      status: "estimated",
      confidence: 0.8,
      provenance: [OSM_DENSITY_SOURCE],
    },
  };
}

/** One stretch of the line, in metres from the start, for a map tap. */
export interface EngineBikeFitStretch {
  readonly fromMeters: number;
  readonly toMeters: number;
}

/**
 * The compact bike-fit fact a route card reads (N3).
 *
 * Deliberately not the raw road runs: the browser gets two totals and, when
 * rough ground exists, where the longest continuous stretch of it is. The
 * `unmeasuredMeters` field is the part of the line no road run described, so a
 * truncated or partly described answer can say "not checked" instead of
 * "fine" — the difference the whole fact exists for.
 */
export interface EngineBikeFit {
  /** Metres of track grade 3–5, or smoothness bad or worse. */
  readonly roughTrackMeters: number;
  /** Metres of the line no road run described, never negative. */
  readonly unmeasuredMeters: number;
  /** The longest continuous rough stretch, in travel order; absent when none. */
  readonly worst?: EngineBikeFitStretch;
}

const ROUGH_TRACK_TYPES = new Set(["grade3", "grade4", "grade5"]);
const ROUGH_SMOOTHNESS = new Set(["bad", "very_bad", "horrible", "very_horrible", "impassable"]);

/** The rough-road rule the rider's bike allowance already gates on. */
function isRoughRun(run: ProviderRoadRun): boolean {
  const trackType = run.trackType?.toLowerCase();
  const smoothness = run.smoothness?.toLowerCase();
  return (trackType !== undefined && ROUGH_TRACK_TYPES.has(trackType)) ||
    (smoothness !== undefined && ROUGH_SMOOTHNESS.has(smoothness));
}

/**
 * Rough-track metres and the worst stretch, from the engine's ordered road
 * runs. Adjacent rough runs merge, so a track that changes grade is one stretch
 * to the rider. `null` when the answer carried no road runs: that is "not
 * checked", never "no rough track".
 */
export function engineBikeFit(summary: ProviderRoadSummary): EngineBikeFit | null {
  const runs = summary.roadRuns;
  if (runs === undefined || runs.length === 0) return null;
  let walked = 0;
  let measured = 0;
  let rough = 0;
  let worstFrom = 0;
  let worstMeters = 0;
  let openFrom: number | null = null;
  let openMeters = 0;
  const commit = (): void => {
    if (openFrom !== null && openMeters > worstMeters) {
      worstFrom = openFrom;
      worstMeters = openMeters;
    }
    openFrom = null;
    openMeters = 0;
  };
  for (const run of runs) {
    if (!Number.isFinite(run.meters) || run.meters <= 0) {
      // A malformed step breaks the stretch rather than stretching it over
      // ground nobody described.
      commit();
      continue;
    }
    measured += run.meters;
    if (isRoughRun(run)) {
      rough += run.meters;
      if (openFrom === null) openFrom = walked;
      openMeters += run.meters;
    } else {
      commit();
    }
    walked += run.meters;
  }
  commit();
  return {
    roughTrackMeters: Math.round(rough),
    unmeasuredMeters: Math.round(Math.max(0, summary.totalMeters - measured)),
    ...(worstMeters > 0
      ? {
          worst: {
            fromMeters: Math.round(worstFrom),
            toMeters: Math.round(worstFrom + worstMeters),
          },
        }
      : {}),
  };
}

/** Metre-weighted road character over recognized classes, with route coverage. */
export function engineRoadCharacter(summary: ProviderRoadSummary): { readonly unit: number; readonly coverage: number } | null {
  let character = 0;
  let measured = 0;
  for (const [key, meters] of Object.entries(summary.surfaceByRoadClassMeters)) {
    const roadClass = key.split("|")[1] ?? "missing";
    const value = ROAD_CHARACTER[roadClass];
    if (value === undefined || !Number.isFinite(meters) || meters <= 0) continue;
    measured += meters;
    character += value * meters;
  }
  return measured > 0 && summary.totalMeters > 0
    ? { unit: character / measured, coverage: clamp01(measured / summary.totalMeters) }
    : null;
}

/** Measured road-character reading; engineRoadCharacter also exposes route coverage. */
export function backroadShare(summary: ProviderRoadSummary): number | null {
  return engineRoadCharacter(summary)?.unit ?? null;
}

/** Retain the connector search's binary gate; scoring uses road character instead. */
export function nonArterialShare(summary: ProviderRoadSummary): number | null {
  let backroad = 0;
  let measured = 0;
  for (const [key, meters] of Object.entries(summary.surfaceByRoadClassMeters)) {
    const roadClass = key.split("|")[1] ?? "missing";
    if (roadClass === "missing") continue;
    measured += meters;
    if (!["motorway", "trunk", "primary"].includes(roadClass)) backroad += meters;
  }
  return measured > 0 ? backroad / measured : null;
}

/**
 * The evidence entries the engine's road attributes support. A summary that
 * describes nothing contributes nothing, so the pipeline's own "unknown"
 * defaults stand.
 */
export function engineRoadEvidence(
  summary: ProviderRoadSummary | undefined,
  preference: SurfacePreference,
): RouteEvidence {
  if (summary === undefined || !(summary.totalMeters > 0)) return {};
  const evidence: Record<string, EvidenceValue<unknown>> = {};

  const mix = engineSurfaceMix(summary, preference);
  const known = mix.pavedMeters + mix.gravelMeters + mix.dirtMeters;
  if (known > 0) {
    const inferredShare = mix.inferredPavedMeters / known;
    evidence["surfaceMix"] = {
      value: mix,
      status: "estimated",
      confidence: Number((TAGGED_CONFIDENCE - (TAGGED_CONFIDENCE - INFERRED_CONFIDENCE) * inferredShare).toFixed(3)),
      coverage: clamp01(known / summary.totalMeters),
      provenance: [OSM_SURFACE_SOURCE],
    };
  }

  const bikeFit = engineBikeFit(summary);
  if (bikeFit !== null) {
    const described = Math.max(0, summary.totalMeters - bikeFit.unmeasuredMeters);
    evidence["bikeFit"] = {
      value: bikeFit,
      status: "estimated",
      confidence: 0.7,
      coverage: summary.totalMeters > 0 ? clamp01(described / summary.totalMeters) : 0,
      provenance: [OSM_TRACK_SOURCE],
    };
  }

  const backroads = engineRoadCharacter(summary);
  if (backroads !== null) {
    evidence["roadClassMix"] = {
      value: Number(backroads.unit.toFixed(3)),
      coverage: backroads.coverage,
      status: "estimated",
      confidence: 0.8,
      provenance: [OSM_ROAD_SOURCE],
    };
  }

  const busy = engineBusyRoads(summary);
  if (busy !== null) {
    evidence["busyRoads"] = {
      value: Number(busy.share.toFixed(3)),
      coverage: busy.coverage,
      status: "estimated",
      confidence: 0.7,
      provenance: [OSM_ROAD_SOURCE],
    };
  }

  const curvature = engineCurvature(summary);
  if (curvature.totalMeters > 0) {
    evidence["curvature"] = {
      value: curvature,
      status: "estimated",
      confidence: 0.7,
      coverage: clamp01(curvature.totalMeters / summary.totalMeters),
      provenance: [OSM_CURVATURE_SOURCE],
    };
  }
  return evidence;
}

function isEngineSurfaceMix(value: unknown): value is EngineSurfaceMix {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return ["pavedMeters", "gravelMeters", "dirtMeters", "unknownMeters"].every(
    (key) => typeof record[key] === "number" && Number.isFinite(record[key]),
  );
}

const METERS_PER_MILE = 1609.344;

/**
 * From this share up, the untagged remainder is most of the line: the tagged
 * sliver cannot describe the ride, so the card says the surface is unknown
 * rather than naming a class the route mostly does not have.
 */
const UNKNOWN_DOMINANT_SHARE = 0.5;

function miles(meters: number): string {
  const value = meters / METERS_PER_MILE;
  return `${value >= 10 ? Math.round(value) : Number(value.toFixed(1))} mi`;
}

/**
 * The card's one-line surface: `Paved`, `Mostly paved · 2.1 mi gravel`,
 * `Mixed · 14 mi unpaved`, `Mostly unpaved`, `Surface mostly unknown`. The
 * untagged share is never rounded away into `Paved`: when most of the line has
 * no surface tag the card says so, and any remainder is named
 * (`Paved · 2 mi unknown`). `null` when the evidence is not an engine mix or
 * measured nothing, so the caller keeps its band badge.
 */
export function surfaceMixLabel(evidence: EvidenceValue<unknown> | undefined): string | null {
  if (evidence === undefined || !isEngineSurfaceMix(evidence.value)) return null;
  const mix = evidence.value;
  const unpaved = mix.gravelMeters + mix.dirtMeters;
  const known = mix.pavedMeters + unpaved;
  if (known <= 0) return null;
  const totalMeters = known + mix.unknownMeters;
  const unknownShare = totalMeters > 0 ? mix.unknownMeters / totalMeters : 0;
  if (unknownShare >= UNKNOWN_DOMINANT_SHARE) return "Surface mostly unknown";
  // However short, a stretch nobody measured is said: these words are what a saved ride keeps.
  const unknownNote = mix.unknownMeters > 0 ? ` · ${milesWords(mix.unknownMeters)} mi unknown` : "";
  const share = unpaved / known;
  // "Dirt" here may be a road the map only calls unpaved, so only gravel is named.
  const unpavedWord = mix.dirtMeters > 0 ? "unpaved" : "gravel";
  if (unpaved <= ROUNDING_METERS) return `Paved${unknownNote}`;
  if (share <= 0.2) return `Mostly paved · ${milesWords(unpaved)} mi ${unpavedWord}${unknownNote}`;
  if (share < 0.6) return `Mixed · ${milesWords(unpaved)} mi unpaved${unknownNote}`;
  return `Mostly unpaved · ${milesWords(unpaved)} mi ${unpavedWord}${unknownNote}`;
}

/** Metres of the line through bends, or `null` when curvature was not measured. */
export function curvyMeters(evidence: EvidenceValue<unknown> | undefined): number | null {
  if (evidence === undefined || typeof evidence.value !== "object" || evidence.value === null) return null;
  const curvy = (evidence.value as Record<string, unknown>)["curvyMeters"];
  return typeof curvy === "number" && Number.isFinite(curvy) ? Math.max(0, curvy) : null;
}

/** `12 mi of curves`, or `null` when curvature was not measured by the engine. */
export function curvatureLabel(evidence: EvidenceValue<unknown> | undefined): string | null {
  const curvy = curvyMeters(evidence);
  if (curvy === null) return null;
  if (curvy < 800) return "Few curves";
  return `${miles(curvy)} of curves`;
}

/** Gravel plus dirt metres, or `null` when the evidence is not an engine mix. */
export function unpavedMeters(evidence: EvidenceValue<unknown> | undefined): number | null {
  if (evidence === undefined || !isEngineSurfaceMix(evidence.value)) return null;
  return evidence.value.gravelMeters + evidence.value.dirtMeters;
}

/** Share of the line on a busy road, `0..1`, or `null` when it was not measured. */
export function busyRoadShare(evidence: EvidenceValue<unknown> | undefined): number | null {
  const value = evidence?.value;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : null;
}

/** The rider-facing curviness steps, 1 (straight) to 5 (twisty). */
export const CURVINESS_LABELS = ["Straight", "A few bends", "Curvy", "Very curvy", "Twisty"] as const;

/**
 * The bike-fit fact a card reads, or `null` when the answer carried none.
 *
 * `null` is "not checked", never "no rough track": an answer without road runs,
 * or one whose fact is unknown or malformed, cannot support a claim about the
 * rider's bike. A malformed stretch is dropped while the totals still stand.
 */
export function bikeFitFacts(evidence: EvidenceValue<unknown> | undefined): EngineBikeFit | null {
  if (evidence === undefined || !isUsableEvidence(evidence)) return null;
  if (typeof evidence.value !== "object" || evidence.value === null) return null;
  const record = evidence.value as Record<string, unknown>;
  const rough = record["roughTrackMeters"];
  const unmeasured = record["unmeasuredMeters"];
  if (typeof rough !== "number" || !Number.isFinite(rough) || rough < 0) return null;
  if (typeof unmeasured !== "number" || !Number.isFinite(unmeasured) || unmeasured < 0) return null;
  const worst = record["worst"];
  const stretch = worst !== undefined && typeof worst === "object" && worst !== null
    ? stretchOf(worst as Record<string, unknown>)
    : null;
  return {
    roughTrackMeters: rough,
    unmeasuredMeters: unmeasured,
    ...(stretch === null ? {} : { worst: stretch }),
  };
}

function stretchOf(record: Record<string, unknown>): EngineBikeFitStretch | null {
  const from = record["fromMeters"];
  const to = record["toMeters"];
  if (typeof from !== "number" || !Number.isFinite(from) || from < 0) return null;
  if (typeof to !== "number" || !Number.isFinite(to) || to <= from) return null;
  return { fromMeters: from, toMeters: to };
}

/**
 * Curviness as a 1–5 step from the share of the line ridden through bends
 * (UX rework phase 3, recut for the line-measured bends in rework 2), or
 * `null` when curvature was not measured. The steps follow how riders
 * describe the reference roads: I-76 (2%) is Straight, suburban arterials
 * (4–5%) have A few bends, Hawk Mountain (9%) is Curvy, River Road and the
 * Water Gap (13%) are Very curvy, Old Mine Road (19%) is Twisty.
 */
export function curvinessLevel(evidence: EvidenceValue<unknown> | undefined): 1 | 2 | 3 | 4 | 5 | null {
  if (evidence === undefined || typeof evidence.value !== "object" || evidence.value === null) return null;
  const value = evidence.value as Record<string, unknown>;
  const curvy = value["curvyMeters"];
  const total = value["totalMeters"];
  if (typeof curvy !== "number" || typeof total !== "number" || !Number.isFinite(curvy) || !(total > 0)) return null;
  const share = curvy / total;
  if (share < 0.03) return 1;
  if (share < 0.07) return 2;
  if (share < 0.11) return 3;
  if (share < 0.16) return 4;
  return 5;
}

/** Surface shares for the card's strip, or `null` when the mix is not an engine mix. */
export function surfaceShares(
  evidence: EvidenceValue<unknown> | undefined,
): { readonly paved: number; readonly gravel: number; readonly dirt: number; readonly unknown: number; readonly inferred?: number } | null {
  if (evidence === undefined || !isEngineSurfaceMix(evidence.value)) return null;
  const mix = evidence.value;
  const total = mix.pavedMeters + mix.gravelMeters + mix.dirtMeters + mix.unknownMeters;
  if (!(total > 0)) return null;
  return {
    paved: mix.pavedMeters / total,
    gravel: mix.gravelMeters / total,
    dirt: mix.dirtMeters / total,
    unknown: mix.unknownMeters / total,
    ...(mix.inferredPavedMeters > 0 ? { inferred: mix.inferredPavedMeters / total } : {}),
  };
}

/** The raw metres of each surface under a ride, or `null` when nobody measured it. */
export interface SurfaceMeters {
  readonly paved: number;
  /** Part of `paved` read from the kind of road, not from a surface somebody recorded. */
  readonly inferred: number;
  readonly gravel: number;
  readonly dirt: number;
  readonly unknown: number;
}

export function surfaceMeters(evidence: EvidenceValue<unknown> | undefined): SurfaceMeters | null {
  if (evidence === undefined || !isUsableEvidence(evidence) || !isEngineSurfaceMix(evidence.value)) return null;
  const mix = evidence.value;
  return { paved: mix.pavedMeters, inferred: mix.inferredPavedMeters ?? 0, gravel: mix.gravelMeters, dirt: mix.dirtMeters, unknown: mix.unknownMeters };
}

/** One stretch of the surface strip, as shares of the line (`from`, `to` in `0..1`). */
export interface SurfaceRun {
  readonly kind: SurfaceRunKind;
  readonly from: number;
  readonly to: number;
}

/** The surface along the line for the elevation strip, or `null` when the answer carries no runs. */
export function surfaceRuns(evidence: EvidenceValue<unknown> | undefined): readonly SurfaceRun[] | null {
  if (evidence === undefined || !isEngineSurfaceMix(evidence.value)) return null;
  const runs = evidence.value.runs;
  if (!Array.isArray(runs) || runs.length === 0) return null;
  const total = runs.reduce((sum, [meters]) => sum + meters, 0);
  if (!(total > 0)) return null;
  const out: SurfaceRun[] = [];
  let walked = 0;
  for (const [meters, kind] of runs) {
    out.push({ kind, from: walked / total, to: (walked + meters) / total });
    walked += meters;
  }
  return out;
}

/**
 * The same runs in metres along the route, for the ride's "surface ahead" line
 * and the ride map's band.
 *
 * This is the one reader that keeps the engine's own unit: `surfaceRuns` above
 * divides by the total for the elevation strip, which is the right shape for a
 * chart and the wrong one for a rider, whose distance to the gravel is measured
 * in metres from where they are. A malformed entry is skipped rather than
 * guessed at; `null` means the answer carried no usable runs at all, which is
 * never the same fact as "the whole ride is paved".
 */
export function surfaceRunSpans(
  evidence: EvidenceValue<unknown> | undefined,
): readonly { readonly from: number; readonly to: number; readonly kind: SurfaceRunKind }[] | null {
  if (evidence === undefined || !isEngineSurfaceMix(evidence.value)) return null;
  const runs = evidence.value.runs;
  if (!Array.isArray(runs) || runs.length === 0) return null;
  const out: { from: number; to: number; kind: SurfaceRunKind }[] = [];
  let walked = 0;
  for (const run of runs) {
    if (!Array.isArray(run) || run.length !== 2) continue;
    const meters: unknown = run[0];
    const kind: unknown = run[1];
    if (typeof meters !== "number" || !Number.isFinite(meters) || !(meters > 0)) continue;
    if (kind !== "paved" && kind !== "gravel" && kind !== "dirt" && kind !== "unknown") continue;
    out.push({ from: walked, to: walked + meters, kind });
    walked += meters;
  }
  return out.length === 0 ? null : out;
}
