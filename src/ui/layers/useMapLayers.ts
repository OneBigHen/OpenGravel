"use client";

/**
 * The rider's map layers as UI state (UX rework phase 8): which layers are on
 * (remembered per device), what the current view loaded for them, each
 * layer's status, and the feature whose card is open.
 *
 * Loading follows the viewport, debounced, and only for layers the current
 * zoom can carry: a whole-state view asks for nothing, and the panel says
 * "zoom in" instead of pretending the layer is empty.
 */

import { getActivityMode, subscribeActivityMode } from "@/ui/stores/activity-mode";
import { useFrontDoorOption } from "@/ui/stores/front-door-options";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { MapLayerDrawStatus } from "@/application/map/map-host";
import type { MapExtent } from "@/application/map/build-map-scene";
import type { InfoLayersScene, MapIntent } from "@/application/map/types";
import {
  CAMERA_ROUTE_ONLY_STORAGE_KEY,
  MAP_LAYERS_STORAGE_KEY,
} from "@/application/map/preferences";
import {
  MAP_LAYERS,
  RADAR_FRAME_INTERVAL_MS,
  RADAR_LIST_REFRESH_MS,
  advanceRadarTimeline,
  clampLayerBounds,
  featureLayerIds,
  initialRadarTimeline,
  latestFrameIndex,
  mapLayer,
  parseStoredLayers,
  projectAlong,
  radarFrameLabel,
  radarFreshness,
  radarTileTemplate,
  rasterOverlays,
  scrubRadarTimeline,
  setRadarPlaying,
  type InfoFeature,
  type LayerFreshness,
  type LayerRaster,
  type LngLat,
  type InfoProvider,
  type MapLayerId,
  type MapLayersSource,
  type RadarFrame,
  type RadarFrameList,
  type RadarTimelineState,
} from "@/application/map-layers";

export type MapLayerStatus = "off" | "zoom-in" | "zoom-out" | "loading" | "ready" | "stale" | "unavailable" | "flat-offline";

/**
 * The animated rain radar as the map's timeline sees it (map-experience wave 3):
 * the frame list, the frame on screen, whether it is playing, and the two
 * actions that move it. Empty `frames` with `unavailable` means the list could
 * not be read — never that the sky is clear.
 */
export interface RadarView {
  readonly frames: readonly RadarFrame[];
  readonly index: number;
  readonly playing: boolean;
  /** "2:40 PM" for an observed frame, "+20 min" for a nowcast frame. */
  readonly label: string;
  readonly unavailable: boolean;
  readonly loading: boolean;
  readonly scrub: (index: number) => void;
  readonly togglePlay: () => void;
}

export interface MapLayersView {
  readonly freshness: readonly LayerFreshness[];
  readonly enabled: readonly MapLayerId[];
  readonly status: Readonly<Record<MapLayerId, MapLayerStatus>>;
  readonly counts: Readonly<Record<MapLayerId, number>>;
  readonly scene: InfoLayersScene | undefined;
  /** `null` while the rain radar layer is off; the timeline renders only then. */
  readonly radar: RadarView | null;
  readonly selected: InfoFeature | null;
  readonly cameraRouteOnly: boolean;
  readonly cameraRouteAvailable: boolean;
  readonly toggleCameraRouteOnly: () => void;
  readonly toggle: (id: MapLayerId) => void;
  /** Turns a whole set on, or off when every one of them is already on. */
  readonly toggleSet: (ids: readonly MapLayerId[]) => void;
  readonly clearAll: () => void;
  readonly select: (id: string | null) => void;
  readonly onViewport: (extent: MapExtent) => void;
  readonly onLayerStatus: (status: MapLayerDrawStatus) => void;
  /** `null` consumes a feature tap; every other intent is passed through. */
  readonly interceptIntent: (intent: MapIntent) => MapIntent | null;
}

const CAMERA_ROUTE_CORRIDOR_METERS = 5_000;
/** A layer still loading after this long reads "Couldn't load", never "Loading…" forever. */
const LOAD_TIMEOUT_MS = 20_000;
const LOAD_DEBOUNCE_MS = 450;

/** Which provider serves each feature layer, to read `unavailable` per layer. */
const LAYER_PROVIDER: Partial<Record<MapLayerId, InfoProvider>> = {
  trails: "osm-hiking-routes", "hunting-season": "pa-game-lands",
  trailheads: "osm", "water-sources": "osm", shelters: "osm", summits: "osm",
  gates: "osm", fords: "osm", "private-roads": "osm", "rough-tracks": "osm",
  hillshade: "hillshade", contours: "terrain", slope: "terrain",
  "live-traffic": "tomtom",
  "traffic-cameras": "traffic-cameras",
  weather: "nws",
  wind: "wind",
  "active-fire": "firms",
  "river-levels": "rivers",
  "storm-risk": "storm-risk",
  "great-roads": "roads",
  gravel: "roads",
  "rider-picked": "catalog",
  "road-history": "road-history",
  fuel: "stops",
  food: "stops",
  coffee: "stops",
  camping: "stops",
  lodging: "stops",
  repair: "stops",
  viewpoints: "stops",
  "public-land": "padus",
  mvum: "authority",
  "work-zones": "authority",
};

/** The enabled-layer choice as an external store, so SSR and hydration agree. */
const enabledListeners = new Set<() => void>();
let enabledSnapshot: readonly MapLayerId[] | null = null;
let enabledMode = getActivityMode();
const cameraRouteListeners = new Set<() => void>();
let cameraRouteSnapshot: boolean | null = null;
const NONE: readonly MapLayerId[] = [];

function subscribeEnabled(listener: () => void): () => void {
  enabledListeners.add(listener);
  const unsubscribe = subscribeActivityMode(listener);
  return () => { enabledListeners.delete(listener); unsubscribe(); };
}

function enabledNow(): readonly MapLayerId[] {
  const mode = getActivityMode();
  if (enabledSnapshot === null || enabledMode !== mode) { enabledMode = mode; enabledSnapshot = readEnabled(); }
  return enabledSnapshot;
}

function setEnabledNow(next: readonly MapLayerId[]): void {
  enabledSnapshot = next;
  writeEnabled(next);
  for (const listener of enabledListeners) listener();
}

/** Enable a discovery layer through the same preference store as Layers. */
export function enableMapLayer(id: MapLayerId): void {
  const current = enabledNow();
  if (!current.includes(id)) setEnabledNow([...current, id]);
}

function readEnabled(): readonly MapLayerId[] {
  try {
    const raw = window.localStorage.getItem(getActivityMode() === "hike" ? `${MAP_LAYERS_STORAGE_KEY}.hike` : MAP_LAYERS_STORAGE_KEY);
    // A missing key is "no choice yet", so the cold-open set opens; any saved
    // array is the rider's choice, including one with every layer turned off.
    // The redesign opens with the rides themselves drawn, on a map kept clear for them.
    if (raw === null && getActivityMode() === "ride") return NONE;
    return parseStoredLayers(raw, getActivityMode());
  } catch {
    return parseStoredLayers(null, getActivityMode());
  }
}

function writeEnabled(ids: readonly MapLayerId[]): void {
  try {
    window.localStorage.setItem(getActivityMode() === "hike" ? `${MAP_LAYERS_STORAGE_KEY}.hike` : MAP_LAYERS_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // A per-device convenience: private mode just forgets the choice.
  }
}

function subscribeCameraRouteOnly(listener: () => void): () => void {
  cameraRouteListeners.add(listener);
  return () => cameraRouteListeners.delete(listener);
}

function readCameraRouteOnly(): boolean {
  try {
    return window.localStorage.getItem(CAMERA_ROUTE_ONLY_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function cameraRouteOnlyNow(): boolean {
  if (cameraRouteSnapshot === null) cameraRouteSnapshot = readCameraRouteOnly();
  return cameraRouteSnapshot;
}

function setCameraRouteOnlyNow(next: boolean): void {
  cameraRouteSnapshot = next;
  try {
    window.localStorage.setItem(CAMERA_ROUTE_ONLY_STORAGE_KEY, next ? "1" : "0");
  } catch {
    // A per-device convenience only.
  }
  for (const listener of cameraRouteListeners) listener();
}

/**
 * Keeps camera markers close enough to be useful for a planned ride while
 * leaving every other enabled information layer untouched.
 */
export function filterTrafficCamerasToRoute(
  features: readonly InfoFeature[],
  route: readonly LngLat[],
  maxOffMeters = CAMERA_ROUTE_CORRIDOR_METERS,
): readonly InfoFeature[] {
  if (route.length < 2) return features;
  return features.filter((feature) => {
    if (feature.layerId !== "traffic-cameras") return true;
    if (feature.geometry.type !== "Point") return false;
    return projectAlong(route, feature.geometry.coordinates).offMeters <= maxOffMeters;
  });
}

/** The web-mercator zoom a view of this width shows, from its longitude span. */
export function zoomOf(extent: MapExtent, widthPx: number): number {
  const span = Math.max(1e-6, extent.maxLon - extent.minLon);
  return Math.log2((360 * Math.max(1, widthPx)) / (512 * span));
}

const EMPTY_IDS: ReadonlySet<MapLayerId> = new Set();

function emptyRecord<T>(value: T): Record<MapLayerId, T> {
  return Object.fromEntries(MAP_LAYERS.map((layer) => [layer.id, value])) as Record<MapLayerId, T>;
}

export function useMapLayers(
  source: MapLayersSource | undefined,
  cameraRoute: readonly LngLat[] | null = null,
  /**
   * Whether the renderer has drawn its first frame. Layer data waits for it
   * (first-minute wow, W1): the map paints before the browser asks for layer
   * features, so a cold open is never held back by provider responses.
   */
  mapReady = true,
): MapLayersView {
  const [drawStatus, setDrawStatus] = useState<Partial<Record<MapLayerId, MapLayerDrawStatus["state"]>>>({});
  const onLayerStatus = useCallback(({ layerId, state }: MapLayerDrawStatus): void => {
    setDrawStatus((current) => current[layerId] === state ? current : { ...current, [layerId]: state });
  }, []);
  const chosen = useSyncExternalStore(subscribeEnabled, enabledNow, () => NONE);
  // Traffic cameras stay out of Layers until Settings offers them (front door).
  // The rider's own list is left alone, so turning them back on restores it.
  const camerasOffered = useFrontDoorOption("cameras");
  const enabled = useMemo(
    () => (camerasOffered ? chosen : chosen.filter((id) => id !== "traffic-cameras")),
    [camerasOffered, chosen],
  );
  const [extent, setExtent] = useState<MapExtent | null>(null);
  const [result, setResult] = useState<{
    readonly rasters: readonly LayerRaster[];
    readonly freshness: readonly LayerFreshness[];
    readonly key: string;
    readonly features: readonly InfoFeature[];
    readonly unavailable: ReadonlySet<InfoProvider>;
  } | null>(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (enabled.length === 0) return;
    const timer = setInterval(() => setRefresh((value) => value + 1), 60_000);
    return () => clearInterval(timer);
  }, [enabled.length]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const cameraRouteOnly = useSyncExternalStore(
    subscribeCameraRouteOnly,
    cameraRouteOnlyNow,
    () => false,
  );

  /*
   * The rain radar's frame list and timeline (map-experience wave 3). The list
   * comes from our own cached route, never from RainViewer; the frame on screen
   * is projected into the scene as one tile template, and the timeline is UI
   * state here so the map stays a renderer.
   *
   * Staleness is stamped when the list is read, inside the async callback: a
   * render must stay pure, and the list is re-read every five minutes anyway.
   */
  const reducedMotion = useReducedMotion();
  const radarOn = enabled.includes("weather-radar");
  const [radarList, setRadarList] = useState<RadarFrameList | null>(null);
  const [radarFresh, setRadarFresh] = useState<LayerFreshness | null>(null);
  const [radarFailure, setRadarFailure] = useState(false);
  const [radarTimeline, setRadarTimeline] = useState<RadarTimelineState | null>(null);
  // The previous list, so a refresh keeps the rider on the frame they were
  // looking at instead of silently moving them to a different time.
  const radarShownFrames = useRef<readonly RadarFrame[]>([]);
  const radarReadable = source?.radarFrames !== undefined;

  useEffect(() => {
    if (source === undefined || source.radarFrames === undefined) return;
    const readFrames = source.radarFrames.bind(source);
    const controller = new AbortController();
    const forget = (): void => {
      radarShownFrames.current = [];
      setRadarList(null);
      setRadarFresh(null);
      setRadarFailure(false);
      setRadarTimeline(null);
    };
    // Switched off: forget the frames, so switching on again starts at "now".
    if (!radarOn) {
      forget();
      return;
    }
    const read = (): void => {
      void readFrames(controller.signal).then(
        (list) => {
          if (controller.signal.aborted) return;
          if (list === null || list.frames.length === 0) {
            setRadarList(null);
            setRadarFresh(null);
            setRadarFailure(true);
            return;
          }
          setRadarFailure(false);
          const previous = radarShownFrames.current;
          radarShownFrames.current = list.frames;
          setRadarList(list);
          setRadarFresh(radarFreshness(list, Date.now()));
          setRadarTimeline((current) => {
            if (current === null) return current;
            const shown = previous[current.index];
            const sameTime = shown === undefined ? -1 : list.frames.findIndex((frame) => frame.time === shown.time);
            return {
              index: sameTime >= 0 ? sameTime : Math.min(current.index, list.frames.length - 1),
              playing: current.playing,
            };
          });
        },
        () => {
          if (controller.signal.aborted) return;
          setRadarList(null);
          setRadarFresh(null);
          setRadarFailure(true);
        },
      );
    };
    read();
    const timer = setInterval(read, RADAR_LIST_REFRESH_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [radarOn, source]);

  // A fresh list starts the timeline at the frame that reads as "now". Reduced
  // motion starts it paused: an animation nobody asked for is what that setting
  // asks us not to run.
  useEffect(() => {
    if (radarList === null) return;
    const reference = Date.parse(radarList.generatedAt);
    const start = (): void => {
      setRadarTimeline((current) => current ?? initialRadarTimeline(radarList.frames, reference, reducedMotion));
    };
    start();
  }, [radarList, reducedMotion]);

  const radarPlaying = radarTimeline?.playing === true;
  const radarFrameCount = radarList?.frames.length ?? 0;
  useEffect(() => {
    if (!radarPlaying || reducedMotion || radarFrameCount < 2) return;
    const timer = setInterval(() => {
      setRadarTimeline((current) => (current === null ? current : advanceRadarTimeline(current, radarFrameCount)));
    }, RADAR_FRAME_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [radarFrameCount, radarPlaying, reducedMotion]);

  // Reduced motion can arrive mid-loop (the OS setting changes): stop, keep the frame.
  useEffect(() => {
    if (!reducedMotion) return;
    const stop = (): void => {
      setRadarTimeline((current) => (current === null || !current.playing ? current : setRadarPlaying(current, false, 0)));
    };
    stop();
  }, [reducedMotion]);

  const scrubRadar = useCallback((index: number): void => {
    setRadarTimeline((current) => {
      const count = radarList?.frames.length ?? 0;
      if (current === null || count === 0) return current;
      return scrubRadarTimeline(index, count);
    });
  }, [radarList]);

  const toggleRadarPlay = useCallback((): void => {
    setRadarTimeline((current) => {
      const count = radarList?.frames.length ?? 0;
      if (current === null || count === 0) return current;
      return setRadarPlaying(current, !current.playing, count);
    });
  }, [radarList]);

  const radarReferenceMs = radarList === null ? 0 : Date.parse(radarList.generatedAt);
  const radarIndex = radarList === null
    ? 0
    : Math.min(radarTimeline?.index ?? latestFrameIndex(radarList.frames, radarReferenceMs), Math.max(0, radarFrameCount - 1));
  const radarFrame = radarList === null ? null : radarList.frames[radarIndex] ?? null;
  const radarTiles = radarOn && radarList !== null && radarFrame !== null
    ? radarTileTemplate(radarList.host, radarFrame.path)
    : null;
  const radarUnavailable = !radarReadable || radarFailure;
  const radarView = useMemo<RadarView | null>(() => {
    if (!radarOn) return null;
    const frames = radarList?.frames ?? [];
    const frame = frames[radarIndex] ?? null;
    return {
      frames,
      index: radarIndex,
      playing: radarPlaying && !reducedMotion,
      label: frame === null ? "" : radarFrameLabel(frame, radarReferenceMs),
      unavailable: radarUnavailable,
      loading: !radarUnavailable && radarList === null,
      scrub: scrubRadar,
      togglePlay: toggleRadarPlay,
    };
  }, [
    radarOn, radarList, radarIndex, radarPlaying, reducedMotion, radarReferenceMs,
    radarUnavailable, scrubRadar, toggleRadarPlay,
  ]);

  const cameraRouteAvailable = cameraRoute !== null && cameraRoute.length >= 2;
  const toggleCameraRouteOnly = useCallback((): void => {
    setCameraRouteOnlyNow(!cameraRouteOnlyNow());
  }, []);

  const toggle = useCallback((id: MapLayerId): void => {
    const current = enabledNow();
    setEnabledNow(current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]);
  }, []);

  const toggleSet = useCallback((ids: readonly MapLayerId[]): void => {
    const current = enabledNow();
    const allOn = ids.every((id) => current.includes(id));
    setEnabledNow(allOn ? current.filter((entry) => !ids.includes(entry)) : [...current, ...ids.filter((id) => !current.includes(id))]);
  }, []);

  const clearAll = useCallback((): void => {
    setEnabledNow([]);
    setSelectedId(null);
  }, []);

  const onViewport = useCallback((next: MapExtent): void => setExtent(next), []);

  const zoom = extent === null || typeof window === "undefined" ? 0 : zoomOf(extent, window.innerWidth);
  const loadable = useMemo(
    () => (source === undefined || !mapReady ? [] : featureLayerIds(enabled).filter((id) => {
      const definition = mapLayer(id);
      return zoom >= definition.minZoom && zoom <= (definition.maxZoom ?? Number.POSITIVE_INFINITY);
    })),
    [enabled, mapReady, source, zoom],
  );
  const loadKey = extent === null ? "" : `${refresh}|${loadable.join(",")}|${[extent.minLon, extent.minLat, extent.maxLon, extent.maxLat].map((value) => value.toFixed(3)).join(",")}`;

  useEffect(() => {
    if (source === undefined || extent === null || loadable.length === 0) return;
    const controller = new AbortController();
    const key = loadKey;
    const timer = setTimeout(() => {
      const bounds = clampLayerBounds({
        west: extent.minLon,
        south: extent.minLat,
        east: extent.maxLon,
        north: extent.maxLat,
      });
      const failAll = (): void => {
        const providers = loadable
          .map((id) => LAYER_PROVIDER[id])
          .filter((provider): provider is InfoProvider => provider !== undefined);
        setResult({ key, rasters: [], freshness: [], features: [], unavailable: new Set(providers) });
      };
      // A provider that never answers is a failed load, with a visible state.
      const guard = setTimeout(() => {
        if (controller.signal.aborted) return;
        controller.abort();
        failAll();
      }, LOAD_TIMEOUT_MS);
      void source.load(bounds, loadable, controller.signal).finally(() => clearTimeout(guard)).then(
        (answer) => {
          if (controller.signal.aborted) return;
          setResult({ key, rasters: answer.rasters ?? [], freshness: answer.freshness ?? [], features: answer.features, unavailable: new Set(answer.unavailable) });
        },
        () => {
          // ML-02: a request that failed outright is every asked-for provider
          // being unavailable; the row says so instead of looking switched on.
          if (controller.signal.aborted) return;
          const providers = loadable
            .map((id) => LAYER_PROVIDER[id])
            .filter((provider): provider is InfoProvider => provider !== undefined);
          setResult({ key, rasters: [], freshness: [], features: [], unavailable: new Set(providers) });
        },
      );
    }, LOAD_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // `loadKey` carries the extent and the loadable layers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadKey, source]);

  // The last answer stays on screen while the next view loads, trimmed to the
  // layers that are still on and loadable.
  const rawFeatures = useMemo(
    () => (result === null ? [] : result.features.filter((feature) => loadable.includes(feature.layerId))),
    [loadable, result],
  );
  const features = useMemo(
    () =>
      cameraRouteOnly && cameraRouteAvailable && cameraRoute !== null
        ? filterTrafficCamerasToRoute(rawFeatures, cameraRoute)
        : rawFeatures,
    [cameraRoute, cameraRouteAvailable, cameraRouteOnly, rawFeatures],
  );
  const pending = loadable.length > 0 && result?.key !== loadKey;
  const unavailable = useMemo(() => result?.unavailable ?? new Set<InfoProvider>(), [result]);

  const counts = useMemo(() => {
    const record = emptyRecord(0);
    for (const feature of features) record[feature.layerId] += 1;
    return record;
  }, [features]);

  // View layers (hill shading, 3D terrain) report their own draw state; one
  // that never reports back is a failed load, not an endless spinner.
  const viewLoading = enabled.filter((id) => mapLayer(id).kind === "view" && (drawStatus[id] ?? "loading") === "loading").join(",");
  const [stalled, setStalled] = useState<{ readonly key: string; readonly ids: ReadonlySet<MapLayerId> }>({ key: "", ids: new Set() });
  useEffect(() => {
    if (viewLoading === "") return;
    const timer = setTimeout(() => setStalled({ key: viewLoading, ids: new Set(viewLoading.split(",") as MapLayerId[]) }), LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [viewLoading]);
  const stalledIds = stalled.key === viewLoading ? stalled.ids : EMPTY_IDS;

  const status = useMemo(() => {
    const record = emptyRecord<MapLayerStatus>("off");
    for (const id of enabled) {
      const definition = mapLayer(id);
      if (id === "trail-closures") { record[id] = "unavailable"; continue; }
      if (definition.kind === "view") {
        const drawn = drawStatus[id] ?? "loading";
        record[id] = drawn === "loading" && stalledIds.has(id) ? "unavailable" : drawn;
        continue;
      }
      // The rain radar's own frame list decides its row: a layer that could not
      // read frames is unavailable, not a clear map (map-experience wave 3).
      if (id === "weather-radar") {
        record[id] = radarUnavailable
          ? "unavailable"
          : radarList === null
            ? "loading"
            : radarFresh?.stale === true ? "stale" : "ready";
        continue;
      }
      if (definition.kind === "raster") {
        record[id] = extent !== null && zoom < definition.minZoom ? "zoom-in" : drawStatus[id] === "unavailable" ? "unavailable" : "ready";
        continue;
      }
      const provider = LAYER_PROVIDER[id];
      record[id] =
        zoom < definition.minZoom
          ? "zoom-in"
          : zoom > (definition.maxZoom ?? Number.POSITIVE_INFINITY)
            ? "zoom-out"
            : pending && loadable.includes(id)
              ? "loading"
              : provider !== undefined && unavailable.has(provider)
                ? "unavailable"
                : result?.freshness.some((entry) => entry.layerId === id && (entry.stale)) ? "stale" : "ready";
    }
    return record;
  }, [drawStatus, stalledIds, enabled, extent, loadable, pending, radarFresh, radarList, radarUnavailable, result, unavailable, zoom]);

  const trafficFlow = enabled.includes("traffic-flow") && source?.trafficTileUrl != null ? source.trafficTileUrl : null;
  // Lightning moves: while it is on, the clock brings its next picture.
  const [overlayClock, setOverlayClock] = useState(() => Date.now());
  const lightning = enabled.includes("lightning");
  useEffect(() => {
    if (!lightning) return;
    const tick = (): void => setOverlayClock(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, RADAR_LIST_REFRESH_MS);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [lightning]);
  const scene = useMemo<InfoLayersScene | undefined>(
    () =>
      enabled.length === 0
        ? undefined
        : { rasters: (result?.rasters ?? []).filter((raster) => enabled.includes(raster.layerId)), features, trafficFlowTiles: trafficFlow, overlays: rasterOverlays(enabled, overlayClock), radarTiles, selectedId, visible: enabled.filter((id) => mapLayer(id).kind === "view" || status[id] === "ready" || status[id] === "stale") },
    [enabled, features, overlayClock, radarTiles, result, selectedId, status, trafficFlow],
  );

  const freshness = useMemo(() => {
    const loaded = result?.freshness ?? [];
    return radarOn && radarFresh !== null ? [...loaded, radarFresh] : loaded;
  }, [radarFresh, radarOn, result]);

  const selected = useMemo(
    () => (selectedId === null ? null : features.find((feature) => feature.id === selectedId) ?? null),
    [features, selectedId],
  );

  const interceptIntent = useCallback((intent: MapIntent): MapIntent | null => {
    if (intent.type === "info-feature-click") {
      setSelectedId(intent.featureId);
      return null;
    }
    if (intent.type === "map-click") setSelectedId(null);
    return intent;
  }, []);

  return {
    enabled,
    freshness,
    status,
    radar: radarView,
    counts,
    scene,
    selected,
    cameraRouteOnly,
    cameraRouteAvailable,
    toggleCameraRouteOnly,
    toggle,
    toggleSet,
    clearAll,
    select: setSelectedId,
    onViewport,
    onLayerStatus,
    interceptIntent,
  };
}

/**
 * `prefers-reduced-motion`, live. The OS setting can change while the map is
 * open, and the radar loop must stop the moment it does — that is the setting's
 * whole point — so this subscribes instead of reading once.
 */
function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = (): void => setReduced(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);
  return reduced;
}
