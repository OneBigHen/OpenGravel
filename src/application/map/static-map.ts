/**
 * A real map behind a route thumbnail (owner, 2026-09-26: "people will need to
 * see bearings like towns"). The Mapbox Static Images API renders the same
 * Outdoors style the live map uses, with the route drawn on it, as one cached
 * image — a hundred cards cannot each hold a live WebGL map.
 *
 * The line is thinned to a bounded number of points so the URL stays well
 * under the API's length limit whatever the route.
 */

import type { Coordinate } from "@/domain/ride/types";

const STYLE = "mapbox/outdoors-v12";
/**
 * The dark style a static image can name. The live map's own Night terrain
 * repaint is built in the browser and cannot be requested from the Static
 * Images API, so the image uses Mapbox's quiet dark style: towns and roads in
 * greys the ember route reads over, never the navigation style's bright teal
 * highways competing with the ride (2026-12-13), and never a daylight picture
 * under Night chrome.
 */
const NIGHT_STYLE = "mapbox/dark-v11";
/** `NEXT_PUBLIC_OGV_ROUTE_PICTURES=none` asks Mapbox for no still pictures, whatever draws the live map. */
export function routePicturesOff(): boolean {
  return process.env.NEXT_PUBLIC_OGV_ROUTE_PICTURES?.trim().toLowerCase() === "none";
}
/** Only a public token draws a picture: an empty one must not become a request. */
const usable = (token: string | undefined): token is string => token?.startsWith("pk.") === true && !routePicturesOff();
const MAX_POINTS = 80;
const ROUTE_COLOR = "d65a36";

function thin(line: readonly Coordinate[]): readonly Coordinate[] {
  if (line.length <= MAX_POINTS) return line;
  const step = (line.length - 1) / (MAX_POINTS - 1);
  return Array.from({ length: MAX_POINTS }, (_, index) => line[Math.round(index * step)]!);
}

/** Google's encoded polyline, precision 5, as the Static Images API reads it. */
export function encodePolyline(line: readonly Coordinate[]): string {
  let lastLat = 0;
  let lastLon = 0;
  let out = "";
  const encode = (value: number): void => {
    let v = value < 0 ? ~(value << 1) : value << 1;
    while (v >= 0x20) {
      out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    out += String.fromCharCode(v + 63);
  };
  for (const point of line) {
    const lat = Math.round(point.lat * 1e5);
    const lon = Math.round(point.lon * 1e5);
    encode(lat - lastLat);
    encode(lon - lastLon);
    lastLat = lat;
    lastLon = lon;
  }
  return out;
}

export interface StaticRouteMapOptions {
  readonly token: string;
  /** CSS pixels; the image is requested at 2x. */
  readonly width: number;
  readonly height: number;
  /** Line colour as six hex digits; the ember route colour by default. */
  readonly color?: string;
  /** Draw on the night navigation style so a Night list is not a wall of daylight. */
  readonly night?: boolean;
}

/** The image URL, or `null` when the line cannot be drawn. */
export function staticRouteMapUrl(line: readonly Coordinate[], options: StaticRouteMapOptions): string | null {
  if (!usable(options.token) || line.length < 2) return null;
  const encoded = encodeURIComponent(encodePolyline(thin(line)));
  // A white casing under the ember line, so the route reads over any terrain.
  const casing = options.night === true ? "1b2421" : "ffffff";
  // A thumbnail is small: the ride is the subject, so it is drawn bold.
  const overlay = `path-8+${casing}-0.95(${encoded}),path-4+${options.color ?? ROUTE_COLOR}-1(${encoded})`;
  const width = Math.max(64, Math.min(1280, Math.round(options.width)));
  const height = Math.max(64, Math.min(1280, Math.round(options.height)));
  const padding = Math.round(Math.min(width, height) * 0.12);
  return `https://api.mapbox.com/styles/v1/${options.night === true ? NIGHT_STYLE : STYLE}/static/${overlay}/auto/${width}x${height}@2x`
    + `?padding=${padding}&logo=false&attribution=false&access_token=${encodeURIComponent(options.token)}`;
}

/**
 * A map with the ride's authored points pinned (a planned ride keeps no line):
 * start in Signal Blue, stops in Golden Hour, finish in Ember.
 */
export function staticPointsMapUrl(points: readonly Coordinate[], options: StaticRouteMapOptions): string | null {
  if (!usable(options.token) || points.length === 0) return null;
  const pins = points.slice(0, 12).map((point, index) => {
    const color = index === 0 ? "397c96" : index === points.length - 1 ? ROUTE_COLOR : "c99a46";
    return `pin-s+${color}(${point.lon.toFixed(5)},${point.lat.toFixed(5)})`;
  });
  const width = Math.max(64, Math.min(1280, Math.round(options.width)));
  const height = Math.max(64, Math.min(1280, Math.round(options.height)));
  const padding = Math.round(Math.min(width, height) * 0.2);
  // One point has no extent to fit: frame it at a town-level zoom instead.
  const view = points.length === 1 ? `${points[0]!.lon.toFixed(5)},${points[0]!.lat.toFixed(5)},11` : "auto";
  return `https://api.mapbox.com/styles/v1/${options.night === true ? NIGHT_STYLE : STYLE}/static/${pins.join(",")}/${view}/${width}x${height}@2x`
    + `?${view === "auto" ? `padding=${padding}&` : ""}logo=false&attribution=false&access_token=${encodeURIComponent(options.token)}`;
}

/** Mapbox's world is 512 CSS pixels wide at zoom 0. */
const WORLD_PIXELS = 512;
/** Closer than this a short ride is a line on blank blocks. */
const AREA_MAX_ZOOM = 15;

export interface StaticAreaMap {
  /** The map of the area alone; `null` without a token. The line is not in the request. */
  readonly url: string | null;
  /** Where a point of the ride falls on that picture, in its CSS pixels. */
  readonly project: (point: Coordinate) => { readonly x: number; readonly y: number };
}

/**
 * The map around a line, for a picture that draws the line itself: every point
 * of it, over the real roads, instead of the {@link MAX_POINTS} a URL has room
 * for. The recorded line stays on the device; Mapbox is asked for a place.
 */
export function staticAreaMap(
  line: readonly Coordinate[],
  options: { readonly token: string | undefined; readonly width: number; readonly height: number; readonly padding: number; readonly night?: boolean },
): StaticAreaMap | null {
  if (line.length < 2) return null;
  const across = ({ lon }: Coordinate): number => (lon + 180) / 360;
  const down = ({ lat }: Coordinate): number => {
    const sin = Math.sin((lat * Math.PI) / 180);
    return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
  };
  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const point of line) {
    left = Math.min(left, across(point)); right = Math.max(right, across(point));
    top = Math.min(top, down(point)); bottom = Math.max(bottom, down(point));
  }
  const { width, height, padding } = options;
  const fit = Math.min((width - 2 * padding) / (right - left), (height - 2 * padding) / (bottom - top)) / WORLD_PIXELS;
  // Rounded down, so the line never runs under the padding.
  const zoom = Math.max(0, Math.min(AREA_MAX_ZOOM, Math.floor(Math.log2(fit) * 100) / 100));
  const world = WORLD_PIXELS * 2 ** zoom;
  const middle = { x: (left + right) / 2, y: (top + bottom) / 2 };
  const lon = (middle.x * 360 - 180).toFixed(5);
  const lat = ((Math.atan(Math.sinh(Math.PI * (1 - 2 * middle.y))) * 180) / Math.PI).toFixed(5);
  return {
    url: !usable(options.token) ? null
      : `https://api.mapbox.com/styles/v1/${options.night === true ? NIGHT_STYLE : STYLE}/static/${lon},${lat},${zoom}/${width}x${height}@2x`
        + `?logo=false&attribution=false&access_token=${encodeURIComponent(options.token)}`,
    project: (point) => ({ x: (across(point) - middle.x) * world + width / 2, y: (down(point) - middle.y) * world + height / 2 }),
  };
}
