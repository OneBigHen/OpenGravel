/**
 * `/api/map-layers`: the key boundary for the rider's map layers (UX rework
 * phase 8). The browser sends a view and a list of layers; provider keys stay
 * here. Answers are cached per provider and per view snapped to a grid, so a
 * rider panning around one area costs each provider a handful of calls.
 *
 * A provider that cannot answer is named in `unavailable` and its layers stay
 * empty; the rest of the answer is still served. With `OGV_MAP_LAYERS_FIXTURE=1`
 * every provider is replaced by a small deterministic set for browser gates.
 */

import { gravelAtlasFromEnv } from "@/server/roads/gravel-atlas";
import {
  clampLayerBounds,
  isMapLayerId,
  mapLayer,
  type InfoFeature,
  type InfoProvider,
  type MapLayerBounds,
  type MapLayerId,
  type MapLayersResult,
} from "@/application/map-layers";
import { knownRoadsFromEnv } from "@/server/roads/known-roads-db";
import {
  cameraFetchTarget,
  createExactOriginPolicy,
  DEFAULT_CAMERA_METADATA_ORIGINS,
  fetchPinnedCameraUrl,
} from "@/server/traffic-cameras/url-security";

import { authorityProvider } from "./authority";
import { riversProvider, stormRiskProvider } from "@/server/map-layers/rivers-and-storms";
import { publicLandProvider } from "./public-land";
import { hikingRoutesProvider } from "./hiking-routes";
import { paGameLandsProvider } from "./pa-game-lands";
import { fireProvider } from "./fire";
import { terrainProvider } from "./terrain";
import { trafficCamerasProvider } from "./traffic-cameras";
import { windProvider } from "./wind";
import {
  overpassProvider,
  curatedRidesProvider,
  knownRoadsProvider,
  nwsAlertsProvider,
  tomtomIncidentsProvider,
  stopsProvider,
  type LayerProvider,
  type LayerSnapshot,
} from "./providers";

export interface MapLayersHandlerResult {
  readonly status: number;
  readonly body: MapLayersResult | { readonly error: { readonly code: "validation"; readonly message: string } };
}

export interface MapLayersDeps {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetch?: typeof fetch;
  readonly providers?: readonly LayerProvider[];
  readonly now?: () => number;
}

/** The grid a view is snapped to for caching, in degrees. */
const CACHE_GRID_DEGREES = 0.05;
const CACHE_MAX_ENTRIES = 512;
const CACHE_MAX_BYTES = 32 * 1024 * 1024;
let cacheBytes = 0;
const pendingLoads = new Map<string, Promise<LayerSnapshot>>();

const cache = new Map<string, { readonly snapshot: LayerSnapshot; readonly expiresAt: number; readonly bytes: number }>();

export function clearMapLayersCache(): void {
  cache.clear();
  cacheBytes = 0;
  pendingLoads.clear();
}

function validation(message: string): MapLayersHandlerResult {
  return { status: 400, body: { error: { code: "validation", message } } };
}

export function parseBounds(raw: string | null): MapLayerBounds | string {
  if (raw === null) return "bbox is required (west,south,east,north).";
  const parts = raw.split(",").map(Number);
  if (parts.length !== 4 || !parts.every(Number.isFinite)) return "bbox must be four numbers.";
  const [west, south, east, north] = parts as [number, number, number, number];
  if (west < -180 || east > 180 || south < -90 || north > 90 || west >= east || south >= north) {
    return "bbox is out of range or inverted.";
  }
  return clampLayerBounds({ west, south, east, north });
}

const RETIRED_LAYER_IDS = new Set(["road-surface", "forest-roads", "cell-towers", "closures"]);

export function parseLayers(raw: string | null): readonly MapLayerId[] | string {
  // Pages loaded before a layer was retired still ask for it; drop those quietly.
  const ids = [...new Set((raw ?? "").split(",").map((id) => id.trim()).filter((id) => id !== "" && !RETIRED_LAYER_IDS.has(id)))];
  if (ids.length === 0) return "layers is required.";
  if (!ids.every(isMapLayerId)) return "layers names an unknown layer.";
  const features = ids.filter((id) => mapLayer(id).kind === "features");
  return features.length === 0 ? "layers names no data layer." : features;
}

function snap(bounds: MapLayerBounds): MapLayerBounds {
  const down = (value: number): number => Math.floor(value / CACHE_GRID_DEGREES) * CACHE_GRID_DEGREES;
  const up = (value: number): number => Math.ceil(value / CACHE_GRID_DEGREES) * CACHE_GRID_DEGREES;
  return clampLayerBounds({ west: down(bounds.west), south: down(bounds.south), east: up(bounds.east), north: up(bounds.north) });
}

function remember(key: string, snapshot: LayerSnapshot, expiresAt: number): void {
  const bytes = JSON.stringify(snapshot).length * 2;
  if (bytes > CACHE_MAX_BYTES) return;
  const previous = cache.get(key);
  if (previous !== undefined) { cacheBytes -= previous.bytes; cache.delete(key); }
  while (cache.size >= CACHE_MAX_ENTRIES || cacheBytes + bytes > CACHE_MAX_BYTES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cacheBytes -= cache.get(oldest)!.bytes;
    cache.delete(oldest);
  }
  cache.set(key, { snapshot, expiresAt, bytes });
  cacheBytes += bytes;
}

function coalesced(key: string, load: () => Promise<LayerSnapshot>): Promise<LayerSnapshot> {
  const existing = pendingLoads.get(key);
  if (existing !== undefined) return existing;
  const pending = load().finally(() => pendingLoads.delete(key));
  pendingLoads.set(key, pending);
  return pending;
}

function fixtureFeatures(bounds: MapLayerBounds, layers: readonly MapLayerId[]): readonly InfoFeature[] {
  const lon = (bounds.west + bounds.east) / 2;
  const lat = (bounds.south + bounds.north) / 2;
  const dx = (bounds.east - bounds.west) / 8;
  const dy = (bounds.north - bounds.south) / 8;
  return layers.map((layerId, index): InfoFeature => {
    const definition = mapLayer(layerId);
    const offset = (index % 5) - 2;
    return {
      id: `fixture:${layerId}`,
      layerId,
      name: `${definition.name} (fixture)`,
      detail: definition.legend,
      weight: 5,
      // Browser gates switch the weather set on: give the wind layer an arrow to
      // draw instead of an icon-less point no renderer can show.
      ...(layerId === "wind" ? { wind: { speedMph: 18, gustMph: 32, fromDegrees: 250 } } : {}),
      geometry: layerId === "great-roads" || layerId === "gravel" || layerId === "private-roads" || layerId === "rough-tracks"
        ? { type: "LineString", coordinates: [[lon - dx, lat + offset * dy], [lon + dx, lat + offset * dy]] }
        : { type: "Point", coordinates: [lon + offset * dx, lat - dy] },
    };
  });
}

/**
 * The curated-rides provider, one per process: its simplified catalog and its
 * per-view answers must survive between requests, and `defaultProviders` is
 * built per request. The catalog file is read on first use only.
 */
let curatedProvider: LayerProvider | null = null;
function catalogRidesProvider(): LayerProvider {
  curatedProvider ??= curatedRidesProvider(async () => {
    const { serverCatalogEntries } = await import("@/server/explore/catalog-data");
    return serverCatalogEntries;
  });
  return curatedProvider;
}

export function defaultProviders(env: Readonly<Record<string, string | undefined>>): readonly LayerProvider[] {
  return [
    terrainProvider,
    fireProvider,
    riversProvider,
    stormRiskProvider,
    publicLandProvider,
    paGameLandsProvider,
    hikingRoutesProvider,
    overpassProvider,
    authorityProvider,
    stopsProvider,
    tomtomIncidentsProvider,
    trafficCamerasProvider,
    nwsAlertsProvider,
    windProvider,
    knownRoadsProvider(knownRoadsFromEnv(env), gravelAtlasFromEnv(env)),
    catalogRidesProvider(),
  ];
}

export async function handleMapLayersRequest(
  url: URL,
  deps: MapLayersDeps = {},
  signal?: AbortSignal,
): Promise<MapLayersHandlerResult> {
  const bounds = parseBounds(url.searchParams.get("bbox"));
  if (typeof bounds === "string") return validation(bounds);
  const layers = parseLayers(url.searchParams.get("layers"));
  if (typeof layers === "string") return validation(layers);
  const env = deps.env ?? process.env;
  if (env["OGV_MAP_LAYERS_FIXTURE"] === "1") {
    return { status: 200, body: { features: fixtureFeatures(bounds, layers), unavailable: [] } };
  }

  const now = deps.now ?? Date.now;
  const view = snap(bounds);
  const providers = deps.providers ?? defaultProviders(env);
  // Shared work warms the cache even if one viewport request is cancelled.
  // Each provider still applies its own shorter deadline; this bounds the whole job.
  const context = { now, fetch: deps.fetch ?? fetch, env, signal: AbortSignal.timeout(30_000) };
  if (signal?.aborted === true) return { status: 200, body: { features: [], unavailable: (deps.providers ?? defaultProviders(env)).filter((provider) => layers.some((layer) => provider.layers.includes(layer))).map((provider) => provider.id) } };
  const unavailable = new Set<InfoProvider>();
  const answers = await Promise.all(providers.map(async (provider): Promise<LayerSnapshot> => {
    const wanted = layers.filter((layer) => provider.layers.includes(layer));
    if (wanted.length === 0) return { features: [] };
    const key = `${provider.id}:${provider.layers.join("+")}:${wanted.join("+")}:${view.west.toFixed(2)},${view.south.toFixed(2)},${view.east.toFixed(2)},${view.north.toFixed(2)}`;
    const cached = cache.get(key);
    if (cached !== undefined && cached.expiresAt > now()) {
      if (cached.snapshot.unavailable === true) unavailable.add(provider.id);
      return cached.snapshot;
    }
    try {
      // Camera catalogues and session exchanges share a fixed metadata trust
      // boundary. A dependency-injected transport remains available to tests.
      const cameraPolicy = provider.id === "traffic-cameras" && deps.fetch === undefined
        ? createExactOriginPolicy([...Object.values(DEFAULT_CAMERA_METADATA_ORIGINS).flat(), "https://publicapi.ohgo.com"])
        : null;
      const providerContext = cameraPolicy === null ? context : {
        ...context,
        fetch: ((input, init) => fetchPinnedCameraUrl(cameraPolicy, cameraFetchTarget(input), init)) as typeof fetch,
      };
      const snapshot = await coalesced(key, async () => provider.snapshot === undefined
        ? { features: await provider.load(view, wanted, providerContext) }
        : await provider.snapshot(view, wanted, providerContext));
      if (snapshot.unavailable === true) unavailable.add(provider.id);
      remember(key, snapshot, now() + (snapshot.unavailable === true ? 60_000 : provider.ttlMs));
      return snapshot;
    } catch {
      unavailable.add(provider.id);
      return { features: [] };
    }
  }));
  const terrainGrid = answers.find((answer) => answer.terrainGrid !== undefined)?.terrainGrid;
  const freshness = answers.flatMap((answer) => answer.freshness ?? []).map((entry) => ({
    ...entry,
    stale: entry.stale || (entry.staleAfterMs !== undefined && now() - Date.parse(entry.observedAt ?? entry.fetchedAt) > entry.staleAfterMs),
    note: `${entry.note} Loaded area is capped to the central 1.6° × 1° of the view; outside it remains unknown.`,
  }));
  return { status: 200, body: {
    features: answers.flatMap((answer) => answer.features), unavailable: [...unavailable], freshness,
    rasters: answers.flatMap((answer) => answer.rasters ?? []),
    ...(terrainGrid === undefined ? {} : { terrainGrid }),
  } };
}

/**
 * The traffic-flow tile proxy: TomTom's relative-speed raster for one tile.
 * Returns `null` when no key is configured or the coordinates are invalid.
 */
export function trafficTileUpstream(
  z: number,
  x: number,
  y: number,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  const key = env["TOMTOM_TRAFFIC_API_KEY"] ?? env["TOMTOM_API_KEY"];
  if (key === undefined || key.trim() === "") return null;
  if (![z, x, y].every(Number.isInteger) || z < 0 || z > 22) return null;
  const max = 2 ** z;
  if (x < 0 || y < 0 || x >= max || y >= max) return null;
  return `https://api.tomtom.com/traffic/map/4/tile/flow/relative0/${z}/${x}/${y}.png?key=${encodeURIComponent(key.trim())}&tileSize=512`;
}
