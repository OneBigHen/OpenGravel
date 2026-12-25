/**
 * OpenGravel's own basemap, drawn from downloaded PMTiles archives (Lane A2).
 *
 * Mapbox and TomTom terms forbid bulk caching, so offline the map draws
 * Protomaps' OpenStreetMap vector tiles that we host and the rider stores on
 * the device. The style comes from `@protomaps/basemaps`, recoloured toward
 * the Outdoors look the online map uses, in OpenGravel's own palette.
 *
 * Everything the style fetches goes through two MapLibre protocols, so none of
 * it needs a network: `pmtiles://` reads the archive files by byte range, and
 * `ogvasset://` answers glyphs and sprites from Cache Storage (stored with the
 * archive) before trying the network.
 */

import { DARK, LIGHT, layers, type Flavor } from "@protomaps/basemaps";
import { PMTiles, Protocol, type Source } from "pmtiles";

import { RIDE_PACK_MAX_ZOOM, RIDE_PACK_MIN_ZOOM, rideTilePath, rideTilePathsAround } from "@/application/offline/ride-pack";
import { BASEMAP_ASSET_CACHE, BasemapArchiveStore } from "@/infrastructure/offline/basemap-archive-store";
import { hasKeptTiles, readKeptTile } from "@/infrastructure/offline/ride-pack-stores";

export const OFFLINE_BASEMAP_ATTRIBUTION =
  '<a href="https://protomaps.com">Protomaps</a> © <a href="https://openstreetmap.org/copyright">OpenStreetMap contributors</a>';

/** The Outdoors-like flavour: warm paper land, green woods, blue water, amber main roads. */
export const OPENGRAVEL_FLAVOR: Flavor = {
  ...LIGHT,
  background: "#f4f0e7",
  earth: "#f1ede2",
  park_a: "#d3e2c3",
  park_b: "#c8dbb5",
  wood_a: "#d6e4c6",
  wood_b: "#c9dcb6",
  scrub_a: "#dfe7cf",
  scrub_b: "#d6e1c3",
  water: "#a9cfe3",
  buildings: "#e2dccf",
  highway: "#f2b073",
  highway_casing_early: "#d9894e",
  highway_casing_late: "#d9894e",
  major: "#fbe0a0",
  major_casing_early: "#d7b979",
  major_casing_late: "#d7b979",
  minor_a: "#ffffff",
  minor_b: "#ffffff",
  boundaries: "#9da98f",
  city_label: "#243a35",
  city_label_halo: "#fbf9f4",
  subplace_label: "#5f6766",
  state_label: "#65745d",
  roads_label_major: "#3b4945",
  roads_label_minor: "#5f6766",
};

/** The same map after dark: spruce land, roads lighter than the ground, the main ones amber. */
export const OPENGRAVEL_NIGHT_FLAVOR: Flavor = {
  ...DARK,
  background: "#121b18",
  earth: "#15201c",
  park_a: "#182a21",
  park_b: "#1a2d23",
  wood_a: "#172820",
  wood_b: "#192b22",
  scrub_a: "#18261f",
  scrub_b: "#192820",
  water: "#1c3543",
  buildings: "#22302b",
  highway: "#a9793f",
  highway_casing_early: "#0e1613",
  highway_casing_late: "#0e1613",
  bridges_highway: "#a9793f",
  major: "#85775a",
  major_casing_early: "#0e1613",
  major_casing_late: "#0e1613",
  bridges_major: "#85775a",
  link: "#85775a",
  bridges_link: "#85775a",
  minor_a: "#56645e",
  minor_b: "#56645e",
  bridges_minor: "#56645e",
  minor_service: "#43504b",
  other: "#43504b",
  bridges_other: "#43504b",
  boundaries: "#5d6d64",
  city_label: "#dbe5e0",
  city_label_halo: "#121b18",
  subplace_label: "#a9b7b1",
  subplace_label_halo: "#121b18",
  state_label: "#8b9a93",
  state_label_halo: "#121b18",
  roads_label_major: "#c6d1cc",
  roads_label_major_halo: "#121b18",
  roads_label_minor: "#a9b7b1",
  roads_label_minor_halo: "#121b18",
};

export type OfflineLook = "map" | "night";

const flavorFor = (look: OfflineLook): Flavor => (look === "night" ? OPENGRAVEL_NIGHT_FLAVOR : OPENGRAVEL_FLAVOR);

export interface MapLibreProtocolHost {
  addProtocol(name: string, action: (params: { url: string }, abort: AbortController) => Promise<{ data: unknown }>): void;
}

/**
 * A downloaded archive as a pmtiles source. The key carries the file's
 * modification time, so an updated archive is a new source rather than a
 * stale handle on bytes that were replaced.
 */
export function archiveSource(file: File): Source {
  const key = `ogv-${file.name.replace(/\.pmtiles$/, "")}-${file.lastModified.toString(36)}`;
  return {
    getKey: () => key,
    getBytes: async (offset, length) => ({ data: await file.slice(offset, offset + length).arrayBuffer() }),
  };
}

let protocol: Protocol | null = null;
const addedFiles = new Set<string>();

async function assetResponse(path: string): Promise<Response> {
  if (typeof caches !== "undefined") {
    const cached = await (await caches.open(BASEMAP_ASSET_CACHE)).match(path);
    if (cached !== undefined) return cached;
  }
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Offline map asset ${path} is unavailable (${response.status}).`);
  return response;
}

/** Registers the two protocols once per page. */
function ensureProtocols(maplibre: MapLibreProtocolHost): Protocol {
  if (protocol !== null) return protocol;
  protocol = new Protocol();
  maplibre.addProtocol("pmtiles", protocol.tile as never);
  maplibre.addProtocol("ogvasset", async (params) => {
    const path = params.url.replace(/^ogvasset:\/\//, "/");
    const response = await assetResponse(decodeURI(path));
    const data = path.endsWith(".json") ? await response.json() : await response.arrayBuffer();
    return { data };
  });
  // A kept ride's tiles (R3-7). A tile that was never kept draws as blank
  // ground: the map shows nothing there rather than something it guessed.
  maplibre.addProtocol("ogvride", async (params) => {
    const [z, x, y] = params.url.replace(/^ogvride:\/\//, "").split("/").map(Number);
    if (![z, x, y].every((value) => Number.isInteger(value))) return { data: new ArrayBuffer(0) };
    const data = await readKeptTile(rideTilePath({ z: z!, x: x!, y: y! })).catch(() => null);
    return { data: data ?? new ArrayBuffer(0) };
  });
  return protocol;
}

/** The offline style drawn from kept rides' tiles alone. */
export function keptRideBasemapStyle(look: OfflineLook = "map"): Record<string, unknown> {
  const flavor = flavorFor(look);
  const id = "ogv-kept";
  const prefix = (layer: { id: string }) => ({ ...layer, id: `${id}-${layer.id}` });
  return {
    version: 8,
    glyphs: "ogvasset://basemap-assets/fonts/{fontstack}/{range}.pbf",
    sprite: "ogvasset://basemap-assets/sprites/light",
    sources: {
      [id]: {
        type: "vector",
        tiles: ["ogvride://{z}/{x}/{y}"],
        minzoom: RIDE_PACK_MIN_ZOOM,
        maxzoom: RIDE_PACK_MAX_ZOOM,
        attribution: OFFLINE_BASEMAP_ATTRIBUTION,
      },
    },
    layers: [
      ...layers(id, flavor, { lang: "en" }).filter((layer) => layer.type !== "symbol").map(prefix),
      ...layers(id, flavor, { lang: "en", labelsOnly: true }).map(prefix),
    ],
  };
}

/** The style for these archives, one vector source per region. */
export function offlineBasemapStyle(archiveKeys: readonly string[], look: OfflineLook = "map"): Record<string, unknown> {
  const flavor = flavorFor(look);
  const sources: Record<string, unknown> = {};
  const baseLayers: unknown[] = [];
  const labelLayers: unknown[] = [];
  archiveKeys.forEach((key, index) => {
    const id = `ogv-offline-${index}`;
    sources[id] = { type: "vector", url: `pmtiles://${key}`, attribution: OFFLINE_BASEMAP_ATTRIBUTION };
    const prefix = (layer: { id: string }) => ({ ...layer, id: `${id}-${layer.id}` });
    // Every region's ground first, then every region's labels, so one area's
    // fills never cover a neighbour's town names along a shared border.
    const ground = layers(id, flavor, { lang: "en" }).filter((layer) => layer.type !== "symbol");
    baseLayers.push(...(index === 0 ? ground : ground.filter((layer) => layer.type !== "background")).map(prefix));
    labelLayers.push(...layers(id, flavor, { lang: "en", labelsOnly: true }).map(prefix));
  });
  return {
    version: 8,
    glyphs: "ogvasset://basemap-assets/fonts/{fontstack}/{range}.pbf",
    sprite: "ogvasset://basemap-assets/sprites/light",
    sources,
    layers: [...baseLayers, ...labelLayers],
  };
}

/** The archives that reach what the map is looking at. One that cannot be read draws nothing there either. */
async function archivesAround<T extends { readonly file: File }>(archives: readonly T[], { lon, lat, zoom }: MapView): Promise<T[]> {
  // The middle of the map may lie just outside an area the rest of it shows.
  const reach = 360 / 2 ** zoom;
  const reaches = await Promise.all(archives.map(async ({ file }) => {
    const header = await new PMTiles(archiveSource(file)).getHeader().catch(() => null);
    return header !== null && lon >= header.minLon - reach && lon <= header.maxLon + reach && lat >= header.minLat - reach && lat <= header.maxLat + reach;
  }));
  return archives.filter((_, index) => reaches[index]);
}

/** Where a map is looking. */
export interface MapView {
  readonly lon: number;
  readonly lat: number;
  readonly zoom: number;
}

/**
 * The offline style when this device holds at least one archive, with its
 * protocols registered; `null` when there is nothing downloaded to draw.
 *
 * `view` is what a map already on screen is showing: a ride kept in another state
 * is not worth trading it for blank ground.
 */
export async function prepareOfflineBasemap(maplibre: MapLibreProtocolHost, look: OfflineLook = "map", view: MapView | null = null): Promise<Record<string, unknown> | null> {
  let archives: { readonly regionId: string; readonly file: File }[];
  try {
    archives = await new BasemapArchiveStore().installed();
  } catch {
    return null;
  }
  if (view !== null) archives = await archivesAround(archives, view);
  if (archives.length === 0) {
    // No downloaded area here: a ride kept for no signal still draws its corridor.
    if (!(await (view === null ? hasKeptTiles() : hasKeptTiles(rideTilePathsAround(view))))) return null;
    ensureProtocols(maplibre);
    return keptRideBasemapStyle(look);
  }
  const registered = ensureProtocols(maplibre);
  const keys = archives.map((archive) => {
    const source = archiveSource(archive.file);
    const key = source.getKey();
    if (!addedFiles.has(key)) {
      registered.add(new PMTiles(source));
      addedFiles.add(key);
    }
    return key;
  });
  return offlineBasemapStyle(keys, look);
}
