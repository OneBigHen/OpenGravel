/**
 * Gives the buildings beside a ride the colour of their own roof, read from the same
 * aerial photo that colours the trees, and hands each to the layer that draws its
 * roof and its shadow. One the photo does not cover keeps the hour's plain stone.
 */

import type { Coordinate } from "@/domain/ride/types";

import type { House } from "./ride-roofs-layer";
import { roofOf, type Rgb } from "./ride-trees";
import { areaOf, planOf, roofsOf, type Spot } from "./roof-shape";

const EVERY_MS = 1_500;
const AGAIN_AFTER_METERS = 120;
/** A roof is put up this near; `ride-roofs-layer.ts` takes it down a little farther off. */
const NEAR_METERS = 1_000;
/** A long ride passes more buildings than are worth remembering. */
const MOST_KNOWN = 12_000;

interface Building {
  readonly id?: string | number | undefined;
  readonly properties?: Readonly<Record<string, unknown>> | null;
  readonly geometry: { readonly type: string; readonly coordinates?: unknown };
}
type Target = { readonly source: string; readonly sourceLayer: string; readonly id: string | number };
export interface RoofMap {
  getCenter(): { readonly lng: number; readonly lat: number };
  querySourceFeatures?(source: string, options: { readonly sourceLayer: string }): readonly Building[];
  setFeatureState?(target: Target, state: Readonly<Record<string, unknown>>): void;
  removeFeatureState?(target: Omit<Target, "id"> & { readonly id?: string | number }): void;
}
interface PhotoColours { colourAt(spot: Coordinate): Rgb | null; photos(): number }
interface HouseShelf { has(id: string | number): boolean; add(id: string | number, house: House): void; remove(id: string | number): void }

const outlineOf = ({ type, coordinates }: Building["geometry"]): readonly number[][] =>
  (type === "Polygon" ? (coordinates as number[][][])[0] : type === "MultiPolygon" ? (coordinates as number[][][][])[0]?.[0] : undefined) ?? [];

/** Shops, halls and garages with a flat top keep it. */
const FLAT = /commercial|retail|industrial|warehouse|office|school|hospital|parking|apartments|supermarket|hangar|roof|public|civic/;
const TALLEST_HOUSE = 12;
/** The map measures a house to its ridge; its walls end where the roof begins. */
const LEAST_WALLS = 2.8;
const MOST_WALLS = 6;
/** A plain building this much taller than it is wide is a mistake in the map, unless it says it is a tower. */
const SLENDER = 1.1;
const TOWER = /tower|silo|chimney|church|chapel|cathedral|water|storage_tank|lighthouse|mast/;
/** Walls are paler than the roof over them: siding and stone. */
const SIDING: Rgb = [0.93, 0.9, 0.84];
/** The photo's colour of a roof it does not show, out of 255. */
const PLAIN: Rgb = [150, 146, 140];

/** The rules the walls are drawn by (`buildingExtrusionLayerSpec`): no wall, no roof and no shadow. */
export function standsUp(properties: Building["properties"]): boolean {
  const said = (name: string): string => String(properties?.[name] ?? "");
  return !["true", "1"].includes(said("hide_3d")) && ["", "true"].includes(said("extrude")) && said("underground") !== "true";
}

/** A building as it stands beside the ride; `null` for one that is not drawn standing. Only a house gets roofs; a `piece` of a cut building keeps the map's own height and top. */
export function houseOf({ id, geometry, properties }: Building, middle: Coordinate, colour: Rgb, piece = false): House | null {
  const height = Number(properties?.["render_height"] ?? properties?.["height"] ?? 6);
  const base = Number(properties?.["render_min_height"] ?? properties?.["min_height"] ?? 0);
  if (!standsUp(properties) || !(height > 0) || base > 0) return null;
  const east = 111_320 * Math.cos((middle.lat * Math.PI) / 180);
  const ring = outlineOf(geometry).slice(1).map(([lon, lat]): Spot => [(lon! - middle.lon) * east, (middle.lat - lat!) * 111_320]);
  const plan = planOf(ring);
  if (plan === null) return null;
  const type = String(properties?.["type"] ?? "");
  const roofs = piece || FLAT.test(type) || TOWER.test(type) || height > TALLEST_HOUSE ? [] : roofsOf(plan);
  const most = piece || TOWER.test(type) ? height : Math.max(LEAST_WALLS * 2, SLENDER * Math.sqrt(plan.area));
  const walls = roofs.length > 0 ? Math.min(MOST_WALLS, Math.max(LEAST_WALLS, height - roofs[0]!.rise)) : Math.min(height, most);
  return { lon: middle.lon, lat: middle.lat, plan, roofs, walls, colour, ring, type, id: id ?? `${middle.lon},${middle.lat}` };
}

/** The middle of a building's outer edge; `null` for a shape that is not a building. */
export function middleOf(geometry: Building["geometry"]): Coordinate | null {
  const ring = outlineOf(geometry);
  if (ring.length < 4) return null;
  const spots = ring.slice(1);
  return { lon: spots.reduce((sum, [lon]) => sum + lon!, 0) / spots.length, lat: spots.reduce((sum, [, lat]) => sum + lat!, 0) / spots.length };
}

/** One of each building: the map cuts one that lies over two of its squares, and only the largest piece speaks for it. */
function whole(buildings: readonly Building[]): ReadonlyMap<string | number, { readonly building: Building; readonly cut: boolean; readonly pieces: readonly Building[] }> {
  const found = new Map<string | number, { building: Building; size: number; cut: boolean; pieces: Building[] }>();
  for (const building of buildings) {
    if (building.id === undefined) continue;
    const size = areaOf(outlineOf(building.geometry) as unknown as readonly Spot[]);
    const known = found.get(building.id);
    if (known === undefined) { found.set(building.id, { building, size, cut: false, pieces: [building] }); continue; }
    const [one, other] = [middleOf(known.building.geometry), middleOf(building.geometry)];
    const cut = known.cut || (one !== null && other !== null && metersFrom(one, other) > SAME_PIECE_METERS) || Math.abs(known.size - size) > 0.15 * Math.max(known.size, size);
    const middle = other;
    const fresh = middle !== null && known.pieces.length < MOST_PIECES && known.pieces.every((piece) => { const its = middleOf(piece.geometry); return its === null || metersFrom(its, middle) > SAME_PIECE_METERS; });
    const pieces = fresh ? [...known.pieces, building] : known.pieces;
    found.set(building.id, size > known.size ? { building, size, cut, pieces } : { ...known, cut, pieces });
  }
  return found;
}

/** A building in more pieces than this is a stadium or a mistake. */
const MOST_PIECES = 6;
/** Two pieces of one building this far apart are not the same piece seen twice. */
const SAME_PIECE_METERS = 3;
const metersFrom = (a: Coordinate, b: Coordinate): number => Math.hypot((a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180), a.lat - b.lat) * 111_320;
const mixed = (from: Rgb, to: Rgb, share: number): Rgb => [0, 1, 2].map((at) => from[at]! + (to[at]! - from[at]!) * share) as unknown as Rgb;

export interface RideRoofs { paint(map: RoofMap, source: string, colours: PhotoColours, now: number, shelf?: HouseShelf): void; /** Gives every building its own height and colour back. */ clear(map: RoofMap, source: string): void }

export function createRideRoofs(): RideRoofs {
  const painted = new Map<string | number, House | null>();
  let [last, photos] = [Number.NEGATIVE_INFINITY, -1];
  let from: Coordinate | null = null;
  return {
    clear(map, source) {
      painted.clear();
      photos = -1;
      map.removeFeatureState?.({ source, sourceLayer: "building" });
    },
    paint(map, source, colours, now, shelf) {
      if (now - last < EVERY_MS || map.querySourceFeatures === undefined || map.setFeatureState === undefined) return;
      const { lng, lat } = map.getCenter();
      const here = { lon: lng, lat };
      if (photos === colours.photos() && from !== null && metersFrom(here, from) < AGAIN_AFTER_METERS) return;
      [last, photos, from] = [now, colours.photos(), here];
      const near = whole(map.querySourceFeatures(source, { sourceLayer: "building" }));
      if (painted.size > MOST_KNOWN) {
        for (const id of painted.keys()) if (!near.has(id)) { painted.delete(id); map.removeFeatureState?.({ source, sourceLayer: "building", id }); }
      }
      for (const [id, { building, cut, pieces }] of near) {
        let house = painted.get(id);
        if (house === undefined) {
          const middle = middleOf(building.geometry);
          const colour = middle === null ? null : colours.colourAt(middle);
          if (middle === null || colour === null || metersFrom(here, middle) > NEAR_METERS) continue;
          const roof = roofOf(colour);
          house = cut ? null : houseOf(building, middle, roof);
          const [r, g, b] = house !== null && house.roofs.length > 0 ? mixed(roof, SIDING, 0.7) : roof;
          map.setFeatureState({ source, sourceLayer: "building", id }, { roof: true, r, g, b, ...(house === null ? {} : { walls: house.walls }) });
          painted.set(id, house);
        }
        // Its other half came in later: the walls go back to the map's own.
        if (cut && house !== null) {
          house = null;
          painted.set(id, null);
          shelf?.remove(id);
          map.setFeatureState({ source, sourceLayer: "building", id }, { walls: null });
        }
        // Cut where two squares of the map meet, each piece reaches a little past the cut: together they have walls all round.
        if (cut && shelf !== undefined) {
          for (const part of pieces) {
            const middle = middleOf(part.geometry);
            const name = middle === null ? "" : `${id}/${middle.lon.toFixed(5)},${middle.lat.toFixed(5)}`;
            if (middle === null || shelf.has(name) || metersFrom(here, middle) > NEAR_METERS) continue;
            const [r, g, b] = roofOf(colours.colourAt(middle) ?? PLAIN);
            const standing = houseOf(part, middle, [r, g, b], true);
            if (standing !== null) shelf.add(name, standing);
          }
        }
        // One that was passed and taken down goes up again on the way back.
        if (house !== null && shelf !== undefined && !shelf.has(id) && metersFrom(here, house) < NEAR_METERS) shelf.add(id, house);
      }
    },
  };
}
