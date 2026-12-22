/**
 * The one pure projection behind every drawn route line in the UI: a recorded
 * track's preview in My rides, and the ride screen's finish sketch. The line's
 * own extent is fitted into a viewBox in its true shape, north up and centred,
 * with a fixed padding. No map, no tiles, no token — geography never leaves the browser to be drawn.
 */

import type { Coordinate } from "@/domain/ride/types";

export interface TrackProjectionBox {
  readonly width: number;
  readonly height: number;
  readonly padding: number;
}

/** The library thumbnail's box: square like its frame, with 6 px of breathing room. */
export const LIBRARY_TRACK_BOX: TrackProjectionBox = { width: 80, height: 80, padding: 6 };

export interface ProjectedPoint {
  readonly x: number;
  readonly y: number;
}

/**
 * Projects `coordinates` into `box`, using `extent` for the bounds. Passing the
 * whole line as the extent and only part of it as the coordinates is how a
 * split line (ridden so far, still to ride) stays on one shared scale.
 */
export function projectTrackPoints(
  extent: readonly Coordinate[],
  coordinates: readonly Coordinate[],
  box: TrackProjectionBox,
): readonly ProjectedPoint[] {
  if (extent.length < 2) return [];
  const longitudes = extent.map((coordinate) => coordinate.lon);
  const latitudes = extent.map((coordinate) => coordinate.lat);
  const minLon = Math.min(...longitudes);
  const maxLon = Math.max(...longitudes);
  const minLat = Math.min(...latitudes);
  const maxLat = Math.max(...latitudes);
  // A degree of longitude is shorter than one of latitude; one scale for both keeps the shape.
  const lonShrink = Math.cos(((minLat + maxLat) / 2) * (Math.PI / 180));
  const width = (maxLon - minLon) * lonShrink;
  const height = maxLat - minLat;
  const scale = Math.min((box.width - box.padding * 2) / width, (box.height - box.padding * 2) / height);
  const fitted = Number.isFinite(scale) ? scale : 0;
  const left = (box.width - width * fitted) / 2;
  const top = (box.height - height * fitted) / 2;
  return coordinates.map((coordinate) => ({
    x: left + (coordinate.lon - minLon) * lonShrink * fitted,
    y: top + (maxLat - coordinate.lat) * fitted,
  }));
}

/** The projected points as SVG `polyline` data, one decimal as the box is drawn. */
export function toPolylinePoints(points: readonly ProjectedPoint[]): string {
  return points.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
}
