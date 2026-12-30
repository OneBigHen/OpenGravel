/**
 * The real MapLibre host, against a fake `maplibre-gl` module (4.0 review finding
 * 11; 05 §2–§9, §22).
 *
 * The review's sharpest finding was not a bug but a *testing* gap: every other map
 * test in this repository exercises a pure function or an injected stub, so the
 * concrete `MapLibreHost` — the code that actually adds sources, syncs scenes,
 * publishes attributes and translates renderer failures — would stay green if it
 * were replaced by a no-op. jsdom cannot provide WebGL, but it does not need to:
 * the host talks to MapLibre through a small structural surface (`on`, `addSource`,
 * `addLayer`, `setData`, `queryRenderedFeatures`, `project`, `unproject`,
 * `fitBounds`, `remove`), so a fake module injected at the factory seam runs the
 * *real* host code without a network, a canvas or a tile.
 *
 * What is asserted here is therefore the behaviour the browser gate and the rider
 * depend on: the sources and layers that get added, the per-part scene diff, the
 * machine-readable failure attributes, the pointer-stream contract (streams only
 * while a drawing tool owns the pointer), the escape/cancel path, and the degraded
 * host for a device without WebGL.
 */

import { rasterOverlays, type MapLayerId } from "@/application/map-layers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MapHost } from "@/application/map/map-host";
import type { MapIntent, MapScene } from "@/application/map/types";
import { solarPositionAt } from "@/application/map/solar-position";
import { asRouteCandidateId } from "@/domain/route/ids";
import type { PointId } from "@/domain/ride/ids";
import {
  BOOT_WATCHDOG_MS,
  KEPT_MAP_PATIENCE_MS,
  MAP_ATTEMPT_CLASS,
  MAP_BASEMAP_ATTRIBUTE,
  MAP_ERROR_ATTRIBUTE,
  MAP_LAYER_ERROR_ATTRIBUTE,
  MAP_LOAD_ATTRIBUTE,
  MAP_LOAD_REASON_ATTRIBUTE,
  MAP_SCENE_ATTRIBUTE,
  MAP_SUN_ATTRIBUTE,
  MAX_AUTOMATIC_RETRIES,
  TILE_STARVATION_MS,
  classifyMapError,
  createMapLibreHost,
} from "@/infrastructure/map/maplibre/host";
import {
  DEFAULT_MAP_PALETTE,
  MAP_LAYER_IDS,
  MAP_SOURCE_IDS,
  overlayLayers,
} from "@/infrastructure/map/maplibre/style";
import { asPlaceId } from "@/application/places/types";
import { DEFAULT_LIGHT } from "@/infrastructure/map/maplibre/visual-detail";
import { sunToneAt } from "@/infrastructure/map/maplibre/sun-lighting";
import { setActivityMode } from "@/ui/stores/activity-mode";
import { contrastRatio } from "../helpers/contrast";

/** Every knob the fake renderer needs, plus what it observed. */
interface FakeRenderer {
  readonly state: {
    instances: FakeMapInstance[];
    /** Every option object the renderer was constructed with, in order. */
    constructorOptions: Record<string, unknown>[];
    workerUrls: string[];
    sourceLoaded: boolean;
    constructorError: Error | null;
    throwOnSource: string | null;
    throwOnLayer: string | null;
    dataWrites: { source: string; data: unknown }[];
    /** `setTiles` calls made on an existing raster source, in order. */
    tileWrites: { source: string; tiles: readonly string[] }[];
    removals: number;
    /** Pointer ids the host asked to capture, in order. */
    captures: number[];
    /** What the next hit test returns, so a tap can resolve to an object. */
    queryFeatures: readonly unknown[];
    /** Glyph endpoint reported by the current basemap style, if any. */
    glyphs: string | null;
    /** Image ids passed to MapLibre across style loads and retries. */
    imageAdds: string[];
    /** Every image write, in order, with the pixels the host drew. */
    imageWrites: { id: string; data: unknown }[];
    /** Terrain writes made by the host. */
    terrainCalls: unknown[];
    /** Camera animations requested by the host. */
    easeCalls: Record<string, unknown>[];
    /** Every style passed to `setStyle`, in order. */
    styles: unknown[];
    basemapLayers: Record<string, unknown>[];
    layerSpecs: Record<string, unknown>[];
    paintCalls: { id: string; name: string; value: unknown }[];
    /** The centre the fake camera reports, which is the point the map is lit for. */
    center: { lng: number; lat: number };
    /** `setLight` / `setSky` writes, in order. */
    lightCalls: Readonly<Record<string, unknown>>[];
    skyCalls: unknown[];
  };
  readonly Map: new (options: Record<string, unknown>) => FakeMapInstance;
  setWorkerUrl(url: string): void;
}

interface FakeMapInstance {
  triggerRepaint(): void;
  readonly sources: Map<string, Record<string, unknown>>;
  readonly layers: Set<string>;
  readonly images: Set<string>;
  readonly fits: Record<string, unknown>[];
  fire(event: string, payload?: unknown): void;
  resetStyle(): void;
  getBounds(): { toArray(): readonly (readonly [number, number])[] };
  getZoom(): number;
  getCenter(): { readonly lng: number; readonly lat: number };
  getCanvas(): HTMLCanvasElement;
  getCanvasContainer(): HTMLElement;
}

/**
 * The fake module is hoisted above the imports because `vi.mock` must be, and the
 * host imports `maplibre-gl` dynamically — which is exactly why this seam works
 * without touching the host's own code.
 */
const fake = vi.hoisted((): FakeRenderer => {
  interface Listener {
    (payload: unknown): void;
  }

  const state: FakeRenderer["state"] = {
    instances: [],
    constructorOptions: [],
    workerUrls: [],
    sourceLoaded: false,
    constructorError: null,
    throwOnSource: null,
    throwOnLayer: null,
    dataWrites: [],
    tileWrites: [],
    removals: 0,
    captures: [],
    queryFeatures: [],
    glyphs: null,
    imageAdds: [],
    imageWrites: [],
    terrainCalls: [],
    easeCalls: [],
    styles: [],
    basemapLayers: [],
    layerSpecs: [],
    paintCalls: [],
    center: { lng: -75.1, lat: 40.05 },
    lightCalls: [],
    skyCalls: [],
  };

  class FakeMap implements FakeMapInstance {
    triggerRepaint = vi.fn();
    readonly sources = new Map<string, Record<string, unknown>>();
    readonly layers = new Set<string>();
    readonly images = new Set<string>();
    readonly fits: Record<string, unknown>[] = [];
    private readonly listeners = new Map<string, Set<Listener>>();
    private readonly container: HTMLElement;
    private readonly canvas = document.createElement("canvas");
    private readonly canvasContainer = document.createElement("div");

    constructor(options: Record<string, unknown>) {
      // Recorded before the injected failure: a start that throws is exactly the
      // case the resilience tests have to count.
      state.constructorOptions.push(options);
      if (state.constructorError !== null) throw state.constructorError;
      this.container = options["container"] as HTMLElement;
      this.container.appendChild(this.canvasContainer);
      // jsdom has no pointer capture, and the host is written to tolerate that.
      // Recording it here is what lets a test prove the host asks for it.
      this.canvasContainer.setPointerCapture = (pointerId: number): void => {
        state.captures.push(pointerId);
      };
      state.instances.push(this);
    }

    on(event: string, listener: Listener): void {
      const set = this.listeners.get(event) ?? new Set<Listener>();
      set.add(listener);
      this.listeners.set(event, set);
    }

    off(event: string, listener: Listener): void {
      this.listeners.get(event)?.delete(listener);
    }

    fire(event: string, payload?: unknown): void {
      for (const listener of [...(this.listeners.get(event) ?? [])]) listener(payload);
    }

    resetStyle(): void {
      this.sources.clear();
      this.layers.clear();
      this.images.clear();
    }

    getCanvas(): HTMLCanvasElement {
      return this.canvas;
    }

    getCanvasContainer(): HTMLElement {
      return this.canvasContainer;
    }

    getContainer(): HTMLElement {
      return this.container;
    }

    getBounds(): { toArray(): readonly (readonly [number, number])[] } {
      return {
        toArray: (): readonly (readonly [number, number])[] => [
          [-75.3, 39.9],
          [-74.9, 40.2],
        ],
      };
    }

    getZoom(): number {
      return 12;
    }
    getCenter(): { readonly lng: number; readonly lat: number } {
      return state.center;
    }

    setLight(light: Readonly<Record<string, unknown>>): void {
      state.lightCalls.push(light);
    }

    setSky(sky: unknown): void {
      state.skyCalls.push(sky);
    }

    getStyle(): { readonly glyphs?: string; readonly layers: readonly Record<string, unknown>[] } {
      return state.glyphs === null ? { layers: state.basemapLayers } : { glyphs: state.glyphs, layers: state.basemapLayers };
    }

    project(): { x: number; y: number } {
      return { x: 10, y: 20 };
    }

    unproject(): { lng: number; lat: number } {
      return { lng: -75.25, lat: 39.97 };
    }

    addSource(id: string, source: Record<string, unknown>): void {
      if (state.throwOnSource === id) throw new Error(`source ${id} could not be added`);
      this.sources.set(id, source);
    }

    getSource(id: string): { setData(data: unknown): void; setTiles(tiles: readonly string[]): void } | undefined {
      if (!this.sources.has(id)) return undefined;
      return {
        setData: (data: unknown): void => {
          state.dataWrites.push({ source: id, data });
        },
        setTiles: (tiles: readonly string[]): void => {
          state.tileWrites.push({ source: id, tiles });
        },
      };
    }

    addLayer(layer: unknown): void {
      const id = (layer as { id: string }).id;
      if (state.throwOnLayer === id) throw new Error(`layer ${id} could not be added`);
      this.layers.add(id);
      state.layerSpecs.push(layer as Record<string, unknown>);
    }

    setPaintProperty(id: string, name: string, value: unknown): void { state.paintCalls.push({ id, name, value }); }

    addImage(name: string, data: unknown): void {
      state.imageAdds.push(name);
      state.imageWrites.push({ id: name, data });
      this.images.add(name);
    }

    updateImage(name: string, data: unknown): void {
      if (!this.images.has(name)) throw new Error(`image ${name} has not been added`);
      state.imageWrites.push({ id: name, data });
    }

    removeImage(name: string): void {
      this.images.delete(name);
    }

    hasImage(name: string): boolean {
      return this.images.has(name);
    }

    getLayer(id: string): unknown {
      return this.layers.has(id) ? { id } : undefined;
    }

    isSourceLoaded(): boolean { return state.sourceLoaded; }

    setTerrain(terrain: unknown): void {
      state.terrainCalls.push(terrain);
    }

    easeTo(options: Record<string, unknown>): void {
      state.easeCalls.push(options);
    }

    moveLayer(): void {}
    removeLayer(id: string): void { this.layers.delete(id); }
    removeSource(id: string): void { this.sources.delete(id); }

    queryRenderedFeatures(
      _point: readonly [number, number] | { x: number; y: number },
      options?: { layers?: readonly string[] },
    ): readonly unknown[] {
      if (options?.layers === undefined) return state.queryFeatures;
      return state.queryFeatures.filter((hit) =>
        options.layers?.includes((hit as { layer: { id: string } }).layer.id),
      );
    }

    fitBounds(
      bounds: readonly [readonly [number, number], readonly [number, number]],
      options?: Record<string, unknown>,
    ): void {
      this.fits.push({ bounds, options });
    }

    // Like the real renderer: the style's own sources and layers go, and
    // `style.load` follows so the host can redraw the ride on it.
    setStyle(style: unknown): void {
      state.styles.push(style);
      this.resetStyle();
      this.fire("style.load");
    }

    remove(): void {
      state.removals += 1;
    }
  }

  return {
    state,
    Map: FakeMap,
    setWorkerUrl: (url: string): void => {
      state.workerUrls.push(url);
    },
  };
});

vi.mock("maplibre-gl", () => ({
  Map: fake.Map,
  setWorkerUrl: fake.setWorkerUrl,
}));

/**
 * The downloaded basemap lives behind an IndexedDB/OPFS read, so the host's
 * connectivity reaction is exercised through this seam: `null` (nothing
 * downloaded) unless a test supplies a style.
 */
const offlineBasemap = vi.hoisted(() => ({
  prepare: vi.fn<() => Promise<Record<string, unknown> | null>>(async () => null),
}));

vi.mock("@/infrastructure/map/offline-basemap", () => ({
  prepareOfflineBasemap: offlineBasemap.prepare,
}));

const OPTIONS = {
  basemap: "empty" as const,
  initialExtent: { minLon: -76, minLat: 39, maxLon: -74, maxLat: 41 },
};

const COORDINATE = { lon: -75.25, lat: 39.97 };
const ROUTE_ID = asRouteCandidateId("route_a");

function scene(overrides: Partial<MapScene> = {}): MapScene {
  return {
    mode: "plan",
    routes: [
      {
        id: ROUTE_ID,
        role: "best-ride",
        geometry: [COORDINATE, { lon: -75.1, lat: 40.0 }],
        state: "selected",
      },
    ],
    selectedRouteId: ROUTE_ID,
    points: [
      {
        id: "pt_start" as PointId,
        kind: "start",
        coordinate: COORDINATE,
        label: null,
      },
    ],
    preview: null,
    avoidAreas: [],
    roadSpans: [],
    sketch: null,
    avoidHandles: [],
    previewArea: null,
    selectedObject: null,
    ...overrides,
  };
}

function container(): HTMLElement {
  const element = document.createElement("div");
  // jsdom has no layout, so the camera-fit insets would clamp to zero on a
  // zero-sized element; the host's own clamp is what reads these.
  Object.defineProperty(element, "clientWidth", { value: 1000, configurable: true });
  Object.defineProperty(element, "clientHeight", { value: 800, configurable: true });
  document.body.appendChild(element);
  return element;
}

/** The map the most recent host created. */
function currentMap(): FakeMapInstance {
  const map = fake.state.instances[fake.state.instances.length - 1];
  if (map === undefined) throw new Error("the host never created a map");
  return map;
}

/** The colour the host last painted inside an image's body (its flat centre). */
function pillFill(id: string): [number, number, number] {
  const write = fake.state.imageWrites.filter((entry) => entry.id === id).at(-1);
  const image = write?.data as { readonly width: number; readonly height: number; readonly data: Uint8Array } | undefined;
  if (image === undefined) throw new Error(`${id} was never drawn`);
  const at = (20 * image.width + 30) * 4;
  return [image.data[at] as number, image.data[at + 1] as number, image.data[at + 2] as number];
}

/** A pointer event jsdom can dispatch; `pointerId` is set explicitly because the
 * `PointerEvent` constructor does not always carry it. */
function pointerEvent(
  type: string,
  init: { readonly x: number; readonly y: number; readonly pointerId?: number; readonly button?: number; readonly pointerType?: string },
): PointerEvent {
  const event = new PointerEvent(type, {
    clientX: init.x,
    clientY: init.y,
    button: init.button ?? 0,
    pointerType: init.pointerType ?? "mouse",
    bubbles: true,
  });
  Object.defineProperty(event, "pointerId", { value: init.pointerId ?? 1 });
  return event;
}

/** Records every intent the host emits, in order. */
function recordIntents(host: MapHost): MapIntent[] {
  const intents: MapIntent[] = [];
  host.onIntent((intent: MapIntent): void => {
    intents.push(intent);
  });
  return intents;
}

afterEach(() => {
  fake.state.instances.length = 0;
  fake.state.constructorOptions.length = 0;
  fake.state.workerUrls.length = 0;
  fake.state.constructorError = null;
  fake.state.throwOnSource = null;
  fake.state.throwOnLayer = null;
  fake.state.dataWrites.length = 0;
  fake.state.removals = 0;
  fake.state.captures = [];
  fake.state.queryFeatures = [];
  fake.state.glyphs = null;
  fake.state.imageAdds = [];
  fake.state.imageWrites.length = 0;
  fake.state.terrainCalls = [];
  fake.state.sourceLoaded = false;
  fake.state.easeCalls = [];
  fake.state.styles.length = 0;
  fake.state.basemapLayers.length = 0;
  fake.state.layerSpecs.length = 0;
  fake.state.paintCalls.length = 0;
  fake.state.center = { lng: -75.1, lat: 40.05 };
  fake.state.lightCalls.length = 0;
  fake.state.skyCalls.length = 0;
  offlineBasemap.prepare.mockReset();
  offlineBasemap.prepare.mockResolvedValue(null);
  document.body.innerHTML = "";
});

describe("MapLibreHost — the real host against a fake renderer", () => {
  it("applies and restores hike cartography for hosted and offline vector schemas", async () => {
    fake.state.basemapLayers.push(
      { id: "road-major", type: "line", source: "composite", "source-layer": "road", paint: { "line-opacity": 0.8 } },
      { id: "road-path", type: "line", source: "composite", "source-layer": "road" },
      { id: "street", type: "line", source: "openmaptiles", "source-layer": "transportation" },
      { id: "offline-roads-major", type: "line", source: "offline", "source-layer": "roads" },
      { id: "mapbox-poi", type: "symbol", source: "composite", "source-layer": "poi_label" },
      { id: "peaks", type: "symbol", source: "openmaptiles", "source-layer": "mountain_peak" },
      { id: "offline-poi", type: "symbol", source: "offline", "source-layer": "pois" },
    );
    const host = await createMapLibreHost(container(), OPTIONS);
    const map = currentMap();
    for (const layer of fake.state.basemapLayers) map.layers.add(String(layer["id"]));
    map.fire("load");
    expect(fake.state.layerSpecs.some((layer) => String(layer["id"]).startsWith("og-hike-"))).toBe(false);
    setActivityMode("hike");
    const trails = fake.state.layerSpecs.filter((layer) => String(layer["id"]).startsWith("og-hike-trails-"));
    expect(trails.map((layer) => layer["source-layer"]).sort()).toEqual(["road", "roads", "transportation"]);
    expect(fake.state.layerSpecs.filter((layer) => /^og-hike-poi-\d+$/.test(String(layer["id"])))).toHaveLength(3);
    expect(fake.state.paintCalls).toContainEqual({ id: "road-major", name: "line-opacity", value: 0.8 * 0.55 });
    expect(fake.state.paintCalls.some((call) => call.id === "road-path")).toBe(false);
    setActivityMode("ride");
    expect(fake.state.paintCalls).toContainEqual({ id: "road-major", name: "line-opacity", value: 0.8 });
    expect([...map.layers].some((id) => id.startsWith("og-hike-"))).toBe(false);
    host.dispose();
  });
  it("adds every source and overlay layer once the style loads", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();

    // Nothing is added before the style exists: MapLibre rejects a layer whose
    // source is missing, and a rejected layer never comes back.
    expect(map.sources.size).toBe(0);
    expect(element.getAttribute(MAP_BASEMAP_ATTRIBUTE)).toBe("empty");

    map.fire("load");

    expect([...map.sources.keys()].sort()).toEqual(
      [...Object.values(MAP_SOURCE_IDS)].sort(),
    );
    for (const layer of overlayLayers(DEFAULT_MAP_PALETTE)) {
      // Text layers wait for the basemap's glyphs, which this fake has none of.
      if (layer.type === "symbol" && (layer.source === MAP_SOURCE_IDS.places || layer.source === MAP_SOURCE_IDS.infoLayers || layer.source === MAP_SOURCE_IDS.routes)) continue;
      expect(map.layers.has(layer.id), layer.id).toBe(true);
    }
    expect(map.layers.has(MAP_LAYER_IDS.placeDot)).toBe(true);
    expect(map.layers.has(MAP_LAYER_IDS.searchPin)).toBe(true);
    expect(map.layers.has(MAP_LAYER_IDS.searchLabel)).toBe(true);
    expect(map.images.has("ogv-search-pin-gas")).toBe(true);
    expect(map.layers.has(MAP_LAYER_IDS.placePill)).toBe(false);
    expect(map.layers.has(MAP_LAYER_IDS.placeSelected)).toBe(false);
    // The camera is published too, which is what the browser gate clicks against.
    expect(element.getAttribute("data-map-extent")).toBeTruthy();

    host.dispose();
  });

  it("draws a planning layer only while it has something in it: each one costs memory on 3D terrain", async () => {
    const host = await createMapLibreHost(container(), OPTIONS);
    const map = currentMap();
    const shown = new Map<string, unknown>();
    Object.assign(map, { setLayoutProperty: (id: string, name: string, value: unknown) => { if (name === "visibility") shown.set(id, value); } });
    map.fire("load");
    const layersOf = (source: string): string[] => overlayLayers(DEFAULT_MAP_PALETTE).filter((layer) => layer.source === source).map((layer) => layer.id);

    host.applyScene(scene());
    for (const source of ["avoidAreas", "avoidPreview", "roadSpans", "roadSpanPreview", "sketch", "sketchDraft", "changedSpan"] as const) {
      expect(layersOf(MAP_SOURCE_IDS[source]).map((id) => shown.get(id)), source).toEqual(layersOf(MAP_SOURCE_IDS[source]).map(() => "none"));
    }
    host.applyScene(scene({ changedSpan: { coordinates: [COORDINATE, { lon: -75.1, lat: 40 }] } }));
    expect(shown.get(MAP_LAYER_IDS.changedSpan)).toBe("visible");
    expect(shown.has(MAP_LAYER_IDS.riderPosition)).toBe(false);
    host.dispose();
  });

  it("adds stretchable pill images only when the basemap exposes glyphs and restores them on style reload", async () => {
    fake.state.glyphs = "https://tiles.example/fonts/{fontstack}/{range}.pbf";
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    map.fire("load");

    // Eight pill images, the two time tags, the rider's heading arrow, the three ride pins, the
    // route's direction arrow (05 §11), four wind strength bands
    // (map-experience wave 3), six font-independent search pins and the turn arrow's head.
    // The home map's two labels, road and gravel, add one each.
    expect(map.images.size).toBe(28);
    expect(map.layers.has(MAP_LAYER_IDS.placePill)).toBe(true);
    expect(map.layers.has(MAP_LAYER_IDS.placeSelected)).toBe(true);
    expect(map.layers.has(MAP_LAYER_IDS.riderHeading)).toBe(true);
    const firstImageAdds = fake.state.imageAdds.length;

    map.resetStyle();
    map.fire("style.load");

    expect(fake.state.imageAdds).toHaveLength(firstImageAdds * 2);
    expect(map.images.size).toBe(28);
    expect(map.layers.has(MAP_LAYER_IDS.placePill)).toBe(true);
    host.dispose();
  });

  it("gives the tile-free basemap a same-origin glyph stack under the app prefix", async () => {
    const host = await createMapLibreHost(container(), { ...OPTIONS, assetBasePath: "/preview" });
    expect(fake.state.constructorOptions.at(-1)?.style).toMatchObject({
      glyphs: "/preview/basemap-assets/fonts/{fontstack}/{range}.pbf",
      sources: {},
    });
    host.dispose();
  });

  it("redraws the place pills in the new theme's colours when Day and Night switch (QA-05)", async () => {
    fake.state.glyphs = "https://tiles.example/fonts/{fontstack}/{range}.pbf";
    const root = document.documentElement;
    // Midnight: Night theme tokens on the page, the map opened at night.
    root.style.setProperty("--og-map-paper", "#131a17");
    root.style.setProperty("--og-map-ink", "#ecf1ee");
    const host = await createMapLibreHost(container(), { ...OPTIONS, basemapLook: "night" });
    const map = currentMap();
    map.fire("load");

    expect(pillFill("ogv-place-soon")).toEqual([19, 26, 23]);

    // Menu > Day: the same page, the Day theme's tokens.
    root.style.removeProperty("--og-map-paper");
    root.style.removeProperty("--og-map-ink");
    host.setBasemapLook?.("map");

    // The pill's paper is the Day paper, so the Day ink text drawn on it reads.
    expect(pillFill("ogv-place-soon")).toEqual([251, 249, 244]);
    const fill = pillFill("ogv-place-soon");
    expect(contrastRatio(`#${fill.map((value) => value.toString(16).padStart(2, "0")).join("")}`, DEFAULT_MAP_PALETTE.ink)).toBeGreaterThanOrEqual(4.5);
    host.dispose();
  });

  it("adds each picture layer once, and says when one didn't load", async () => {
    const host = await createMapLibreHost(container(), OPTIONS);
    const map = currentMap();
    map.fire("load");
    const states: string[] = [];
    host.onLayerStatus?.(({ layerId, state }) => states.push(`${layerId} ${state}`));
    const show = (now: number, ...on: readonly MapLayerId[]) => host.applyScene(scene({ infoLayers: { features: [], trafficFlowTiles: null, selectedId: null, visible: on, overlays: rasterOverlays(on, now) } }));
    show(0, "lightning");
    show(0, "lightning", "usgs-topo");
    show(0, "lightning", "usgs-topo", "snow-depth");
    fake.state.tileWrites.length = 0;
    show(3_600_000, "lightning", "usgs-topo", "snow-depth");
    expect(fake.state.tileWrites.map(({ source }) => source)).toEqual(["ogv-lightning"]);
    fake.state.tileWrites.length = 0;
    for (const id of ["ogv-usgs-topo", "ogv-snow-depth", "ogv-lightning"]) expect(map.layers.has(id), id).toBe(true);
    expect(map.layers.has("ogv-geology")).toBe(false);
    map.fire("error", { sourceId: "ogv-lightning", tile: { z: 6 }, error: new Error("503") });
    map.fire("sourcedata", { sourceId: "ogv-lightning", tile: {} });
    map.fire("error", { sourceId: "ogv-lightning", error: new Error("no tile") });
    expect(states).toEqual(["lightning unavailable", "lightning ready"]);
    host.dispose();
  });

  it("draws standalone hillshade without raising ground or moving the camera", async () => {
    const host = await createMapLibreHost(container(), OPTIONS);
    const map = currentMap();
    map.fire("load");
    host.applyScene(scene({ infoLayers: { features: [], trafficFlowTiles: null, selectedId: null, visible: ["hillshade"] } }));
    expect(map.sources.get("og-terrain-dem")).toMatchObject({ type: "raster-dem", encoding: "terrarium" });
    expect(map.layers.has("og-terrain-hillshade")).toBe(true);
    expect(fake.state.terrainCalls.at(-1)).toBeNull();
    expect(fake.state.easeCalls).toEqual([]);
    host.dispose();
  });

  it("aims standalone hillshade from the sun but leaves a flat map's light alone", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-21T21:00:00Z") });
    try {
      const host = await createMapLibreHost(container(), OPTIONS);
      const map = currentMap();
      map.fire("load");
      host.applyScene(scene({ infoLayers: { features: [], trafficFlowTiles: null, selectedId: null, visible: ["hillshade"] } }));

      const sun = solarPositionAt({ lat: 40.05, lon: -75.1 }, Date.parse("2026-06-21T21:00:00Z"));
      const direction = fake.state.paintCalls.find((call) => call.name === "hillshade-illumination-direction");
      expect(direction?.id).toBe("og-terrain-hillshade");
      expect(Number(direction?.value)).toBeCloseTo((sun as { azimuth: number }).azimuth, 4);
      expect(
        fake.state.paintCalls.find((call) => call.name === "hillshade-illumination-anchor")?.value,
      ).toBe("map");
      // No terrain, so the style's own flat light stays: relief is lit, ground is not modelled.
      expect(fake.state.lightCalls.at(-1)).toEqual(DEFAULT_LIGHT);
      host.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lights tilted terrain and its sky from the sun over the map's centre", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-21T21:00:00Z") });
    try {
      const element = container();
      const host = await createMapLibreHost(element, OPTIONS);
      const map = currentMap();
      map.fire("load");
      host.setTerrain3d?.(true);

      const sun = solarPositionAt({ lat: 40.05, lon: -75.1 }, Date.parse("2026-06-21T21:00:00Z"));
      expect(sun).not.toBeNull();
      const { azimuth, altitude } = sun as { azimuth: number; altitude: number };

      const light = fake.state.lightCalls.at(-1);
      expect(light?.["anchor"]).toBe("map");
      const position = light?.["position"] as readonly number[];
      expect(position[1]).toBeCloseTo(azimuth, 4);
      expect(position[2]).toBeCloseTo(90 - altitude, 4);
      // The sky came from the same altitude: a midday blue at this hour.
      expect(fake.state.skyCalls.at(-1)).toMatchObject({ "sky-color": "#8fbfe0" });
      // The machine-readable hour, for a gate or a report.
      expect(element.getAttribute(MAP_SUN_ATTRIBUTE)).toBe(
        `${azimuth.toFixed(1)},${altitude.toFixed(1)},${sunToneAt(altitude)}`,
      );
      host.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-reads the sun as the clock moves on and after a long pan", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-21T21:00:00Z") });
    try {
      const element = container();
      const host = await createMapLibreHost(element, OPTIONS);
      const map = currentMap();
      map.fire("load");
      host.setTerrain3d?.(true);

      const first = fake.state.lightCalls.at(-1)?.["position"] as readonly number[];
      const writes = fake.state.lightCalls.length;

      // Sunset is hours away, but two minutes still moves the bearing westward.
      vi.advanceTimersByTime(120_000);
      expect(fake.state.lightCalls.length).toBeGreaterThan(writes);
      const later = fake.state.lightCalls.at(-1)?.["position"] as readonly number[];
      expect(later[1]).toBeGreaterThan(first[1] as number);

      // A pan north is a different sun over the ground now on screen.
      fake.state.center = { lng: -75.1, lat: 42.5 };
      map.fire("moveend");
      const panned = fake.state.lightCalls.at(-1)?.["position"] as readonly number[];
      const expected = solarPositionAt({ lat: 42.5, lon: -75.1 }, Date.now());
      expect(panned[1]).toBeCloseTo((expected as { azimuth: number }).azimuth, 4);
      expect(panned[2]).toBeCloseTo(90 - (expected as { altitude: number }).altitude, 4);
      // Further north at the same instant: a lower sun, so a more grazing polar angle.
      expect(panned[2]).toBeGreaterThan(later[2] as number);
      host.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops the sun clock when the map is disposed", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-21T21:00:00Z") });
    try {
      const host = await createMapLibreHost(container(), OPTIONS);
      const map = currentMap();
      map.fire("load");
      host.setTerrain3d?.(true);
      const writes = fake.state.lightCalls.length;

      host.dispose();
      vi.advanceTimersByTime(600_000);

      expect(fake.state.lightCalls.length).toBe(writes);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drifts the wind arrows only while motion is allowed", async () => {
    const windScene = scene({
      infoLayers: {
        features: [{
          id: "wind:-75.200,40.100",
          layerId: "wind",
          name: "W 18 mph",
          detail: "Gusts 32 mph",
          weight: 18,
          wind: { speedMph: 18, gustMph: 32, fromDegrees: 250 },
          geometry: { type: "Point", coordinates: [-75.2, 40.1] },
        }],
        trafficFlowTiles: null,
        selectedId: null,
        visible: ["wind"],
      },
    });
    const drifting = fake.state.paintCalls.filter((call) => call.id === "ogv-info-wind-arrow" && call.name === "icon-translate");

    const still = await createMapLibreHost(container(), { ...OPTIONS, reducedMotion: true });
    const stillMap = currentMap();
    stillMap.fire("load");
    still.applyScene(windScene);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(fake.state.paintCalls.filter((call) => call.id === "ogv-info-wind-arrow" && call.name === "icon-translate")).toHaveLength(0);
    still.dispose();

    const moving = await createMapLibreHost(container(), OPTIONS);
    const movingMap = currentMap();
    movingMap.fire("load");
    moving.applyScene(windScene);
    await vi.waitFor(() => expect(
      fake.state.paintCalls.filter((call) => call.id === "ogv-info-wind-arrow" && call.name === "icon-translate").length,
    ).toBeGreaterThan(drifting.length));
    moving.dispose();
    // Disposing stops the loop: nothing keeps writing paint on a dead map.
    const settled = fake.state.paintCalls.length;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(fake.state.paintCalls.length).toBe(settled);
  });

  it("keeps an active terrain mesh across scene updates and tilts only on a toggle", async () => {
    const host = await createMapLibreHost(container(), OPTIONS);
    const map = currentMap();
    map.fire("load");
    host.setTerrain3d?.(true);
    const calls = fake.state.terrainCalls.length;
    host.applyScene(scene());
    host.applyScene(scene({ infoLayers: { features: [], trafficFlowTiles: null, selectedId: null, visible: ["terrain-3d"] } }));
    expect(fake.state.terrainCalls).toHaveLength(calls);
    expect(fake.state.easeCalls).toContainEqual(expect.objectContaining({ pitch: 40 }));
    host.setTerrain3d?.(false);
    expect(fake.state.easeCalls.at(-1)).toMatchObject({ pitch: 0 });
    host.dispose();
  });

  it("rides toward a horizon over 3D hills, and gives the planner its own sky and route colour back", async () => {
    const element = container();
    const host = await createMapLibreHost(element, { ...OPTIONS, basemap: "openfreemap" });
    const map = currentMap();
    map.fire("style.load");
    map.fire("load");
    const sky = () => fake.state.skyCalls.at(-1) as Record<string, unknown>;
    const route = () => fake.state.paintCalls.filter((call) => call.id === "ogv-route-selected" && call.name === "line-color").at(-1)?.value;
    host.setTerrain3d?.(true);
    host.applyScene(scene());
    const planner = sky();
    host.applyScene(scene({ mode: "ride" }));
    expect(sky()["horizon-fog-blend"]).toBe(0.94);
    expect(planner["horizon-fog-blend"]).not.toBe(0.94);
    expect(element.style.getPropertyValue("--og-ride-fade")).toBe("none");
    expect((map as unknown as { getLayer(id: string): unknown }).getLayer("ogv-ride-shadow")).toBeDefined();
    const riding = route();
    const camera = { center: { lat: 40, lon: -75 }, zoom: 16, pitch: 60, hillPitch: 74, bearing: 0 };
    host.followCamera?.(camera, { top: 0, right: 0, bottom: 0, left: 0 });
    expect(fake.state.easeCalls.at(-1)).toMatchObject({ pitch: 74 });
    host.setTerrain3d?.(false);
    host.applyScene(scene({ mode: "ride" }));
    expect(element.style.getPropertyValue("--og-ride-fade")).toBe("");
    host.followCamera?.(camera, { top: 0, right: 0, bottom: 0, left: 0 });
    expect(fake.state.easeCalls.at(-1)).toMatchObject({ pitch: 60 });
    host.setTerrain3d?.(true);
    host.applyScene(scene());
    expect(sky()["horizon-fog-blend"]).toBe(planner["horizon-fog-blend"]);
    expect((map as unknown as { getLayer(id: string): unknown }).getLayer("ogv-ride-shadow")).toBeUndefined();
    expect(route()).not.toBe(riding);
    host.dispose();
  });

  it("acknowledges DEM content and keeps a tile failure unavailable even when metadata finishes", async () => {
    const host = await createMapLibreHost(container(), OPTIONS);
    const updates: { layerId: string; state: string }[] = [];
    host.onLayerStatus?.((status) => updates.push(status));
    const map = currentMap();
    map.fire("load");
    host.applyScene(scene({ infoLayers: { features: [], trafficFlowTiles: null, selectedId: null, visible: ["hillshade"] } }));
    expect(updates.at(-1)).toEqual({ layerId: "hillshade", state: "loading" });
    fake.state.sourceLoaded = false;
    map.fire("sourcedata", { sourceId: "og-terrain-dem", sourceDataType: "metadata" });
    expect(updates.at(-1)?.state).toBe("loading");
    // MapLibre reports DEM tile loads without a `content` type.
    fake.state.sourceLoaded = true;
    map.fire("sourcedata", { sourceId: "og-terrain-dem" });
    expect(updates.at(-1)?.state).toBe("ready");
    map.fire("error", { sourceId: "og-terrain-dem", error: new Error("DEM tile failed") });
    map.fire("sourcedata", { sourceId: "og-terrain-dem", sourceDataType: "content" });
    expect(updates.at(-1)?.state).toBe("unavailable");
    host.dispose();
  });

  it("marks drawn relief ready on idle, and a slow-but-loaded DEM ready instead of unavailable", async () => {
    vi.useFakeTimers();
    try {
      const host = await createMapLibreHost(container(), OPTIONS);
      const updates: { layerId: string; state: string }[] = [];
      host.onLayerStatus?.((status) => updates.push(status));
      const map = currentMap();
      map.fire("load");
      fake.state.sourceLoaded = false;
      host.applyScene(scene({ infoLayers: { features: [], trafficFlowTiles: null, selectedId: null, visible: ["hillshade"] } }));
      expect(updates.at(-1)?.state).toBe("loading");
      fake.state.sourceLoaded = true;
      vi.advanceTimersByTime(15_000);
      expect(updates.at(-1)).toEqual({ layerId: "hillshade", state: "ready" });
      host.dispose();

      const second = await createMapLibreHost(container(), OPTIONS);
      const seen: { layerId: string; state: string }[] = [];
      second.onLayerStatus?.((status) => seen.push(status));
      const other = currentMap();
      other.fire("load");
      fake.state.sourceLoaded = false;
      second.applyScene(scene({ infoLayers: { features: [], trafficFlowTiles: null, selectedId: null, visible: ["hillshade"] } }));
      fake.state.sourceLoaded = true;
      other.fire("idle");
      expect(seen.at(-1)?.state).toBe("ready");
      second.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reuses an unchanged radar frame and removes it when the layer clears", async () => {
    const host = await createMapLibreHost(container(), OPTIONS);
    const map = currentMap();
    map.fire("load");
    const infoLayers = { features: [], trafficFlowTiles: null, selectedId: null, visible: ["weather-radar" as const], rasters: [{ layerId: "weather-radar" as const, url: "data:image/png;base64,test", attribution: "NOAA / IEM", bounds: { west: -76, south: 40, east: -75, north: 41 } }] };
    host.applyScene(scene({ infoLayers }));
    const source = map.sources.get("ogv-radar");
    expect(source).toMatchObject({ type: "image", coordinates: [[-76, 41], [-75, 41], [-75, 40], [-76, 40]] });
    // MapLibre 6 rejects unknown image-source properties ("attribution"); the
    // provenance lives in the layer panel instead.
    expect(Object.keys(source as object).sort()).toEqual(["coordinates", "type", "url"]);
    host.applyScene(scene({ infoLayers }));
    expect(map.sources.get("ogv-radar")).toBe(source);
    map.resetStyle();
    map.fire("style.load");
    expect(map.layers.has("ogv-radar")).toBe(true);
    host.applyScene(scene());
    expect(map.sources.has("ogv-radar")).toBe(false);
    host.dispose();
  });

  it("draws one rain radar frame, swaps it in place, and clears it with the layer", async () => {
    const host = await createMapLibreHost(container(), OPTIONS);
    const map = currentMap();
    map.fire("load");

    const withRadar = (radarTiles: string | null) => scene({
      infoLayers: { features: [], trafficFlowTiles: null, radarTiles, selectedId: null, visible: ["weather-radar"] },
    });
    const first = "https://tilecache.rainviewer.com/v2/radar/1/256/{z}/{x}/{y}/2/1_1.png";
    host.applyScene(withRadar(first));
    const source = map.sources.get("ogv-radar-tiles");
    expect(source).toMatchObject({ type: "raster", tiles: [first], tileSize: 256, maxzoom: 7, attribution: "RainViewer" });
    expect(map.layers.has("ogv-radar-tiles")).toBe(true);
    // Same frame again: no re-upload, no new source.
    host.applyScene(withRadar(first));
    expect(map.sources.get("ogv-radar-tiles")).toBe(source);
    expect(fake.state.tileWrites).toEqual([]);
    // The next frame replaces the tiles on the same source.
    const second = "https://tilecache.rainviewer.com/v2/radar/2/256/{z}/{x}/{y}/2/1_1.png";
    host.applyScene(withRadar(second));
    expect(map.sources.get("ogv-radar-tiles")).toBe(source);
    expect(fake.state.tileWrites).toEqual([{ source: "ogv-radar-tiles", tiles: [second] }]);
    // A style rebuild must redraw it rather than assume the old frame survived.
    map.resetStyle();
    map.fire("style.load");
    expect(map.layers.has("ogv-radar-tiles")).toBe(true);
    host.applyScene(withRadar(null));
    expect(map.sources.has("ogv-radar-tiles")).toBe(false);
    expect(map.layers.has("ogv-radar-tiles")).toBe(false);
    host.dispose();
  });

  it("tilts terrain without changing the selected center or zoom", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    map.fire("load");

    host.setTerrain3d?.(true);

    expect(map.sources.get("og-terrain-dem")).toMatchObject({
      type: "raster-dem",
      encoding: "terrarium",
    });
    expect(fake.state.terrainCalls.at(-1)).toEqual({
      source: "og-terrain-dem",
      exaggeration: 1.1,
    });
    expect(fake.state.easeCalls).toEqual([expect.objectContaining({ pitch: 40 })]);

    host.setTerrain3d?.(false);

    expect(fake.state.terrainCalls.at(-1)).toBeNull();
    expect(fake.state.easeCalls.at(-1)).toMatchObject({ pitch: 0 });

    host.dispose();
  });

  it("registers the vendored worker at the normalized asset path", async () => {
    const element = container();
    const host = await createMapLibreHost(element, { ...OPTIONS, assetBasePath: "ogv/" });

    // A prefix without its leading slash is the shape that silently 404s in a
    // deployment; the host must join a root-relative URL (4.0 review finding 2).
    expect(fake.state.workerUrls.at(-1)).toBe(
      "/ogv/vendor/maplibre/maplibre-gl-worker.mjs",
    );

    host.dispose();
  });

  it("serves the worker from the origin root when no prefix is set", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);

    expect(fake.state.workerUrls.at(-1)).toBe("/vendor/maplibre/maplibre-gl-worker.mjs");

    host.dispose();
  });

  it("holds a scene until the style is ready, then applies it once", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();

    host.applyScene(scene());
    expect(fake.state.dataWrites).toHaveLength(0);

    map.fire("load");

    const written = fake.state.dataWrites.map((entry) => entry.source);
    expect(written).toContain(MAP_SOURCE_IDS.routes);
    expect(written).toContain(MAP_SOURCE_IDS.points);
    expect(element.getAttribute(MAP_SCENE_ATTRIBUTE)).toContain("routes:1");
    expect(element.getAttribute(MAP_SCENE_ATTRIBUTE)).toContain("points:1");
    expect(element.getAttribute(MAP_SCENE_ATTRIBUTE)).toContain(`selected:${ROUTE_ID}`);

    host.dispose();
  });

  it("counts distinct route identities separately from their drawn progress segments", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    currentMap().fire("load");
    const selected = scene().routes[0]!;
    const routes: MapScene["routes"] = [selected, { ...selected, state: "travelled" }];

    host.applyScene(scene({ routes }));
    expect(element.getAttribute(MAP_SCENE_ATTRIBUTE)).toContain("routes:2,uniqueRoutes:1,");

    host.applyScene(scene({
      routes: [...routes, { ...selected, id: asRouteCandidateId("return-preview"), state: "preview" }],
    }));
    expect(element.getAttribute(MAP_SCENE_ATTRIBUTE)).toContain("routes:3,uniqueRoutes:2,");

    host.dispose();
  });

  it("adds a selected search name image with no map glyph service", async () => {
    const context = {
      measureText: (value: string) => ({ width: value.length * 7 }),
      scale: vi.fn(), beginPath: vi.fn(), roundRect: vi.fn(), fill: vi.fn(), stroke: vi.fn(), fillText: vi.fn(),
      getImageData: (_x: number, _y: number, width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    };
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
    const host = await createMapLibreHost(container(), OPTIONS);
    const map = currentMap();
    map.fire("load");
    try {
      host.applyScene(scene({ places: [{ id: asPlaceId("search:wawa"), kind: "search", glyph: "gas", coordinate: COORDINATE, pill: "Wawa Gas", tone: "soon", priority: 1000, selected: true }] }));
      expect(map.images.has("ogv-search-name:Wawa Gas")).toBe(true);
      expect(map.layers.has(MAP_LAYER_IDS.searchPin)).toBe(true);
      expect(map.layers.has(MAP_LAYER_IDS.searchLabel)).toBe(true);
      expect(context.fillText).toHaveBeenCalledWith("Wawa Gas", 38, 15);
      expect(map.layers.has(MAP_LAYER_IDS.placeSelected)).toBe(false);
    } finally { host.dispose(); canvas.mockRestore(); }
  });

  it("updates the places source without re-uploading routes", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    map.fire("load");
    host.applyScene(scene());
    fake.state.dataWrites.length = 0;

    host.applyScene(scene({
      places: [{
        id: asPlaceId("hh:venue-1"),
        kind: "happy_hour",
        coordinate: COORDINATE,
        pill: "$3 · til 10p",
        tone: "live",
        priority: 325,
        selected: false,
      }],
    }));

    expect(fake.state.dataWrites.map((entry) => entry.source)).toEqual([MAP_SOURCE_IDS.places]);

    host.dispose();
  });

  it("re-sets only the source a selection change can affect", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    map.fire("load");
    host.applyScene(scene());
    fake.state.dataWrites.length = 0;

    // Selecting the stop re-writes the points source only: the highlight is a
    // feature property, so re-uploading the route geometry would be waste.
    host.applyScene(
      scene({ selectedObject: { kind: "stop", stopId: "stop_1" as never } }),
    );

    expect(fake.state.dataWrites.map((entry) => entry.source)).toEqual([
      MAP_SOURCE_IDS.points,
    ]);

    host.dispose();
  });

  it("draws the changed-span emphasis from its own source and retracts it at its deadline (05 §12)", async () => {
    vi.useFakeTimers();
    try {
      const element = container();
      const host = await createMapLibreHost(element, OPTIONS);
      const map = currentMap();
      map.fire("load");
      fake.state.dataWrites.length = 0;
      const untilIso = new Date(Date.now() + 5_000).toISOString();

      host.applyScene(
        scene({
          changedSpan: {
            coordinates: [COORDINATE, { lon: -75.1, lat: 40.0 }],
            untilIso,
          },
        }),
      );

      const write = fake.state.dataWrites.find(
        (entry) => entry.source === MAP_SOURCE_IDS.changedSpan,
      );
      expect(write).toBeDefined();
      expect(JSON.stringify(write?.data)).toContain("LineString");
      expect(element.getAttribute(MAP_SCENE_ATTRIBUTE)).toContain("changedSpan:1");
      // The emphasis is drawn above the selected route it annotates.
      expect(map.layers.has(MAP_LAYER_IDS.changedSpan)).toBe(true);
      const drawn = [...map.layers];
      expect(drawn.indexOf(MAP_LAYER_IDS.changedSpan)).toBeGreaterThan(
        drawn.indexOf(MAP_LAYER_IDS.routeSelected),
      );

      // The interval is the renderer's too: with no new scene at all, the emphasis
      // is retracted when its deadline passes, and the attribute stops claiming it.
      vi.advanceTimersByTime(5_500);
      expect(element.getAttribute(MAP_SCENE_ATTRIBUTE)).toContain("changedSpan:0");
      const emptied = fake.state.dataWrites
        .filter((entry) => entry.source === MAP_SOURCE_IDS.changedSpan)
        .pop();
      expect(JSON.stringify(emptied?.data)).toContain('"features":[]');

      host.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes how much of the drawn scene is the previous answer (04 §9, §21)", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    map.fire("load");

    host.applyScene(
      scene({
        routes: [
          { id: ROUTE_ID, role: "best-ride", geometry: [COORDINATE, { lon: -75.1, lat: 40.0 }], state: "previous" },
          { id: asRouteCandidateId("route_b"), role: null, geometry: [COORDINATE, { lon: -75.05, lat: 40.02 }], state: "previous" },
        ],
      }),
    );

    const attribute = element.getAttribute(MAP_SCENE_ATTRIBUTE) ?? "";
    expect(attribute).toContain("previous:2");
    // Nothing is drawn as the rider's answer, so nothing is reported as selected.
    expect(attribute).toContain("selected:none");

    host.dispose();
  });

  it("draws nothing new when the scene did not change", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    map.fire("load");
    host.applyScene(scene());
    fake.state.dataWrites.length = 0;

    host.applyScene(scene());

    expect(fake.state.dataWrites).toHaveLength(0);

    host.dispose();
  });

  it("fits the camera with the measured insets, not a fixed reservation", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    map.fire("load");

    host.fitBounds(
      { minLon: -75.3, minLat: 39.9, maxLon: -74.9, maxLat: 40.2 },
      { top: 40, right: 0, bottom: 240, left: 12 },
    );

    const fit = map.fits.at(-1);
    expect(fit).toBeDefined();
    expect(fit?.options).toMatchObject({
      padding: { top: 40, right: 0, bottom: 240, left: 12 },
      maxZoom: 15,
    });

    host.dispose();
  });

  it("frames the same ride again when the phone is turned, unless the rider moved the map", async () => {
    const element = container();
    let size = { width: 390, height: 844 };
    Object.defineProperty(element, "clientWidth", { get: () => size.width });
    Object.defineProperty(element, "clientHeight", { get: () => size.height });
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    map.fire("load");
    const ride = { minLon: -75.3, minLat: 39.9, maxLon: -74.9, maxLat: 40.2 };
    host.fitBounds(ride, { top: 32, right: 72, bottom: 40, left: 440 });
    // Asked for on the old, narrow shape: the panel's room could not be left.
    const narrow = (map.fits.at(-1)?.options as { padding: { left: number } }).padding.left;
    expect(narrow).toBeLessThan(440);

    const before = map.fits.length;
    size = { width: 844, height: 390 };
    map.fire("resize");
    expect(map.fits).toHaveLength(before + 1);
    expect(map.fits.at(-1)).toMatchObject({ bounds: [[ride.minLon, ride.minLat], [ride.maxLon, ride.maxLat]], options: { padding: { left: 440, right: 72 } } });

    map.fire("movestart", { originalEvent: { type: "pointerdown" } });
    size = { width: 390, height: 844 };
    map.fire("resize");
    expect(map.fits).toHaveLength(before + 1);
    host.dispose();
  });

  it("takes over a container that already has a map instead of stacking a second", async () => {
    const element = container();
    const first = await createMapLibreHost(element, OPTIONS);
    const second = await createMapLibreHost(element, OPTIONS);

    expect(fake.state.removals).toBe(1);
    first.dispose();
    expect(fake.state.removals).toBe(1);

    second.dispose();
    expect(fake.state.removals).toBe(2);
  });

  it("disposes idempotently and clears its published attributes", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    map.fire("load");

    host.dispose();
    host.dispose();

    expect(fake.state.removals).toBe(1);
    expect(element.getAttribute("data-map-extent")).toBeNull();
    expect(element.getAttribute("data-map-camera")).toBeNull();
  });
});

describe("MapLibreHost — renderer failures are never silent (4.0 review finding 1)", () => {
  async function loaded(): Promise<{
    readonly element: HTMLElement;
    readonly host: Awaited<ReturnType<typeof createMapLibreHost>>;
    readonly map: FakeMapInstance;
  }> {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    map.fire("load");
    return { element, host, map };
  }

  it("translates a renderer error event into a machine-readable attribute", async () => {
    const { element, host, map } = await loaded();
    const errors: unknown[] = [];
    host.onError?.((error) => errors.push(error));

    map.fire("error", { error: new Error("Failed to load style: fetch failed") });

    expect(element.getAttribute(MAP_ERROR_ATTRIBUTE)).toBe("style");
    expect(errors).toEqual([{ kind: "style", detail: "Failed to load style: fetch failed" }]);
    // 05 §22: the map is not blanked and nothing claims the ride is gone.
    expect(element.getAttribute(MAP_BASEMAP_ATTRIBUTE)).toBe("empty");

    host.dispose();
  });

  it("names the source of a source or tile failure and accumulates kinds", async () => {
    const { element, host, map } = await loaded();

    map.fire("error", { error: new Error("anything"), sourceId: MAP_SOURCE_IDS.routes });
    expect(element.getAttribute(MAP_ERROR_ATTRIBUTE)).toBe("source");

    map.fire("error", {
      error: new Error("anything"),
      sourceId: MAP_SOURCE_IDS.routes,
      tile: { x: 1, y: 2, z: 3 },
    });
    // Sorted and de-duplicated, so the attribute is a stable set, not a log.
    expect(element.getAttribute(MAP_ERROR_ATTRIBUTE)).toBe("source,tile");

    host.dispose();
  });

  it("reports each failure kind once, however many times it repeats", async () => {
    const { host, map } = await loaded();
    const errors: unknown[] = [];
    host.onError?.((error) => errors.push(error));

    map.fire("error", { error: new Error("worker failed") });
    map.fire("error", { error: new Error("worker failed again") });

    // The attribute accumulates kinds; the listener hears each kind once, so a
    // retrying renderer cannot re-render the notice on every frame.
    expect(errors).toEqual([{ kind: "worker", detail: "worker failed" }]);

    host.dispose();
  });

  it("reports a source that cannot be added instead of dropping it silently", async () => {
    fake.state.throwOnSource = MAP_SOURCE_IDS.routes;
    const { element, host, map } = await loaded();

    // The other sources still exist: one bad source must not take the rest down.
    expect(map.sources.has(MAP_SOURCE_IDS.points)).toBe(true);
    expect(map.sources.has(MAP_SOURCE_IDS.routes)).toBe(false);
    expect(element.getAttribute(MAP_ERROR_ATTRIBUTE)).toBe("source");

    host.dispose();
  });

  it("marks only the layer that failed", async () => {
    fake.state.throwOnLayer = MAP_LAYER_IDS.routeSelected;
    const { element, host, map } = await loaded();

    expect(map.layers.has(MAP_LAYER_IDS.routeAlternative)).toBe(true);
    expect(map.layers.has(MAP_LAYER_IDS.routeSelected)).toBe(false);
    expect(element.getAttribute(MAP_LAYER_ERROR_ATTRIBUTE)).toBe(
      MAP_LAYER_IDS.routeSelected,
    );

    host.dispose();
  });

  it("clears the layer error when no layer fails", async () => {
    const { element, host } = await loaded();

    expect(element.getAttribute(MAP_LAYER_ERROR_ATTRIBUTE)).toBeNull();

    host.dispose();
  });

  it("returns a degraded host when the renderer cannot start at all", async () => {
    fake.state.constructorError = new Error("Failed to initialize WebGL2 context");
    const element = container();

    const host = await createMapLibreHost(element, OPTIONS);

    expect(element.getAttribute(MAP_ERROR_ATTRIBUTE)).toBe("webgl-unavailable");
    // The notice must not wait for a future event that will never come.
    const errors: unknown[] = [];
    host.onError?.((error) => errors.push(error));
    expect(errors).toEqual([{ kind: "webgl-unavailable", detail: null }]);
    // Every method stays a no-op, so the planner keeps working without a canvas.
    expect(() => host.applyScene(scene())).not.toThrow();
    host.dispose();
    expect(element.getAttribute(MAP_ERROR_ATTRIBUTE)).toBeNull();
  });

  it("classifies the payloads MapLibre actually sends", () => {
    // The pure classifier, pinned: this is the table the attribute contract rests
    // on, and it is deliberately ordered (named source before message).
    expect(classifyMapError({ error: new Error("Failed to load style") })).toEqual({
      kind: "style",
      detail: "Failed to load style",
    });
    expect(classifyMapError({ error: new Error("worker blew up") })).toEqual({
      kind: "worker",
      detail: "worker blew up",
    });
    expect(classifyMapError({ error: "boom", sourceId: "ogv-points" })).toEqual({
      kind: "source",
      detail: "ogv-points",
    });
    expect(
      classifyMapError({ error: new Error("x"), sourceId: "ogv-points", tile: {} }),
    ).toEqual({ kind: "tile", detail: "ogv-points" });
    expect(classifyMapError({ error: new Error("tile 404") })).toEqual({
      kind: "tile",
      detail: "tile 404",
    });
    expect(classifyMapError({ error: new Error("geojson source failed") })).toEqual({
      kind: "source",
      detail: "geojson source failed",
    });
    expect(classifyMapError({ error: new Error("something else") })).toEqual({
      kind: "renderer",
      detail: "something else",
    });
    // Nothing to report: no error object at all.
    expect(classifyMapError({})).toBeNull();
    expect(classifyMapError(null)).toBeNull();
    expect(classifyMapError("not an event")).toBeNull();
  });
});

describe("MapLibreHost — the pointer stream belongs to a drawing tool (05 §4)", () => {
  async function loaded(): Promise<{
    readonly element: HTMLElement;
    readonly host: Awaited<ReturnType<typeof createMapLibreHost>>;
    readonly map: FakeMapInstance;
    readonly intents: MapIntent[];
  }> {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    map.fire("load");
    return { element, host, map, intents: recordIntents(host) };
  }

  // MapLibre queries use canvas pixels; DOM pointers use client pixels. The
  // selected line runs through the pin and the (wrong) untranslated query box.
  describe.each([
    ["start", MAP_LAYER_IDS.pointStart, { kind: "point", pointId: "pt_start" }],
    ["finish", MAP_LAYER_IDS.pointFinish, { kind: "point", pointId: "pt_finish" }],
    ["stop", MAP_LAYER_IDS.pointStop, { kind: "stop", stopId: "stop_1" }],
    ["shaping", MAP_LAYER_IDS.pointShaping, { kind: "point", pointId: "shaping_1" }],
  ] as const)("%s pin over the selected line", (kind, layerId, ref) => {
    it.each(["mouse", "pen", "touch"])("grabs the pin within its radius on an offset canvas with %s", async (pointerType) => {
      vi.useFakeTimers();
      let cleanup: MapHost | undefined;
      try {
        const { host, map, intents } = await loaded();
        cleanup = host;
        const id = ref.kind === "stop" ? ref.stopId : ref.pointId;
        host.applyScene(scene({ points: [{ id: id as PointId, kind, coordinate: COORDINATE, label: null }] }));
        const left = 64;
        const top = 96;
        vi.spyOn(map.getCanvas(), "getBoundingClientRect").mockReturnValue(new DOMRect(left, top, 1000, 800));
        const pin = { x: 100, y: 150 };
        const query = vi.fn((geometry: readonly [number, number] | readonly [readonly [number, number], readonly [number, number]], options: { layers: readonly string[] }) => {
          const box = typeof geometry[0] === "number"
            ? [geometry, geometry] as readonly (readonly [number, number])[]
            : geometry as readonly (readonly [number, number])[];
          const onPin = box[0]![0] <= pin.x && box[1]![0] >= pin.x && box[0]![1] <= pin.y && box[1]![1] >= pin.y;
          return [
            ...(onPin ? [{ layer: { id: layerId }, properties: { id } }] : []),
            { layer: { id: MAP_LAYER_IDS.routeSelected }, properties: { id: ROUTE_ID } },
          ].filter((hit) => options.layers.includes(hit.layer.id));
        });
        Object.assign(map, { queryRenderedFeatures: query, project: () => pin });
        const canvas = map.getCanvasContainer();
        // A near miss still belongs to the pin, even with the line underneath.
        const press = { x: left + pin.x + 17, y: top + pin.y, pointerType };
        canvas.dispatchEvent(pointerEvent("pointerdown", press));
        if (pointerType === "touch") {
          vi.advanceTimersByTime(299);
          expect(intents).toEqual([]);
          vi.advanceTimersByTime(1);
        }
        expect(intents).toEqual([{ type: "pointer-down", pointerId: 1, coordinate: COORDINATE, ref }]);
        expect(query).toHaveBeenCalledWith([[99, 132], [135, 168]], { layers: expect.arrayContaining([layerId]) });
        canvas.dispatchEvent(pointerEvent("pointermove", { ...press, x: press.x + 80 }));
        canvas.dispatchEvent(pointerEvent("pointerup", { ...press, x: press.x + 80 }));
        expect(intents.map((intent) => intent.type)).toEqual(["pointer-down", "pointer-move", "pointer-up", "gesture-commit"]);
      } finally { cleanup?.dispose(); vi.useRealTimers(); }
    });
  });

  it.each(["touch", "mouse"])("keeps a near-miss click on its grabbed %s pin", async (pointerType) => {
    vi.useFakeTimers();
    try {
      const { host, map, intents } = await loaded();
      fake.state.queryFeatures = [{ layer: { id: MAP_LAYER_IDS.pointFinish }, properties: { id: "pt_finish" } }];
      const canvas = map.getCanvasContainer();
      canvas.dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10, pointerType }));
      if (pointerType === "touch") vi.advanceTimersByTime(300);
      fake.state.queryFeatures = [];
      canvas.dispatchEvent(pointerEvent("pointerup", { x: 12, y: 10, pointerType }));
      expect(intents.filter((intent) => intent.type.endsWith("click"))).toEqual([
        { type: "object-click", coordinate: COORDINATE, ref: { kind: "point", pointId: "pt_finish" } },
      ]);
      host.dispose();
    } finally { vi.useRealTimers(); }
  });

  it.each(["zoomend", "rotateend", "pitchend"])("consumes releases during the %s quiet window", async (event) => {
    vi.useFakeTimers();
    try {
      const { host, map, intents } = await loaded();
      const canvas = map.getCanvasContainer();
      canvas.dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
      map.fire(event, { originalEvent: {} });
      vi.advanceTimersByTime(299);
      canvas.dispatchEvent(pointerEvent("pointerup", { x: 10, y: 10 }));
      expect(intents).toEqual([]);
      vi.advanceTimersByTime(1);
      canvas.dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
      canvas.dispatchEvent(pointerEvent("pointerup", { x: 10, y: 10 }));
      expect(intents.map((intent) => intent.type)).toEqual(["map-click"]);
      host.dispose();
    } finally { vi.useRealTimers(); }
  });

  it("uses a moving-camera press only to stop the camera", async () => {
    const { host, map, intents } = await loaded();
    const moving = vi.fn(() => true);
    const stop = vi.fn(() => { moving.mockReturnValue(false); });
    Object.assign(map, { isMoving: moving, stop });
    fake.state.queryFeatures = [{ layer: { id: MAP_LAYER_IDS.pointFinish }, properties: { id: "pt_finish" } }];
    const canvas = map.getCanvasContainer();
    canvas.dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
    canvas.dispatchEvent(pointerEvent("pointerup", { x: 10, y: 10 }));
    expect(stop).toHaveBeenCalledOnce();
    expect(intents.filter((intent) => intent.type !== "gesture-cancel")).toEqual([]);
    host.dispose();
  });

  it.each([0, 300])("requires a touch pin hold before dragging (%i ms)", async (holdMs) => {
    vi.useFakeTimers();
    try {
      const { host, map, intents } = await loaded();
      const dragPan = { enable: vi.fn(), disable: vi.fn() };
      Object.assign(map, { dragPan });
      const vibrate = vi.fn();
      Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
      fake.state.queryFeatures = [{ layer: { id: MAP_LAYER_IDS.pointFinish }, properties: { id: "pt_finish" } }];
      const canvas = map.getCanvasContainer();
      canvas.dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10, pointerType: "touch" }));
      expect(dragPan.disable).not.toHaveBeenCalled();
      vi.advanceTimersByTime(holdMs);
      canvas.dispatchEvent(pointerEvent("pointermove", { x: 80, y: 80, pointerType: "touch" }));
      vi.advanceTimersByTime(500);
      canvas.dispatchEvent(pointerEvent("pointerup", { x: 80, y: 80, pointerType: "touch" }));
      expect(intents.map((intent) => intent.type)).toEqual(holdMs === 300 ? ["pointer-down", "pointer-move", "pointer-up", "gesture-commit"] : []);
      expect(dragPan.disable).toHaveBeenCalledTimes(holdMs === 300 ? 1 : 0);
      expect(vibrate).toHaveBeenCalledTimes(holdMs === 300 ? 1 : 0);
      host.dispose();
      Reflect.deleteProperty(navigator, "vibrate");
    } finally { vi.useRealTimers(); }
  });

  it.each([true, false])("consumes a pinch near a pin, owner first: %s", async (ownerFirst) => {
    vi.useFakeTimers();
    try {
      const { host, map, intents } = await loaded();
      const canvas = map.getCanvasContainer();
      const send = (type: string, pointerId: number): void => { canvas.dispatchEvent(pointerEvent(type, { x: 10, y: 10, pointerId, pointerType: "touch" })); };
      send("pointerdown", 1);
      fake.state.queryFeatures = [{ layer: { id: MAP_LAYER_IDS.pointFinish }, properties: { id: "pt_finish" } }];
      send("pointerdown", 2);
      vi.advanceTimersByTime(500);
      send("pointerup", ownerFirst ? 1 : 2);
      send("pointerdown", 3);
      send("pointerup", ownerFirst ? 2 : 1);
      send("pointerup", 3);
      send("pointerdown", 4);
      send("pointerup", 4);
      expect(intents.filter((intent) => intent.type !== "gesture-cancel")).toEqual([]);
      host.dispose();
    } finally { vi.useRealTimers(); }
  });

  it.each(["mouse", "touch"])("cancels an already grabbed %s pin when another finger joins", async (pointerType) => {
    vi.useFakeTimers();
    try {
      const { host, map, intents } = await loaded();
      const canvas = map.getCanvasContainer();
      fake.state.queryFeatures = [{ layer: { id: MAP_LAYER_IDS.pointFinish }, properties: { id: "pt_finish" } }];
      canvas.dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10, pointerType }));
      if (pointerType === "touch") vi.advanceTimersByTime(300);
      expect(intents.map((intent) => intent.type)).toEqual(["pointer-down"]);
      canvas.dispatchEvent(pointerEvent("pointerdown", { x: 12, y: 10, pointerId: 2, pointerType: "touch" }));
      canvas.dispatchEvent(pointerEvent("pointermove", { x: 80, y: 80, pointerType }));
      canvas.dispatchEvent(pointerEvent("pointerup", { x: 80, y: 80, pointerType }));
      canvas.dispatchEvent(pointerEvent("pointerup", { x: 12, y: 10, pointerId: 2, pointerType: "touch" }));
      expect(intents.map((intent) => intent.type)).toEqual(["pointer-down", "gesture-cancel"]);
      host.dispose();
    } finally { vi.useRealTimers(); }
  });

  it("does not tap after a 400 ms press", async () => {
    vi.useFakeTimers();
    try {
      const { host, map, intents } = await loaded();
      const canvas = map.getCanvasContainer();
      canvas.dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
      vi.advanceTimersByTime(400);
      canvas.dispatchEvent(pointerEvent("pointerup", { x: 10, y: 10 }));
      expect(intents).toEqual([]);
      host.dispose();
    } finally { vi.useRealTimers(); }
  });

  it("does not emit a pointer stream for a pan", async () => {
    const { host, map, intents } = await loaded();

    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointermove", { x: 200, y: 200 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerup", { x: 200, y: 200 }));

    // 05 §4: pointer intents are drawing-tool-only. A pan is a camera gesture, so
    // nothing about it is forwarded — and a drag is not a click.
    expect(intents).toEqual([]);

    host.dispose();
  });

  it("emits exactly one tap for an unmoved pan press, as a resolved intent", async () => {
    const { host, map, intents } = await loaded();

    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerup", { x: 10, y: 10 }));

    expect(intents).toEqual([{ type: "map-click", coordinate: COORDINATE }]);

    host.dispose();
  });

  it("says which printed name a tap on open map landed on, and never a state's", async () => {
    const { host, map, intents } = await loaded();
    const tap = (): void => {
      map.getCanvasContainer().dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
      map.getCanvasContainer().dispatchEvent(pointerEvent("pointerup", { x: 10, y: 10 }));
    };
    const printed = (sourceLayer: string, properties: Record<string, unknown>, type = "symbol") => ({
      layer: { id: "base", type }, sourceLayer, properties, geometry: { type: "Point", coordinates: [-75.21, 40.69] },
    });
    fake.state.queryFeatures = [
      printed("place", { name: "Pennsylvania", class: "state" }),
      printed("poi", { name: "A dot" }, "circle"),
      printed("transportation_name", { name: "Main St" }),
      printed("place", { name: "Easton", class: "city" }),
    ];
    tap();
    expect(intents).toEqual([{ type: "map-click", coordinate: COORDINATE, label: { name: "Easton", at: { lon: -75.21, lat: 40.69 }, pixel: { x: 10, y: 20 } } }]);
    host.dispose();
  });

  it("lets a place pill consume a tap before any ride object under it", async () => {
    fake.state.glyphs = "https://tiles.example/fonts/{fontstack}/{range}.pbf";
    const { host, map, intents } = await loaded();
    fake.state.queryFeatures = [
      { layer: { id: MAP_LAYER_IDS.routeSelected }, properties: { id: "route_a" } },
      { layer: { id: MAP_LAYER_IDS.placePill }, properties: { id: "hh:venue-1" } },
    ];

    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerup", { x: 10, y: 10 }));

    expect(intents).toEqual([
      { type: "place-click", placeId: "hh:venue-1", coordinate: COORDINATE },
    ]);

    host.dispose();
  });

  it("shows a pointer cursor over place pills", async () => {
    fake.state.glyphs = "https://tiles.example/fonts/{fontstack}/{range}.pbf";
    const { host, map } = await loaded();
    fake.state.queryFeatures = [
      { layer: { id: MAP_LAYER_IDS.placePill }, properties: { id: "hh:venue-1" } },
    ];

    map.fire("mousemove", { point: { x: 10, y: 10 } });

    expect(map.getCanvas().style.cursor).toBe("pointer");
    host.dispose();
  });

  it("does not let place layers steal a drawing gesture", async () => {
    fake.state.glyphs = "https://tiles.example/fonts/{fontstack}/{range}.pbf";
    const { host, map, intents } = await loaded();
    fake.state.queryFeatures = [
      { layer: { id: MAP_LAYER_IDS.placePill }, properties: { id: "hh:venue-1" } },
    ];
    host.dispatch({ type: "tool-change", tool: "sketch" });
    intents.length = 0;

    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointermove", { x: 80, y: 90 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerup", { x: 80, y: 90 }));

    expect(intents.map((intent) => intent.type)).toEqual([
      "pointer-down",
      "pointer-move",
      "pointer-up",
      "gesture-commit",
    ]);

    host.dispose();
  });

  it("keeps route overlap resolution separate from place hits", async () => {
    const { host, map, intents } = await loaded();
    fake.state.queryFeatures = [
      { layer: { id: MAP_LAYER_IDS.routeSelected }, properties: { id: "route_a" } },
      { layer: { id: MAP_LAYER_IDS.routeAlternative }, properties: { id: "route_b" } },
    ];

    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerup", { x: 10, y: 10 }));

    expect(intents).toEqual([
      {
        type: "overlap-click",
        candidates: [
          { kind: "route", routeId: "route_a" },
          { kind: "route", routeId: "route_b" },
        ],
        coordinate: COORDINATE,
      },
    ]);

    host.dispose();
  });

  it("keeps a tremor below the threshold a tap, and a real drag not a tap", async () => {
    const { host, map, intents } = await loaded();

    // 3px of tremor: the rider tapped (05 §4 + 12 §10's 44px targets).
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointermove", { x: 12, y: 11 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerup", { x: 12, y: 11 }));
    expect(intents.map((intent) => intent.type)).toEqual(["map-click"]);

    // A centimetre of travel: a camera gesture, and no click at all.
    intents.length = 0;
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointermove", { x: 60, y: 60 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerup", { x: 60, y: 60 }));
    expect(intents).toEqual([]);

    host.dispose();
  });

  it("forwards the full stream, then one commit, for a drawing tool", async () => {
    const { host, map, intents } = await loaded();
    host.dispatch({ type: "tool-change", tool: "point-drag" });
    intents.length = 0;

    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointermove", { x: 80, y: 90 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerup", { x: 80, y: 90 }));

    // The stream is the transport; the machine decides what the release means, and
    // one release has exactly one outcome (05 §4).
    expect(intents.map((intent) => intent.type)).toEqual([
      "pointer-down",
      "pointer-move",
      "pointer-up",
      "gesture-commit",
    ]);
    expect(intents.at(-1)).toMatchObject({ tool: "point-drag" });

    host.dispose();
  });

  it("reports a cancellation without inventing a release", async () => {
    const { host, map, intents } = await loaded();
    host.dispatch({ type: "tool-change", tool: "point-drag" });
    intents.length = 0;

    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointermove", { x: 80, y: 90 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointercancel", { x: 80, y: 90 }));

    // A cancelled pointer is not a release: the gesture is dropped, and the only
    // thing the rider hears is that it was dropped.
    expect(intents.map((intent) => intent.type)).toEqual(["pointer-down", "pointer-move", "gesture-cancel"]);

    host.dispose();
  });

  it("drops an in-flight gesture on Escape, without committing it", async () => {
    const { host, map, intents } = await loaded();
    host.dispatch({ type: "tool-change", tool: "point-drag" });
    intents.length = 0;

    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointermove", { x: 80, y: 90 }));
    host.dispatch({ type: "escape" });
    // A release after the cancellation must not commit: the pointer no longer owns
    // the stream, and the machine never invents a gesture.
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerup", { x: 80, y: 90 }));

    expect(intents.map((intent) => intent.type)).toEqual([
      "pointer-down",
      "pointer-move",
      "gesture-cancel",
    ]);

    host.dispose();
  });

  it("resolves what the press grabbed, for a gesture-scoped point drag", async () => {
    const { host, map, intents } = await loaded();
    fake.state.queryFeatures = [
      {
        layer: { id: MAP_LAYER_IDS.pointFinish },
        properties: { id: "pt_finish" },
      },
    ];

    // A press on the destination with the neutral tool is a one-gesture point
    // drag (05 §4), and the finish resolves as a point — the ref its own feature is
    // selected by (4.0 review finding 7).
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointermove", { x: 90, y: 90 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerup", { x: 90, y: 90 }));

    expect(intents).toHaveLength(4);
    expect(intents[0]).toMatchObject({
      type: "pointer-down",
      ref: { kind: "point", pointId: "pt_finish" },
    });
    expect(intents.at(-1)).toMatchObject({ type: "gesture-commit", tool: "point-drag" });

    host.dispose();
  });

  it("pans when a mouse press on the selected route line moves at once; only a hold grabs the line (QA-19)", async () => {
    vi.useFakeTimers();
    try {
      const { host, map, intents } = await loaded();
      host.applyScene(scene());
      fake.state.queryFeatures = [{ layer: { id: MAP_LAYER_IDS.routeSelected }, properties: { id: ROUTE_ID } }];
      const press = (type: string, x: number, y: number): PointerEvent => {
        const event = pointerEvent(type, { x, y });
        Object.defineProperty(event, "pointerType", { value: "mouse" });
        return event;
      };
      const canvas = map.getCanvasContainer();
      // A press that moves before the hold is a pan: nothing is grabbed or committed.
      canvas.dispatchEvent(press("pointerdown", 10, 10));
      canvas.dispatchEvent(press("pointermove", 90, 90));
      vi.advanceTimersByTime(600);
      canvas.dispatchEvent(press("pointerup", 90, 90));
      expect(intents.filter((i) => i.type === "pointer-down" || i.type === "gesture-commit")).toHaveLength(0);

      // A deliberate hold grabs the line; dragging then commits one reroute point.
      canvas.dispatchEvent(press("pointerdown", 10, 10));
      vi.advanceTimersByTime(500);
      canvas.dispatchEvent(press("pointermove", 90, 90));
      canvas.dispatchEvent(press("pointerup", 90, 90));
      expect(intents.find((i) => i.type === "pointer-down")).toMatchObject({ type: "pointer-down", ref: { kind: "route", routeId: ROUTE_ID } });
      expect(intents.filter((i) => i.type === "gesture-commit")).toHaveLength(1);
      expect(intents.at(-1)).toMatchObject({ type: "gesture-commit", tool: "point-drag" });

      // The grab was scoped to that one gesture: a press on open map pans again.
      fake.state.queryFeatures = [];
      const before = intents.length;
      canvas.dispatchEvent(press("pointerdown", 300, 300));
      canvas.dispatchEvent(press("pointermove", 400, 400));
      canvas.dispatchEvent(press("pointerup", 400, 400));
      expect(intents.slice(before).filter((i) => i.type === "pointer-down")).toHaveLength(0);
      host.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("pans on a touch swipe across the line, holds grab it, and an unmoved hold offers the road without replanning", async () => {
    vi.useFakeTimers();
    try {
      const { host, map, intents } = await loaded();
      host.applyScene(scene());
      fake.state.queryFeatures = [{ layer: { id: MAP_LAYER_IDS.routeSelected }, properties: { id: ROUTE_ID } }];
      const touch = (type: string, x: number, y: number): PointerEvent => {
        const event = pointerEvent(type, { x, y });
        Object.defineProperty(event, "pointerType", { value: "touch" });
        return event;
      };
      const canvas = map.getCanvasContainer();
      // A quick swipe across the line is a pan, never a reroute.
      canvas.dispatchEvent(touch("pointerdown", 10, 10));
      canvas.dispatchEvent(touch("pointermove", 80, 80));
      vi.advanceTimersByTime(600);
      canvas.dispatchEvent(touch("pointerup", 80, 80));
      expect(intents.filter((i) => i.type === "pointer-down" || i.type === "gesture-commit")).toHaveLength(0);

      // A hold released in place offers the road, with no point menu, drag or commit.
      canvas.dispatchEvent(touch("pointerdown", 10, 10));
      vi.advanceTimersByTime(500);
      canvas.dispatchEvent(touch("pointerup", 10, 10));
      expect(intents.at(-1)).toMatchObject({ type: "object-click", source: "long-press", ref: { kind: "route", routeId: ROUTE_ID } });
      expect(intents.filter((i) => i.type === "map-long-press" || i.type === "gesture-commit")).toHaveLength(0);

      // A hold then a drag reshapes: one commit.
      canvas.dispatchEvent(touch("pointerdown", 10, 10));
      vi.advanceTimersByTime(500);
      canvas.dispatchEvent(touch("pointermove", 90, 90));
      canvas.dispatchEvent(touch("pointerup", 90, 90));
      expect(intents.filter((i) => i.type === "gesture-commit")).toHaveLength(1);

      // The neutral tool still pans after the finger lifts.
      fake.state.queryFeatures = [];
      const before = intents.length;
      canvas.dispatchEvent(touch("pointerdown", 300, 300));
      canvas.dispatchEvent(touch("pointermove", 400, 400));
      canvas.dispatchEvent(touch("pointerup", 400, 400));
      expect(intents.slice(before).filter((i) => i.type === "pointer-down")).toHaveLength(0);
      host.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("captures the pointer for every owned gesture, so a release is always received", async () => {
    const { host, map } = await loaded();

    // A pan emits no stream, but the gesture still has to end: without capture a
    // drag that leaves the canvas would never deliver its release, and the machine
    // would keep ownership and ignore the next press.
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
    expect(fake.state.captures).toEqual([1]);

    host.dispose();
  });

  it("clears ownership on release, so the next gesture is accepted", async () => {
    const { host, map, intents } = await loaded();

    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerup", { x: 10, y: 10 }));
    expect(intents.map((intent) => intent.type)).toEqual(["map-click"]);

    // A second gesture, with a tool that owns the stream: if the first release had
    // not cleared ownership, this press would be ignored entirely.
    host.dispatch({ type: "tool-change", tool: "point-drag" });
    intents.length = 0;
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointermove", { x: 80, y: 90 }));
    map.getCanvasContainer().dispatchEvent(pointerEvent("pointerup", { x: 80, y: 90 }));

    expect(intents.map((intent) => intent.type)).toEqual([
      "pointer-down",
      "pointer-move",
      "pointer-up",
      "gesture-commit",
    ]);

    host.dispose();
  });

  it("reports a camera gesture so automatic fit can suspend", async () => {
    const { host, map, intents } = await loaded();
    const before = Number(fake.state.instances.length);

    // A rider pan/zoom carries their own original event, which is what distinguishes
    // it from our own programmatic fit (05 §8).
    map.fire("movestart", { originalEvent: { type: "pointerdown" } });
    map.fire("moveend");

    expect(intents).toEqual([{ type: "camera-changed" }]);
    expect(before).toBe(1);

    host.dispose();
  });

  it("reports the visible extent on moveend and immediately to settled subscribers", async () => {
    const { host, map } = await loaded();
    const onViewport = vi.fn();
    const unsubscribe = host.onViewport?.(onViewport);

    expect(onViewport).toHaveBeenCalledWith({
      minLon: -75.3,
      minLat: 39.9,
      maxLon: -74.9,
      maxLat: 40.2,
    });
    map.fire("moveend");
    expect(onViewport).toHaveBeenCalledTimes(2);

    unsubscribe?.();
    map.fire("moveend");
    expect(onViewport).toHaveBeenCalledTimes(2);
    host.dispose();
  });
});

/**
 * Load health and bounded self-heal (4.0s).
 *
 * The failure this suite exists for was silent: under heavy concurrent load a
 * cold page load could abort the style fetch, lose the WebGL context and leave
 * the app with a map element, no tiles and no error — "an empty map" as far as
 * anything could tell.
 *
 * Three behaviours make that state impossible, and each is asserted here against
 * the real host and the fake renderer:
 *
 * - a load that never produces data is a **failure**, bounded in time and
 *   reported as `data-map-load`, never an indefinite `loading`;
 * - exactly **one automatic recovery** per load, into a fresh renderer and a
 *   fresh container child (a lost WebGL context is never reused), and a second
 *   failure is terminal;
 * - a rider-initiated `retry()` is exactly **one more renderer**, and a recovered
 *   map is handed the scene and the camera it had.
 */
describe("MapLibreHost — load health and bounded self-heal (4.0s)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** A host whose style loaded but which never produces a single tile. */
  async function starved(): Promise<{
    readonly element: HTMLElement;
    readonly host: MapHost;
  }> {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    currentMap().fire("style.load");
    return { element, host };
  }

  it("publishes `loading` and then `ready` once the style and its data are in", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("loading");

    const statuses: unknown[] = [];
    host.onStatus?.((status) => statuses.push(status));
    const map = currentMap();
    map.fire("style.load");
    map.fire("load");
    map.fire("sourcedata", { sourceId: MAP_SOURCE_IDS.routes });

    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("ready");
    expect(element.getAttribute(MAP_LOAD_REASON_ATTRIBUTE)).toBeNull();
    expect(element.getAttribute(MAP_ERROR_ATTRIBUTE)).toBeNull();
    // A late subscriber is told the state that already holds, not left waiting.
    expect(statuses).toEqual([
      { state: "loading", reason: null },
      { state: "ready", reason: null },
    ]);

    host.dispose();
  });

  it("fails a starved load after the bound, then recovers exactly once", async () => {
    const { element, host } = await starved();

    // No data event of any kind for the whole bound: not "an empty map", a
    // failed load.
    vi.advanceTimersByTime(TILE_STARVATION_MS);
    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("retrying");
    expect(element.getAttribute(MAP_LOAD_REASON_ATTRIBUTE)).toBe("tile");
    // The failure channel describes the renderer that is on screen; the reason
    // the load is still retrying is the load-reason attribute's job.
    expect(element.getAttribute(MAP_ERROR_ATTRIBUTE)).toBeNull();
    expect(fake.state.instances).toHaveLength(1 + MAX_AUTOMATIC_RETRIES);
    // The dead renderer is gone (one removal) and exactly one mount remains: a
    // recovery never stacks two canvases or two WebGL contexts.
    expect(fake.state.removals).toBe(1);
    expect(element.querySelectorAll(`.${MAP_ATTEMPT_CLASS}`)).toHaveLength(1);

    // The second attempt starves too. The bound holds: that is `failed`, not
    // another attempt.
    currentMap().fire("style.load");
    vi.advanceTimersByTime(TILE_STARVATION_MS);
    expect(fake.state.instances).toHaveLength(1 + MAX_AUTOMATIC_RETRIES);
    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("failed");
    expect(element.getAttribute(MAP_LOAD_REASON_ATTRIBUTE)).toBe("tile");
    // The terminal state carries the failure on the S1 channel too: this is what
    // a browser gate fails on.
    expect(element.getAttribute(MAP_ERROR_ATTRIBUTE)).toBe("tile");

    host.dispose();
  });

  it("fails a boot that never reports anything at all, after the boot bound", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    // No `style.load` and no error event: the renderer is silent, which is exactly
    // what an aborted style fetch looks like from out here. The boot backstop is
    // the only thing that can tell "still coming" from "never".
    vi.advanceTimersByTime(BOOT_WATCHDOG_MS);
    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("retrying");
    expect(element.getAttribute(MAP_LOAD_REASON_ATTRIBUTE)).toBe("style");
    expect(fake.state.instances).toHaveLength(1 + MAX_AUTOMATIC_RETRIES);

    host.dispose();
  });

  it("does not count a hidden page's silence as a failure", async () => {
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden" as DocumentVisibilityState);
    const { element, host } = await starved();

    vi.advanceTimersByTime(TILE_STARVATION_MS * 3);
    // Nothing paints while the tab is hidden, so nothing was proven: the bound
    // waits instead of declaring a working load dead.
    expect(fake.state.instances).toHaveLength(1);
    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("loading");

    visibility.mockReturnValue("visible" as DocumentVisibilityState);
    vi.advanceTimersByTime(TILE_STARVATION_MS);
    expect(fake.state.instances).toHaveLength(2);

    host.dispose();
    visibility.mockRestore();
  });

  it("repaints an intact map on return and defers lost contexts until the app is visible", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const change = (value: DocumentVisibilityState) => {
      visibility.mockReturnValue(value);
      document.dispatchEvent(new Event("visibilitychange"));
    };
    try {
      const first = currentMap();
      first.fire("style.load");
      first.fire("load");
      change("hidden");
      change("visible");
      expect(first.triggerRepaint).toHaveBeenCalledOnce();
      expect(fake.state.instances).toHaveLength(1);
      for (const count of [1, 2]) {
        change("hidden");
        currentMap().fire("webglcontextlost");
        expect(fake.state.instances).toHaveLength(count);
        expect(element.getAttribute("data-map-painted")).toBe("false");
        change("visible");
        expect(fake.state.instances).toHaveLength(count + 1);
        currentMap().fire("style.load");
        currentMap().fire("load");
        expect(element.getAttribute("data-map-painted")).toBe("true");
      }
    } finally {
      host.dispose();
      visibility.mockRestore();
    }
  });

  it("shows the map as soon as the map underneath is in, and asks for season pictures only then", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    host.setSatellite?.(true);
    host.setSatelliteSeason?.("latest");
    map.fire("style.load");
    const season = () => (map as unknown as { getSource(id: string): unknown }).getSource("og-satellite-season");
    expect(season()).toBeUndefined();
    const isSourceLoaded = vi.fn((id: string) => id !== "streets");
    Object.assign(map, { isSourceLoaded });
    map.fire("sourcedata", { sourceId: "streets", tile: {} });
    map.fire("render");
    expect(element.getAttribute("data-map-painted")).not.toBe("true");
    // The streets are in; an overlay is still on its way.
    isSourceLoaded.mockImplementation((id) => id === "streets");
    map.fire("render");
    expect(element.getAttribute("data-map-painted")).toBe("true");
    expect(season()).toBeDefined();
    host.dispose();
  });

  it("opens a ride on the rider's own spot: the veil stays until that frame is drawn", async () => {
    const element = container();
    const host = await createMapLibreHost(element, { ...OPTIONS, openOnFollow: true });
    const map = currentMap();
    const loaded = vi.fn(() => false);
    Object.assign(map, { loaded, easeTo: vi.fn() });
    map.fire("style.load");
    map.fire("load");
    map.fire("idle");
    expect(element.getAttribute("data-map-painted")).toBe("false");
    host.followCamera?.({ center: { lat: 40, lon: -75 }, zoom: 16, pitch: 45, hillPitch: 70, bearing: 0 }, { top: 0, right: 0, bottom: 0, left: 0 });
    // Nothing glides behind the veil.
    expect((map as unknown as { easeTo: ReturnType<typeof vi.fn> }).easeTo.mock.lastCall?.[0]).toMatchObject({ duration: 0 });
    map.fire("render");
    expect(element.getAttribute("data-map-painted")).toBe("false");
    loaded.mockReturnValue(true);
    map.fire("render");
    expect(element.getAttribute("data-map-painted")).toBe("true");
    host.dispose();
  });

  describe("following a rider", () => {
    const at = (lat: number, heading = 0): Partial<MapScene> => ({ mode: "ride", riderPosition: { coordinate: { lat, lon: -75 }, confidence: "good", heading } });
    const camera = (lat: number) => ({ center: { lat, lon: -75 }, zoom: 16, pitch: 45, hillPitch: 70, bearing: 0 });
    const INSETS = { top: 100, right: 80, bottom: 120, left: 16 };
    const following = async () => {
      vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance", "setTimeout", "clearTimeout", "Date"] });
      const element = container();
      Object.defineProperty(element, "clientWidth", { value: 400 });
      Object.defineProperty(element, "clientHeight", { value: 800 });
      const host = await createMapLibreHost(element, OPTIONS);
      const map = currentMap();
      const easeTo = vi.fn();
      Object.assign(map, { easeTo });
      map.fire("style.load");
      map.fire("load");
      // North is up the screen: a pixel for every millionth of a degree.
      const spots: number[] = [];
      Object.assign(map, {
        getBounds: () => ({ toArray: () => [[-76, 39], [-74, 41]] }),
        project: ([, lat]: readonly [number, number]) => { spots.push(lat); return { x: 200, y: (40 - lat) * 1e6 }; },
      });
      const arrow = (): HTMLElement | null => element.querySelector<HTMLElement>("[data-rider-arrow]");
      return { host, map, easeTo, spots, arrow };
    };
    afterEach(() => { vi.useRealTimers(); });

    it("keeps the rider on the middle of the screen beside the round buttons, and beside a side column on the middle of what is left", async () => {
      const { host, easeTo } = await following();
      host.followCamera?.(camera(40), INSETS);
      expect(easeTo.mock.lastCall?.[0].offset[0]).toBe(0);
      host.followCamera?.(camera(40), { ...INSETS, left: 200, right: 0 });
      expect(easeTo.mock.lastCall?.[0].offset[0]).toBe(100);
      host.dispose();
    });

    it("holds the rider at one height while the card at the top grows and shrinks", async () => {
      const { host, easeTo } = await following();
      const height = (top: number): number => { host.followCamera?.(camera(40), { ...INSETS, top }); return easeTo.mock.lastCall?.[0].offset[1] as number; };
      const usual = height(120);
      expect(height(170)).toBe(usual);
      expect(height(260)).toBe(usual);
      // 680 px over the bottom controls, less 18%.
      expect(usual).toBe(Math.round(680 * 0.82 - 400));
      // Almost no map left: under the card, never behind it.
      expect(height(600) + 400).toBeGreaterThan(600);
      host.dispose();
    });

    it("moves the arrow with the camera, in small steps that outlast the wait for the next fix", async () => {
      const { host, easeTo, spots } = await following();
      host.applyScene(scene(at(40)));
      host.followCamera?.(camera(40), INSETS);
      for (let fix = 1; fix <= 4; fix += 1) {
        vi.advanceTimersByTime(1_000);
        host.applyScene(scene(at(40 + fix * 0.0002)));
        host.followCamera?.(camera(40 + fix * 0.0002), INSETS);
      }
      expect(easeTo.mock.lastCall?.[0].duration).toBeCloseTo(1_200, -1);
      vi.advanceTimersByTime(1_000);
      const steps = spots.slice(1).map((spot, index) => spot - spots[index]!);
      expect(spots.length).toBeGreaterThan(80);
      expect(Math.min(...steps)).toBeGreaterThanOrEqual(-1e-9);
      expect(Math.max(...steps)).toBeLessThan(0.0002 / 10);
      vi.advanceTimersByTime(1_000);
      expect(spots.at(-1)).toBeCloseTo(40.0008, 6);
      host.dispose();
    });

    it("puts the arrow back under the rider the moment the map moves, and tells the map about each fix once", async () => {
      const { host, map, arrow } = await following();
      host.applyScene(scene(at(40, 90)));
      host.followCamera?.(camera(40), INSETS);
      expect(arrow()?.style.transform).toBe("translate3d(200px, 0px, 0px)");
      expect(arrow()?.querySelector("canvas")?.style.transform).toBe("rotate(90deg)");
      Object.assign(map, { project: () => ({ x: 120, y: 300 }), getBearing: () => 60 });
      map.fire("move");
      expect(arrow()?.style.transform).toBe("translate3d(120px, 300px, 0px)");
      expect(arrow()?.querySelector("canvas")?.style.transform).toBe("rotate(30deg)");
      vi.advanceTimersByTime(3_000);
      const told = fake.state.dataWrites.filter((write) => write.source === MAP_SOURCE_IDS.riderPosition && JSON.stringify(write.data).includes("unseen"));
      expect(told).toHaveLength(1);
      Object.assign(map, { getBounds: () => ({ toArray: () => [[-74, 41], [-73, 42]] }) });
      map.fire("move");
      expect(arrow()?.style.visibility).toBe("hidden");
      host.dispose();
      expect(arrow()).toBeNull();
    });

    it("leaves the map's own dot to a ride that is over, a stale fix and a rider with no direction", async () => {
      const { host, arrow } = await following();
      const last = (): string => JSON.stringify(fake.state.dataWrites.filter((write) => write.source === MAP_SOURCE_IDS.riderPosition).at(-1)?.data);
      const riding = at(40);
      for (const other of [{ ...riding, mode: "plan" as const }, { ...riding, riderPosition: { ...riding.riderPosition!, confidence: "stale" as const } }, { ...riding, riderPosition: { ...riding.riderPosition!, heading: null } }]) {
        host.applyScene(scene(riding));
        expect(arrow()?.style.visibility).toBe("visible");
        expect(last()).toContain("unseen");
        host.applyScene(scene(other));
        expect(arrow()?.style.visibility).toBe("hidden");
        expect(last()).not.toContain("unseen");
      }
      host.dispose();
    });

    it("takes up the next step from where the arrow was last drawn, when a fix keeps the phone busy", async () => {
      const { host, spots } = await following();
      const stall = (ms: number): void => { const now = performance.now.bind(performance); vi.spyOn(performance, "now").mockImplementation(() => now() + ms); };
      host.applyScene(scene(at(40)));
      host.followCamera?.(camera(40), INSETS);
      vi.advanceTimersByTime(1_000);
      host.applyScene(scene(at(40.0002)));
      host.followCamera?.(camera(40.0002), INSETS);
      vi.advanceTimersByTime(600);
      const before = spots.at(-1)!;
      expect(before).toBeGreaterThan(40.00005);
      stall(150);
      host.applyScene(scene(at(40.0004)));
      expect(spots.at(-1)).toBeCloseTo(before, 8);
      host.followCamera?.(camera(40.0004), INSETS);
      vi.advanceTimersByTime(16);
      expect(spots.at(-1)! - before).toBeLessThan(0.00001);
      vi.restoreAllMocks();
      host.dispose();
    });

    it("does not glide to a place far away", async () => {
      const { host, spots } = await following();
      host.applyScene(scene(at(40)));
      host.followCamera?.(camera(40), INSETS);
      host.applyScene(scene(at(40.1)));
      expect(spots.at(-1)).toBeCloseTo(40.1, 6);
      host.dispose();
    });
  });

  it("shows a ride's map as it stands when no follow frame comes", async () => {
    vi.useFakeTimers();
    try {
      const element = container();
      const host = await createMapLibreHost(element, { ...OPTIONS, openOnFollow: true });
      currentMap().fire("style.load");
      currentMap().fire("load");
      expect(element.getAttribute("data-map-painted")).toBe("false");
      vi.advanceTimersByTime(8_000);
      expect(element.getAttribute("data-map-painted")).toBe("true");
      host.dispose();
    } finally { vi.useRealTimers(); }
  });

  it("rebuilds after a lost WebGL context, restoring the scene and the camera", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    host.applyScene(scene());
    const first = currentMap();
    first.fire("style.load");
    first.fire("load");
    first.fire("sourcedata", { sourceId: MAP_SOURCE_IDS.routes });
    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("ready");
    const writesBefore = fake.state.dataWrites.filter(
      (write) => write.source === MAP_SOURCE_IDS.routes,
    ).length;
    expect(writesBefore).toBeGreaterThan(0);

    first.fire("webglcontextlost");
    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("retrying");
    expect(element.getAttribute(MAP_LOAD_REASON_ATTRIBUTE)).toBe("context-lost");
    expect(fake.state.instances).toHaveLength(2);
    // The lost context is never reused: a brand-new renderer is constructed,
    // and it opens on the camera the rider was already looking at.
    expect(fake.state.constructorOptions[1]?.["bounds"]).toEqual(first.getBounds().toArray());

    const second = currentMap();
    second.fire("style.load");
    second.fire("load");
    const writesAfter = fake.state.dataWrites.filter(
      (write) => write.source === MAP_SOURCE_IDS.routes,
    ).length;
    // The rider's route is drawn on the recovered map, not just the basemap.
    expect(writesAfter).toBeGreaterThan(writesBefore);
    second.fire("sourcedata", { sourceId: MAP_SOURCE_IDS.routes });
    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("ready");
    // The map is drawing again, so the failure channel says so: a recovered map
    // must not keep claiming to be broken.
    expect(element.getAttribute(MAP_ERROR_ATTRIBUTE)).toBeNull();

    host.dispose();
  });

  it("comes back each time a long ride loses its graphics, and stops when it keeps failing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const draw = (): void => { currentMap().fire("style.load"); currentMap().fire("load"); };
    draw();
    for (const count of [2, 3, 4]) {
      vi.advanceTimersByTime(60_000);
      currentMap().fire("webglcontextlost");
      expect(fake.state.instances).toHaveLength(count);
      draw();
      expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("ready");
    }
    // Lost again at once: this phone is not holding a map, so it says so.
    vi.advanceTimersByTime(5_000);
    currentMap().fire("webglcontextlost");
    expect(fake.state.instances).toHaveLength(4);
    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("failed");
    host.dispose();
    vi.useRealTimers();
  });

  it("spends one renderer per explicit rider retry, and never loops", async () => {
    const { element, host } = await starved();
    vi.advanceTimersByTime(TILE_STARVATION_MS);
    currentMap().fire("style.load");
    vi.advanceTimersByTime(TILE_STARVATION_MS);
    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("failed");
    expect(fake.state.instances).toHaveLength(2);

    // The rider asks once: exactly one renderer, exactly one attempt.
    host.retry?.();
    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("retrying");
    expect(fake.state.instances).toHaveLength(3);
    // Two bounds of silence later the rider's attempt has failed too, and the
    // host has not started a loop behind their back.
    vi.advanceTimersByTime(TILE_STARVATION_MS * 2);
    expect(fake.state.instances).toHaveLength(3);
    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("failed");

    // A second click is a second attempt, still exactly one per action.
    host.retry?.();
    expect(fake.state.instances).toHaveLength(4);
    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("retrying");

    host.dispose();
  });

  it("keeps a loaded map drawing when the renderer reports a later error", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    map.fire("style.load");
    map.fire("load");
    map.fire("sourcedata", { sourceId: MAP_SOURCE_IDS.routes });
    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("ready");

    // 05 §22: after the map has drawn, a reported failure is the bounded notice's
    // business — it must not tear a working map down.
    map.fire("error", { error: new Error("tile failed"), tile: { x: 1, y: 2, z: 3 } });

    expect(element.getAttribute(MAP_ERROR_ATTRIBUTE)).toBe("tile");
    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("ready");
    expect(fake.state.instances).toHaveLength(1);

    host.dispose();
  });

  it("recovers a renderer that fails to start, but never retries one the device cannot give", async () => {
    fake.state.constructorError = new Error("Failed to initialize WebGL context");
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);

    // A constructor failure is transient evidence (driver pressure, a lost GPU
    // process), so it gets the one automatic retry like any other load failure.
    expect(fake.state.instances).toHaveLength(0);
    expect(fake.state.constructorOptions).toHaveLength(2);
    expect(element.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("failed");

    // The device cannot provide the context at all: one attempt, no retry loop,
    // and the honest surface plus the ride.
    const capability = container();
    fake.state.constructorError = new Error("Failed to initialize WebGL2 context");
    const degraded = await createMapLibreHost(capability, OPTIONS);
    expect(fake.state.constructorOptions).toHaveLength(3);
    expect(capability.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("failed");
    expect(capability.getAttribute(MAP_LOAD_REASON_ATTRIBUTE)).toBe("webgl-unavailable");
    expect(() => degraded.applyScene(scene())).not.toThrow();
    expect(() => degraded.retry?.()).not.toThrow();
    expect(fake.state.constructorOptions).toHaveLength(4);
    expect(capability.getAttribute(MAP_LOAD_ATTRIBUTE)).toBe("failed");

    degraded.dispose();
    host.dispose();
  });
});


describe("reducer-authored map holds", () => {
  async function loaded() {
    const host = await createMapLibreHost(container(), OPTIONS);
    const map = currentMap();
    map.fire("load");
    return { host, map, intents: recordIntents(host) };
  }
  it.each(["touch", "mouse"])("emits exactly once after a 450 ms %s hold, without a release tap", async (pointerType) => {
    vi.useFakeTimers();
    try {
      const { host, map, intents } = await loaded();
      const canvas = map.getCanvasContainer();
      canvas.dispatchEvent(pointerEvent("pointerdown", { x: 30, y: 40, pointerType }));
      vi.advanceTimersByTime(449);
      expect(intents).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(intents).toEqual([{ type: "map-long-press", coordinate: COORDINATE, pixel: { x: 30, y: 40 }, authorityFeatureId: null }]);
      vi.advanceTimersByTime(900);
      canvas.dispatchEvent(pointerEvent("pointerup", { x: 30, y: 40, pointerType }));
      canvas.dispatchEvent(new MouseEvent("contextmenu", { clientX: 30, clientY: 40, bubbles: true }));
      expect(intents).toHaveLength(1);
      host.dispose();
    } finally { vi.useRealTimers(); }
  });

  it("records pan movement even when the finger returns to its origin", async () => {
    vi.useFakeTimers();
    try {
      const { host, map, intents } = await loaded();
      const canvas = map.getCanvasContainer();
      canvas.dispatchEvent(pointerEvent("pointerdown", { x: 30, y: 40 }));
      canvas.dispatchEvent(pointerEvent("pointermove", { x: 40, y: 40 }));
      canvas.dispatchEvent(pointerEvent("pointermove", { x: 30, y: 40 }));
      vi.advanceTimersByTime(900);
      canvas.dispatchEvent(pointerEvent("pointerup", { x: 30, y: 40 }));
      expect(intents).toEqual([]);
      host.dispose();
    } finally { vi.useRealTimers(); }
  });

  it("opens on right-click but never after a right-button drag", async () => {
    const { host, map, intents } = await loaded();
    const canvas = map.getCanvasContainer();
    canvas.dispatchEvent(pointerEvent("pointerdown", { x: 30, y: 40, button: 2 }));
    canvas.dispatchEvent(new MouseEvent("contextmenu", { clientX: 30, clientY: 40, bubbles: true }));
    canvas.dispatchEvent(pointerEvent("pointerup", { x: 30, y: 40, button: 2 }));
    expect(intents).toHaveLength(1);
    expect(intents[0]).toMatchObject({ type: "map-long-press" });
    canvas.dispatchEvent(pointerEvent("pointerdown", { x: 30, y: 40, button: 2 }));
    canvas.dispatchEvent(pointerEvent("pointermove", { x: 80, y: 80, button: 2 }));
    canvas.dispatchEvent(pointerEvent("pointerup", { x: 80, y: 80, button: 2 }));
    canvas.dispatchEvent(new MouseEvent("contextmenu", { clientX: 80, clientY: 80, bubbles: true }));
    expect(intents).toHaveLength(1);
    host.dispose();
  });

  it.each(["pointercancel", "lostpointercapture", "escape", "revision", "sketch", "road-span-select", "placement", "pinch", "dispose"])("clears the hold timer on %s", async (cancel) => {
    vi.useFakeTimers();
    try {
      const { host, map, intents } = await loaded();
      const canvas = map.getCanvasContainer();
      canvas.dispatchEvent(pointerEvent("pointerdown", { x: 30, y: 40, pointerType: "touch" }));
      if (cancel === "pointercancel" || cancel === "lostpointercapture") canvas.dispatchEvent(pointerEvent(cancel, { x: 30, y: 40 }));
      if (cancel === "escape") host.dispatch({ type: "escape" });
      if (cancel === "revision") host.dispatch({ type: "ride-revision-change", revision: 2 });
      if (cancel === "sketch" || cancel === "road-span-select") host.dispatch({ type: "tool-change", tool: cancel });
      if (cancel === "placement") host.dispatch({ type: "long-press-enabled", enabled: false });
      if (cancel === "pinch") canvas.dispatchEvent(pointerEvent("pointerdown", { x: 80, y: 40, pointerId: 2, pointerType: "touch" }));
      if (cancel === "dispose") host.dispose();
      vi.advanceTimersByTime(900);
      expect(intents.filter((intent) => intent.type === "map-long-press")).toEqual([]);
      host.dispose();
    } finally { vi.useRealTimers(); }
  });
});

describe("native context menu event ordering", () => {
  it("never authors a point when right-button pointerup precedes contextmenu", async () => {
    const host = await createMapLibreHost(container(), OPTIONS);
    const map = currentMap();
    map.fire("load");
    const intents = recordIntents(host);
    const canvas = map.getCanvasContainer();
    canvas.dispatchEvent(pointerEvent("pointerdown", { x: 30, y: 40, button: 2 }));
    canvas.dispatchEvent(pointerEvent("pointerup", { x: 30, y: 40, button: 2 }));
    expect(intents).toEqual([]);
    canvas.dispatchEvent(new MouseEvent("contextmenu", { clientX: 30, clientY: 40, bubbles: true }));
    expect(intents.map((intent) => intent.type)).toEqual(["map-long-press"]);
    host.dispose();
  });

  it.each(["pointercancel", "lostpointercapture", "escape", "revision", "tool", "placement", "pinch"])("does not reopen from a delayed native MouseEvent after %s", async (cancel) => {
    const host = await createMapLibreHost(container(), OPTIONS);
    const map = currentMap();
    map.fire("load");
    const intents = recordIntents(host);
    const canvas = map.getCanvasContainer();
    canvas.dispatchEvent(pointerEvent("pointerdown", { x: 30, y: 40 }));
    if (cancel === "pointercancel" || cancel === "lostpointercapture") canvas.dispatchEvent(pointerEvent(cancel, { x: 30, y: 40 }));
    if (cancel === "escape") host.dispatch({ type: "escape" });
    if (cancel === "revision") host.dispatch({ type: "ride-revision-change", revision: 2 });
    if (cancel === "tool") {
      host.dispatch({ type: "tool-change", tool: "sketch" });
      host.dispatch({ type: "tool-change", tool: "pan" });
    }
    if (cancel === "placement") {
      host.dispatch({ type: "long-press-enabled", enabled: false });
      host.dispatch({ type: "long-press-enabled", enabled: true });
    }
    if (cancel === "pinch") {
      canvas.dispatchEvent(pointerEvent("pointerdown", { x: 60, y: 40, pointerId: 2 }));
      canvas.dispatchEvent(pointerEvent("pointerup", { x: 60, y: 40, pointerId: 2 }));
    }
    canvas.dispatchEvent(pointerEvent("pointerup", { x: 30, y: 40 }));
    canvas.dispatchEvent(new MouseEvent("contextmenu", { clientX: 30, clientY: 40, bubbles: true }));
    expect(intents.filter((intent) => intent.type === "map-long-press")).toEqual([]);
    host.dispose();
  });
});


it("gives a stationary mouse hold on the selected route to the existing road offer", async () => {
  vi.useFakeTimers();
  try {
    const host = await createMapLibreHost(container(), OPTIONS);
    const map = currentMap();
    map.fire("load");
    host.applyScene(scene());
    fake.state.queryFeatures = [{ layer: { id: MAP_LAYER_IDS.routeSelected }, properties: { id: ROUTE_ID } }];
    const intents = recordIntents(host);
    const canvas = map.getCanvasContainer();
    canvas.dispatchEvent(pointerEvent("pointerdown", { x: 30, y: 40, pointerType: "mouse" }));
    vi.advanceTimersByTime(450);
    canvas.dispatchEvent(pointerEvent("pointerup", { x: 30, y: 40, pointerType: "mouse" }));
    expect(intents.at(-1)).toMatchObject({ type: "object-click", source: "long-press", ref: { kind: "route", routeId: ROUTE_ID } });
    expect(intents.filter((intent) => intent.type === "object-click")).toHaveLength(1);
    expect(intents.filter((intent) => intent.type === "gesture-commit" || intent.type === "map-long-press")).toHaveLength(0);
    host.dispose();
  } finally { vi.useRealTimers(); }
});


it("does not arm a scoped route drag when another finger lands during a consumed pinch", async () => {
  const host = await createMapLibreHost(container(), OPTIONS);
  const map = currentMap();
  map.fire("load");
  host.applyScene(scene());
  const intents = recordIntents(host);
  const canvas = map.getCanvasContainer();
  canvas.dispatchEvent(pointerEvent("pointerdown", { x: 10, y: 10, pointerId: 1 }));
  canvas.dispatchEvent(pointerEvent("pointerdown", { x: 20, y: 10, pointerId: 2 }));
  canvas.dispatchEvent(pointerEvent("pointerup", { x: 10, y: 10, pointerId: 1 }));
  fake.state.queryFeatures = [{ layer: { id: MAP_LAYER_IDS.routeSelected }, properties: { id: ROUTE_ID } }];
  canvas.dispatchEvent(pointerEvent("pointerdown", { x: 30, y: 10, pointerId: 3 }));
  canvas.dispatchEvent(pointerEvent("pointerup", { x: 20, y: 10, pointerId: 2 }));
  canvas.dispatchEvent(pointerEvent("pointerup", { x: 30, y: 10, pointerId: 3 }));
  fake.state.queryFeatures = [];
  canvas.dispatchEvent(pointerEvent("pointerdown", { x: 40, y: 40, pointerId: 4 }));
  canvas.dispatchEvent(pointerEvent("pointermove", { x: 80, y: 80, pointerId: 4 }));
  canvas.dispatchEvent(pointerEvent("pointerup", { x: 80, y: 80, pointerId: 4 }));
  expect(intents.filter((intent) => intent.type === "pointer-down" || intent.type === "gesture-commit")).toHaveLength(0);
  host.dispose();
});

/**
 * Losing signal mid-ride is the ordinary case, not a cold start: the map was
 * built on the hosted basemap, and the archive on the phone has to take over
 * while the rider is already riding.
 */
describe("MapLibreHost — signal lost mid-ride", () => {
  /** Where the map is looking, so a ride kept somewhere else does not replace it. */
  const SEEN = { lat: expect.any(Number) as number, lon: expect.any(Number) as number, zoom: expect.any(Number) as number };
  const OFFLINE_STYLE = {
    version: 8,
    sources: { "ogv-offline-0": { type: "vector", url: "pmtiles://ogv-pa" } },
    layers: [],
  };

  it("swaps in the downloaded basemap when the device goes offline, keeping the ride drawn", async () => {
    offlineBasemap.prepare.mockResolvedValue(OFFLINE_STYLE);
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    map.fire("load");
    host.applyScene(scene());
    expect(element.getAttribute(MAP_BASEMAP_ATTRIBUTE)).toBe("empty");
    expect(map.layers.has(MAP_LAYER_IDS.routeSelected)).toBe(true);
    fake.state.dataWrites.length = 0;

    window.dispatchEvent(new Event("offline"));

    await vi.waitFor(() => expect(fake.state.styles).toHaveLength(1));
    expect(fake.state.styles[0]).toEqual(OFFLINE_STYLE);
    // The gate reads this attribute to know which basemap is on screen.
    expect(element.getAttribute(MAP_BASEMAP_ATTRIBUTE)).toBe("offline");
    // The style swap drops every layer; the rider's own line is put back, not
    // left blank.
    expect(map.layers.has(MAP_LAYER_IDS.routeSelected)).toBe(true);
    expect(map.sources.has(MAP_SOURCE_IDS.routes)).toBe(true);
    host.dispose();
  });

  it("asks for the dark offline map at night, with no dimmer on top, and redraws it when Day comes", async () => {
    offlineBasemap.prepare.mockImplementation(async () => ({ ...OFFLINE_STYLE }));
    const host = await createMapLibreHost(container(), { ...OPTIONS, basemapLook: "night" });
    const map = currentMap();
    map.fire("load");
    window.dispatchEvent(new Event("offline"));
    await vi.waitFor(() => expect(offlineBasemap.prepare).toHaveBeenLastCalledWith(expect.anything(), "night", SEEN));
    await vi.waitFor(() => expect(fake.state.styles).toHaveLength(1));
    expect(map.layers.has(MAP_LAYER_IDS.nightScrim)).toBe(false);
    host.setBasemapLook?.("map");
    await vi.waitFor(() => expect(offlineBasemap.prepare).toHaveBeenLastCalledWith(expect.anything(), "map"));
    await vi.waitFor(() => expect(fake.state.styles).toHaveLength(2));
    host.dispose();
  });

  it("treats repeated basemap tile failures as effectively offline when the browser still claims a network", async () => {
    offlineBasemap.prepare.mockResolvedValue(OFFLINE_STYLE);
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    map.fire("load");

    for (let failure = 0; failure < 3; failure += 1) {
      map.fire("error", { sourceId: "osm-raster", tile: { z: 10 }, error: new Error("Failed to fetch") });
    }

    await vi.waitFor(() => expect(fake.state.styles).toHaveLength(1));
    expect(element.getAttribute(MAP_BASEMAP_ATTRIBUTE)).toBe("offline");
    host.dispose();
  });

  it("brings the full map back when the signal does", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const answers = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
    try {
      offlineBasemap.prepare.mockResolvedValue(OFFLINE_STYLE);
      const element = container();
      const host = await createMapLibreHost(element, OPTIONS);
      const before = element.getAttribute(MAP_BASEMAP_ATTRIBUTE);
      currentMap().fire("load");
      window.dispatchEvent(new Event("offline"));
      await vi.waitFor(() => expect(element.getAttribute(MAP_BASEMAP_ATTRIBUTE)).toBe("offline"));
      for (let tick = 0; tick < 12; tick += 1) { await vi.advanceTimersByTimeAsync(2_500); await new Promise((resolve) => { setTimeout(resolve, 0); }); }
      expect(answers).toHaveBeenCalledWith(expect.stringContaining("/api/offline/tiles/8/"), expect.objectContaining({ method: "HEAD" }));
      expect(element.getAttribute(MAP_BASEMAP_ATTRIBUTE)).toBe(before);
      expect(fake.state.styles).toHaveLength(2);
      expect(fake.state.styles[1]).not.toEqual(OFFLINE_STYLE);
      host.dispose();
    } finally {
      answers.mockRestore();
      vi.useRealTimers();
    }
  });

  it("does not take an overlay's failed tiles for a lost signal", async () => {
    offlineBasemap.prepare.mockResolvedValue(OFFLINE_STYLE);
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    map.fire("load");
    for (const sourceId of ["ogv-radar-tiles", "ogv-usgs-topo", "ogv-traffic-flow", "og-terrain-dem", "og-satellite"]) {
      for (let failure = 0; failure < 4; failure += 1) map.fire("error", { sourceId, tile: { z: 10 }, error: new Error("503") });
    }
    expect(offlineBasemap.prepare).not.toHaveBeenCalled();
    // The rider's own dot moving is not a tile arriving either: three real failures still count.
    for (let failure = 0; failure < 3; failure += 1) {
      map.fire("error", { sourceId: "composite", tile: { z: 10 }, error: new Error("Failed to fetch") });
      map.fire("sourcedata", { sourceId: MAP_SOURCE_IDS.routes, tile: {} });
    }
    await vi.waitFor(() => expect(element.getAttribute(MAP_BASEMAP_ATTRIBUTE)).toBe("offline"));
    host.dispose();
  });

  it("does not sit on an empty map for a style that never comes when the phone has its own", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      offlineBasemap.prepare.mockResolvedValue(OFFLINE_STYLE);
      const element = container();
      const host = await createMapLibreHost(element, OPTIONS);
      await vi.advanceTimersByTimeAsync(KEPT_MAP_PATIENCE_MS - 100);
      expect(offlineBasemap.prepare).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      vi.useRealTimers();
      await vi.waitFor(() => expect(element.getAttribute(MAP_BASEMAP_ATTRIBUTE)).toBe("offline"));
      host.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps waiting for a slow first map while the link still answers, instead of drawing the phone's own (#513)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const answers = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    try {
      offlineBasemap.prepare.mockResolvedValue(OFFLINE_STYLE);
      const element = container();
      const host = await createMapLibreHost(element, OPTIONS);
      await vi.advanceTimersByTimeAsync(KEPT_MAP_PATIENCE_MS + 100);
      vi.useRealTimers();
      await vi.waitFor(() => expect(answers).toHaveBeenCalledWith(expect.stringContaining("/api/offline/tiles/"), expect.objectContaining({ method: "HEAD" })));
      await new Promise((resolve) => { setTimeout(resolve, 20); });
      expect(offlineBasemap.prepare).not.toHaveBeenCalled();
      expect(element.getAttribute(MAP_BASEMAP_ATTRIBUTE)).not.toBe("offline");
      host.dispose();
    } finally {
      answers.mockRestore();
      vi.useRealTimers();
    }
  });

  it("draws the kept map when the first load fails on a phone that says it is online", async () => {
    offlineBasemap.prepare.mockResolvedValue(OFFLINE_STYLE);
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    currentMap().fire("error", { error: new Error("Failed to load style") });
    await vi.waitFor(() => expect(element.getAttribute(MAP_BASEMAP_ATTRIBUTE)).toBe("offline"));
    host.dispose();
  });

  it("keeps the configured basemap when nothing is downloaded, and stops listening once disposed", async () => {
    const element = container();
    const host = await createMapLibreHost(element, OPTIONS);
    const map = currentMap();
    map.fire("load");

    window.dispatchEvent(new Event("offline"));
    await vi.waitFor(() => expect(offlineBasemap.prepare).toHaveBeenCalledTimes(1));
    expect(fake.state.styles).toHaveLength(0);
    expect(element.getAttribute(MAP_BASEMAP_ATTRIBUTE)).toBe("empty");

    host.dispose();
    window.dispatchEvent(new Event("offline"));
    expect(offlineBasemap.prepare).toHaveBeenCalledTimes(1);
  });
});

describe("the aerial photo, chosen apart from the road map", () => {
  const TOKEN = "pk.test-public-token-123456";
  type Spec = { readonly tiles: readonly string[]; readonly maxzoom: number };
  const photoOf = (map: FakeMapInstance): Spec | undefined => map.sources.get("og-satellite") as Spec | undefined;
  const open = async (options: Record<string, unknown>) => {
    const host = await createMapLibreHost(container(), { ...OPTIONS, ...options } as never);
    const map = currentMap();
    map.fire("style.load");
    return { host, map };
  };

  afterEach(() => {
    vi.unstubAllEnvs();
    window.localStorage.clear();
  });

  it("has a free photo without a Mapbox token, and never names Mapbox", async () => {
    vi.stubEnv("NEXT_PUBLIC_MAPBOX_TOKEN", "");
    const { host, map } = await open({ basemap: "openfreemap" });
    expect(host.supportsSatellite).toBe(true);
    expect(photoOf(map)?.tiles[0]).toContain("basemap.nationalmap.gov");
    expect(photoOf(map)?.maxzoom).toBe(16);
    expect(JSON.stringify([...map.sources.values()])).not.toContain("mapbox");
    host.dispose();
  });

  it("keeps the ride on the clean map without Mapbox, unless the free photo is named", async () => {
    vi.stubEnv("NEXT_PUBLIC_MAPBOX_TOKEN", "");
    for (const [setting, wanted] of [["", false], ["usgs", true]] as const) {
      vi.stubEnv("NEXT_PUBLIC_OGV_PHOTO", setting);
      const { host, map } = await open({ basemap: "openfreemap" });
      map.fire("load");
      host.applyScene(scene({ mode: "ride" }));
      expect(map.sources.has("og-ride-relief-dem")).toBe(true);
      expect(map.sources.has("og-ride-photo")).toBe(wanted);
      host.dispose();
    }
  });

  it("sends the free road map no Mapbox photo unless Mapbox is named", async () => {
    vi.stubEnv("NEXT_PUBLIC_MAPBOX_TOKEN", TOKEN);
    for (const [setting, host_] of [["", "basemap.nationalmap.gov"], ["mapbox", "api.mapbox.com"]] as const) {
      vi.stubEnv("NEXT_PUBLIC_OGV_PHOTO", setting);
      const { host, map } = await open({ basemap: "openfreemap" });
      expect(photoOf(map)?.tiles[0]).toContain(host_);
      host.dispose();
    }
  });

  it("asks nobody for a photo over the test map or the picture-tile map", async () => {
    for (const basemap of ["empty", "osm"] as const) {
      const { host, map } = await open({ basemap, mapboxToken: TOKEN });
      expect(host.supportsSatellite).toBe(false);
      expect(photoOf(map)).toBeUndefined();
      host.dispose();
    }
  });

  it("swaps a refused Mapbox photo for the free one without rebuilding the map", async () => {
    const { host, map } = await open({ basemap: "openfreemap", mapboxToken: TOKEN });
    map.fire("load");
    expect(photoOf(map)?.tiles[0]).toContain("api.mapbox.com");
    const built = fake.state.instances.length;
    map.fire("error", { sourceId: "og-satellite", tile: {}, error: { status: 429, url: "https://api.mapbox.com/v4/mapbox.satellite/1/0/0", message: "x" } });
    expect(fake.state.instances).toHaveLength(built);
    expect(photoOf(map)?.tiles[0]).toContain("basemap.nationalmap.gov");
    expect(map.layers.has("og-satellite")).toBe(true);
    host.dispose();
  });

  it("asks for no photo while the phone's own map is drawn", async () => {
    offlineBasemap.prepare.mockResolvedValueOnce({ version: 8, sources: {}, layers: [] });
    const { host, map } = await open({ basemap: "openfreemap" });
    host.setSatellite?.(true);
    map.fire("load");
    expect(photoOf(map)).toBeDefined();
    window.dispatchEvent(new Event("offline"));
    await vi.waitFor(() => expect(fake.state.styles.length).toBeGreaterThan(0));
    expect(currentMap().sources.has("og-satellite")).toBe(false);
    expect(currentMap().sources.has("og-satellite-season")).toBe(false);
    host.dispose();
  });
});
