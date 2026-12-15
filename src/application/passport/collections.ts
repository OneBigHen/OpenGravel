/**
 * Ride Passport collections: which real places a rider can collect, and how
 * close a recorded ride has to pass to stamp one.
 *
 * The places come from the Discover OSM index (see `infra/discover`). This
 * module only classifies them; it holds no data and no clock.
 */

export const PASSPORT_COLLECTION_IDS = [
  "covered-bridges",
  "waterfalls",
  "overlooks",
  "roadside",
  "ruins",
] as const;

export type PassportCollectionId = (typeof PASSPORT_COLLECTION_IDS)[number];

interface CollectionRule {
  readonly id: PassportCollectionId;
  /** Rider-facing name of the collection. */
  readonly label: string;
  /** Rider-facing singular, for "1 new overlook". */
  readonly singular: string;
  /**
   * How close a recorded ride must pass to stamp a place, in meters.
   * A covered bridge is ridden through, so the bar is tight. A waterfall sits
   * a short walk from the road, an overlook is a pull-off beside it, a roadside
   * oddity is on the shoulder, and a ruin or fort is mapped at its centre while
   * the road runs past its edge.
   */
  readonly radiusMeters: number;
  readonly matches: (categories: readonly string[], name: string) => boolean;
}

const NOT_A_BRIDGE = /covered bri?dge\s+(road|rd|park|lane|ln|drive|dr|street|st|avenue|ave|way|trail|campground|inn|farm|golf|estates|school)\b/i;

/** In priority order: a place in two collections counts in the first that matches. */
export const PASSPORT_COLLECTIONS: readonly CollectionRule[] = [
  {
    id: "covered-bridges",
    label: "Covered bridges",
    singular: "covered bridge",
    radiusMeters: 60,
    // "Covered Bridge Road" and "Covered Bridge Park" are named after a bridge, not one.
    matches: (categories, name) => categories.includes("bridge") && /covered bri?dge/i.test(name) && !NOT_A_BRIDGE.test(name),
  },
  {
    id: "waterfalls",
    label: "Waterfalls",
    singular: "waterfall",
    radiusMeters: 400,
    matches: (categories) => categories.includes("waterfall"),
  },
  {
    id: "overlooks",
    label: "Overlooks",
    singular: "overlook",
    radiusMeters: 250,
    matches: (categories) => categories.includes("viewpoint"),
  },
  {
    id: "roadside",
    label: "Roadside oddities",
    singular: "roadside oddity",
    radiusMeters: 150,
    matches: (categories) => categories.includes("roadside") || categories.includes("quirky"),
  },
  {
    id: "ruins",
    label: "Ruins & forts",
    singular: "ruin or fort",
    radiusMeters: 250,
    matches: (categories) => categories.includes("ruins"),
  },
];

const BY_ID: ReadonlyMap<PassportCollectionId, CollectionRule> = new Map(PASSPORT_COLLECTIONS.map((rule) => [rule.id, rule]));

export function collectionLabel(id: PassportCollectionId): string {
  return BY_ID.get(id)!.label;
}

export function collectionSingular(id: PassportCollectionId): string {
  return BY_ID.get(id)!.singular;
}

export function collectionRadiusMeters(id: PassportCollectionId): number {
  return BY_ID.get(id)!.radiusMeters;
}

export function isPassportCollectionId(value: unknown): value is PassportCollectionId {
  return typeof value === "string" && BY_ID.has(value as PassportCollectionId);
}

/** The collection a place belongs to, or null when it is not passport material. */
export function classifyPassportPlace(categories: readonly string[], name: string): PassportCollectionId | null {
  for (const rule of PASSPORT_COLLECTIONS) {
    if (rule.matches(categories, name)) return rule.id;
  }
  return null;
}

/** The widest stamp radius: how far a place can sit from a line and still count. */
export const PASSPORT_MAX_RADIUS_METERS = Math.max(...PASSPORT_COLLECTIONS.map((rule) => rule.radiusMeters));
