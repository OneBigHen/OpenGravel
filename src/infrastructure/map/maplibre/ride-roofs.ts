/**
 * Gives the houses beside a ride the colour of their own roof, read from the same
 * aerial photo that colours the trees. The colour is told to the building once
 * (`setFeatureState`); one the photo does not cover keeps the hour's plain stone.
 */

import type { Coordinate } from "@/domain/ride/types";

import type { House } from "./ride-roofs-layer";
import { roofOf, type Rgb } from "./ride-trees";
import { roofShape, type Spot } from "./roof-shape";

const EVERY_MS = 1_500;
const AGAIN_AFTER_METERS = 120;

interface Building {
  readonly id?: string | number | undefined;
  readonly properties?: Readonly<Record<string, unknown>> | null;
  readonly geometry: { readonly type: string; readonly coordinates?: unknown };
}
export interface RoofMap {
  getCenter(): { readonly lng: number; readonly lat: number };
  querySourceFeatures?(source: string, options: { readonly sourceLayer: string }): readonly Building[];
  setFeatureState?(target: { readonly source: string; readonly sourceLayer: string; readonly id: string | number }, state: Readonly<Record<string, unknown>>): void;
}
interface PhotoColours { colourAt(spot: Coordinate): Rgb | null; photos(): number }

const outlineOf = ({ type, coordinates }: Building["geometry"]): readonly number[][] =>
  (type === "Polygon" ? (coordinates as number[][][])[0] : type === "MultiPolygon" ? (coordinates as number[][][][])[0]?.[0] : undefined) ?? [];

/** Shops, halls and garages with a flat top keep it. */
const FLAT = /commercial|retail|industrial|warehouse|office|school|hospital|parking|apartments|supermarket|hangar|roof|public|civic/;
const TALLEST_WALLS = 9;

/** A house with a pitched roof; `null` for a building that keeps its flat top. */
export function houseOf({ geometry, properties }: Building, middle: Coordinate, colour: Rgb): House | null {
  const height = Number(properties?.["render_height"] ?? properties?.["height"] ?? 6);
  if (FLAT.test(String(properties?.["type"] ?? "")) || !(height > 0) || height > TALLEST_WALLS) return null;
  const east = 111_320 * Math.cos((middle.lat * Math.PI) / 180);
  const shape = roofShape(outlineOf(geometry).slice(1).map(([lon, lat]): Spot => [(lon! - middle.lon) * east, (middle.lat - lat!) * 111_320]));
  return shape === null ? null : { lon: middle.lon, lat: middle.lat, shape, walls: height, colour };
}

/** The middle of a building's outer edge; `null` for a shape that is not a building. */
export function middleOf(geometry: Building["geometry"]): Coordinate | null {
  const ring = outlineOf(geometry);
  if (ring.length < 4) return null;
  const spots = ring.slice(1);
  return { lon: spots.reduce((sum, [lon]) => sum + lon!, 0) / spots.length, lat: spots.reduce((sum, [, lat]) => sum + lat!, 0) / spots.length };
}

export interface RideRoofs { paint(map: RoofMap, source: string, colours: PhotoColours, now: number, pitched?: { add(id: string | number, house: House): void }): void }

export function createRideRoofs(): RideRoofs {
  const painted = new Set<string | number>();
  let [last, photos] = [Number.NEGATIVE_INFINITY, -1];
  let from: Coordinate | null = null;
  return {
    paint(map, source, colours, now, pitched) {
      if (now - last < EVERY_MS || map.querySourceFeatures === undefined || map.setFeatureState === undefined) return;
      const { lng, lat } = map.getCenter();
      const moved = from === null ? Number.POSITIVE_INFINITY : Math.hypot((lng - from.lon) * Math.cos((lat * Math.PI) / 180), lat - from.lat) * 111_320;
      if (photos === colours.photos() && moved < AGAIN_AFTER_METERS) return;
      [last, photos, from] = [now, colours.photos(), { lon: lng, lat }];
      for (const { id, geometry, properties } of map.querySourceFeatures(source, { sourceLayer: "building" })) {
        if (id === undefined || painted.has(id)) continue;
        const middle = middleOf(geometry);
        const colour = middle === null ? null : colours.colourAt(middle);
        if (colour === null) continue;
        const [r, g, b] = roofOf(colour);
        map.setFeatureState({ source, sourceLayer: "building", id }, { roof: true, r, g, b });
        painted.add(id);
        const house = middle === null ? null : houseOf({ geometry, properties }, middle, [r, g, b]);
        if (house !== null) pitched?.add(id, house);
      }
    },
  };
}
