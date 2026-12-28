/**
 * Gives the houses beside a ride the colour of their own roof, read from the same
 * aerial photo that colours the trees. The colour is told to the building once
 * (`setFeatureState`); one the photo does not cover keeps the hour's plain stone.
 */

import type { Coordinate } from "@/domain/ride/types";

import { roofOf, type Rgb } from "./ride-trees";

const EVERY_MS = 1_500;
const AGAIN_AFTER_METERS = 120;

interface Building {
  readonly id?: string | number | undefined;
  readonly geometry: { readonly type: string; readonly coordinates?: unknown };
}
export interface RoofMap {
  getCenter(): { readonly lng: number; readonly lat: number };
  querySourceFeatures?(source: string, options: { readonly sourceLayer: string }): readonly Building[];
  setFeatureState?(target: { readonly source: string; readonly sourceLayer: string; readonly id: string | number }, state: Readonly<Record<string, unknown>>): void;
}
interface PhotoColours { colourAt(spot: Coordinate): Rgb | null; photos(): number }

/** The middle of a building's outer edge; `null` for a shape that is not a building. */
export function middleOf({ type, coordinates }: Building["geometry"]): Coordinate | null {
  const ring = (type === "Polygon" ? (coordinates as number[][][])[0] : type === "MultiPolygon" ? (coordinates as number[][][][])[0]?.[0] : undefined) ?? [];
  if (ring.length < 4) return null;
  const spots = ring.slice(1);
  return { lon: spots.reduce((sum, [lon]) => sum + lon!, 0) / spots.length, lat: spots.reduce((sum, [, lat]) => sum + lat!, 0) / spots.length };
}

export interface RideRoofs { paint(map: RoofMap, source: string, colours: PhotoColours, now: number): void }

export function createRideRoofs(): RideRoofs {
  const painted = new Set<string | number>();
  let [last, photos] = [Number.NEGATIVE_INFINITY, -1];
  let from: Coordinate | null = null;
  return {
    paint(map, source, colours, now) {
      if (now - last < EVERY_MS || map.querySourceFeatures === undefined || map.setFeatureState === undefined) return;
      const { lng, lat } = map.getCenter();
      const moved = from === null ? Number.POSITIVE_INFINITY : Math.hypot((lng - from.lon) * Math.cos((lat * Math.PI) / 180), lat - from.lat) * 111_320;
      if (photos === colours.photos() && moved < AGAIN_AFTER_METERS) return;
      [last, photos, from] = [now, colours.photos(), { lon: lng, lat }];
      for (const { id, geometry } of map.querySourceFeatures(source, { sourceLayer: "building" })) {
        if (id === undefined || painted.has(id)) continue;
        const middle = middleOf(geometry);
        const colour = middle === null ? null : colours.colourAt(middle);
        if (colour === null) continue;
        const [r, g, b] = roofOf(colour);
        map.setFeatureState({ source, sourceLayer: "building", id }, { roof: true, r, g, b });
        painted.add(id);
      }
    },
  };
}
