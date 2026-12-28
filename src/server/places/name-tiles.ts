/**
 * The businesses of the riding area, by name, as map tiles from our own place
 * file. The hosted map names a handful in a town; the file knows all of them.
 *
 * Only what a sign on the road would say: its parks, historic sites and clinics
 * are left to the hosted map, because the file puts some of those in the wrong
 * town. The tiles speak the hosted map's own words (`class`, `maki`,
 * `filterrank`), so one set of marks draws both.
 */

import { isNotAStop } from "@/application/places/food-runs";
import type { IndexedPlace, PlaceArea, PlaceIndex } from "@/server/geocoding/place-index";
import { TILE_EXTENT, pointTile } from "@/server/places/vector-tile";

export const NAME_TILE_LAYER = "poi_label";
export const NAME_TILE_MIN_ZOOM = 12;
/** Closer than this the map stretches the last tile, which holds everything there is room for. */
export const NAME_TILE_MAX_ZOOM = 14;

interface Mark { readonly class: string; readonly maki: string; /** Who is shown first where only a few fit. */ readonly turn: number }
const MARKS: Readonly<Record<string, Mark>> = {
  gas: { class: "motorist", maki: "fuel", turn: 0 },
  moto: { class: "commercial_services", maki: "car-repair", turn: 1 },
  food: { class: "food_and_drink", maki: "restaurant", turn: 2 },
  coffee: { class: "food_and_drink", maki: "cafe", turn: 2 },
  treat: { class: "food_and_drink", maki: "ice-cream", turn: 2 },
  lodging: { class: "lodging", maki: "lodging", turn: 3 },
  camp: { class: "lodging", maki: "campsite", turn: 3 },
  bar: { class: "food_and_drink", maki: "bar", turn: 4 },
  beer: { class: "food_and_drink", maki: "beer", turn: 4 },
  shop: { class: "store_like", maki: "shop", turn: 5 },
};
const REPAIR: Mark = { class: "commercial_services", maki: "car-repair", turn: 4 };
const STORE: Mark = { class: "store_like", maki: "shop", turn: 6 };
/** Of all the other listings, the ones with a shop front. The words are the file's own. */
const REPAIRS = ["Automotive repair", "Tire shop", "Tire dealer and repair", "Auto body shop"];
const STORES = [
  "Pharmacy", "Bank", "Bank or credit union", "Post office", "Laundromat", "Liquor store", "Discount store", "Department store", "Warehouse club store",
  "Clothing store", "Shoe store", "Sporting goods store", "Building supply store", "Furniture store", "Electronics store", "Mobile phone store", "Bookstore",
  "Antique store", "Gift shop", "Pet store", "Florist", "Flowers and gifts store", "Jewelry store", "Butcher shop", "Farmers market", "Specialty foods store",
  "Nursery and gardening store", "Hair salon", "Barber", "Nail salon", "Auto dealer", "Car wash", "Shopping mall",
];
const OTHERS: ReadonlyMap<string, Mark> = new Map([...REPAIRS.map((what) => [what, REPAIR] as const), ...STORES.map((what) => [what, STORE] as const)]);

/** Somebody's cabin to rent by the week has no sign to ride up to, and a parking spot is no shop. */
const NO_SIGN = new Set(["Holiday rental home", "Cabin", "Cottage", "Service apartment", "Motorcycle parking"]);
const markOf = (place: IndexedPlace, kind: string): Mark | undefined =>
  NO_SIGN.has(place.what) || (place.what === "Lodging" && place.brand === "") ? undefined : MARKS[kind] ?? OTHERS.get(place.what);

/** "Line-X of Delaware Valley - Hatboro" is its name and then some. */
export function signName(name: string): string {
  const bare = name.replace(/\s+#\s?\d+$/, "");
  const short = bare.length <= 26 ? bare : bare.split(/\s[-–|:]\s|\s?\(|,\s/)[0]!.trim();
  return short.length < 3 ? bare : short;
}

export interface TileAddress { readonly z: number; readonly x: number; readonly y: number }

export function tileAddress(z: string, x: string, y: string): TileAddress | null {
  const parts = [z, x, y.replace(/\.(?:mvt|pbf)$/, "")];
  if (!parts.every((part) => /^\d{1,6}$/.test(part))) return null;
  const [zoom, column, row] = parts.map(Number) as [number, number, number];
  return zoom >= NAME_TILE_MIN_ZOOM && zoom <= NAME_TILE_MAX_ZOOM && column < 2 ** zoom && row < 2 ** zoom ? { z: zoom, x: column, y: row } : null;
}

const latitudeAt = (row: number, count: number): number => (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / count))) * 180) / Math.PI;
export function tileArea({ z, x, y }: TileAddress): PlaceArea {
  const count = 2 ** z;
  return { west: (x / count) * 360 - 180, east: ((x + 1) / count) * 360 - 180, north: latitudeAt(y, count), south: latitudeAt(y + 1, count) };
}

/** The tile in squares of 64 points on the glass, about the room one name needs. */
const SQUARES = 8;
/** How many a square may hold: a few far out, and at the last zoom enough for a rider who goes on zooming in. */
const IN_A_SQUARE: Readonly<Record<number, number>> = { 12: 2, 13: 3, 14: 14 };
/** How many listings a tile looks at. Reading a whole city for forty names holds up everybody else. */
const READ: Readonly<Record<number, number>> = { 12: 1_000, 13: 1_600, 14: 4_000 };
/** Two listings of one business stand this close, in tile units at zoom 14: about 100 m. */
const SAME_SPOT = 220;
const RANK_LAST = 5;

const plain = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** The names on one tile, or `null` when the file cannot answer. */
export function nameTile(index: PlaceIndex, address: TileAddress): Uint8Array<ArrayBuffer> | null {
  const close = address.z === NAME_TILE_MAX_ZOOM;
  const area = tileArea(address);
  const found = index.namesWithin(area, Object.keys(MARKS), close ? [...OTHERS.keys()] : [], READ[address.z]!);
  if (found === null) return null;
  const count = 2 ** address.z;
  const near = SAME_SPOT / 2 ** (NAME_TILE_MAX_ZOOM - address.z);
  const seen = new Map<string, { readonly x: number; readonly y: number }[]>();
  const squares = new Map<number, { readonly place: IndexedPlace; readonly mark: Mark; readonly x: number; readonly y: number }[]>();
  const listed = found.flatMap(({ place, kind }) => {
    const mark = markOf(place, kind);
    return mark === undefined || (mark.class === "food_and_drink" && isNotAStop(place.name)) ? [] : [{ place, mark }];
  });
  for (const { place, mark } of listed.sort((a, b) => a.mark.turn - b.mark.turn || b.place.weight - a.place.weight)) {
    const { lat, lon } = place.coordinate;
    const sine = Math.sin((lat * Math.PI) / 180);
    const x = Math.round((((lon + 180) / 360) * count - address.x) * TILE_EXTENT);
    const y = Math.round(((0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI)) * count - address.y) * TILE_EXTENT);
    if (x < 0 || y < 0 || x >= TILE_EXTENT || y >= TILE_EXTENT) continue;
    const key = plain(signName(place.name));
    const twins = seen.get(key) ?? [];
    if (twins.some((twin) => Math.hypot(twin.x - x, twin.y - y) < near)) continue;
    seen.set(key, [...twins, { x, y }]);
    const square = Math.floor((y / TILE_EXTENT) * SQUARES) * SQUARES + Math.floor((x / TILE_EXTENT) * SQUARES);
    const there = squares.get(square) ?? [];
    there.push({ place, mark, x, y });
    squares.set(square, there);
  }
  const points = [...squares.values()].flatMap((there) => {
    // The best of each kind before the second best of any: a pump, a diner and a motel say more than three pizzerias.
    const nth = new Map<string, number>();
    return there.map((entry) => {
      const turn = nth.get(entry.mark.maki) ?? 0;
      nth.set(entry.mark.maki, turn + 1);
      return { ...entry, order: turn * 10 + entry.mark.turn };
    }).sort((a, b) => a.order - b.order).slice(0, IN_A_SQUARE[address.z]).map(({ place, mark, x, y }, at) => ({
      id: Number(place.id.replace(/\D/g, "")), x, y,
      properties: { name: signName(place.name), class: mark.class, maki: mark.maki, filterrank: Math.min(RANK_LAST, at) },
    }));
  });
  return pointTile(NAME_TILE_LAYER, points);
}
