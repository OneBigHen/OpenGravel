/**
 * Layers that are a picture laid on the map, straight from a public service
 * that lets any page load it. Adding one is an entry here and its words in the
 * catalog. The list is the drawing order, bottom first.
 *
 * Snow, lightning and rock came by way of God's Eye View
 * (github.com/bilawalsidhu/gods-eye-view), whose catalogue of open data led us to them.
 */

import type { MapLayerId } from "./catalog";

export interface RasterOverlay {
  readonly layerId: MapLayerId;
  /** `{z}/{x}/{y}` or `{bbox-epsg-3857}`. */
  readonly tiles: string;
  readonly tileSize: 256 | 512;
  /** Past this the last picture is stretched: the data holds nothing finer. */
  readonly maxZoom: number;
  readonly opacity: number;
  readonly attribution: string;
}

const LIGHTNING_KEEPS_MS = 10 * 60_000;

/** USGS The National Map topographic tiles (public domain, no key). */
const OVERLAYS: readonly RasterOverlay[] = [
  { layerId: "usgs-topo", tiles: "https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}", tileSize: 256, maxZoom: 16, opacity: 0.92, attribution: "Map © USGS The National Map" },
  { layerId: "geology", tiles: "https://tiles.macrostrat.org/carto/{z}/{x}/{y}.png", tileSize: 512, maxZoom: 12, opacity: 0.5, attribution: "Rock © Macrostrat (CC BY 4.0)" },
  { layerId: "snow-depth", tiles: "https://mapservices.weather.noaa.gov/raster/rest/services/snow/NOHRSC_Snow_Analysis/MapServer/export?bbox={bbox-epsg-3857}&bboxSR=3857&imageSR=3857&size=512,512&format=png32&transparent=true&layers=show:3&f=image", tileSize: 512, maxZoom: 9, opacity: 0.65, attribution: "Snow: NOAA NOHRSC" },
  { layerId: "lightning", tiles: "https://nowcoast.noaa.gov/geoserver/observations/lightning_detection/ows?service=WMS&version=1.1.1&request=GetMap&layers=ldn_lightning_strike_density&styles=&format=image/png&transparent=true&srs=EPSG:3857&width=512&height=512&bbox={bbox-epsg-3857}", tileSize: 512, maxZoom: 8, opacity: 0.8, attribution: "Lightning: NOAA/NWS nowCOAST, derived from Vaisala NLDN/GLD360" },
];

/** The picture layers that are on. Lightning is a new picture every ten minutes, so its address says which. */
export function rasterOverlays(enabled: readonly MapLayerId[], now: number): readonly RasterOverlay[] {
  return OVERLAYS.filter(({ layerId }) => enabled.includes(layerId))
    .map((overlay) => (overlay.layerId === "lightning" ? { ...overlay, tiles: `${overlay.tiles}&turn=${Math.floor(now / LIGHTNING_KEEPS_MS)}` } : overlay));
}

export const RASTER_OVERLAY_IDS: readonly MapLayerId[] = OVERLAYS.map(({ layerId }) => layerId);
