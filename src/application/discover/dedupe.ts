/**
 * One place, however many sources describe it. OSM, Wikipedia and Wikidata
 * often name the same covered bridge; it must appear once, with every source
 * in its provenance and the best of each (OSM's precise position, the
 * encyclopedia's description and licensed image).
 */

import { haversine } from "@/domain/geometry/analysis";

import type { InterestingPlace, PlaceFacts } from "./types";

const SAME_NAME_METERS = 400;
const NEAR_SIMILAR_METERS = 60;

export function normalizedName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(the|of|and)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A name once reduced, so thousands of comparisons do not redo it. */
interface Named {
  readonly name: string;
  readonly tokens: ReadonlySet<string>;
}

function named(value: string): Named {
  const name = normalizedName(value);
  return { name, tokens: new Set(name.split(" ").filter(Boolean)) };
}

function tokenSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / Math.min(a.size, b.size);
}

function samePlace(left: InterestingPlace, leftName: Named, right: InterestingPlace, rightName: Named): boolean {
  if (left.wikidataId !== null && right.wikidataId !== null) return left.wikidataId === right.wikidataId;
  const meters = haversine(left.coordinate, right.coordinate);
  if (leftName.name === rightName.name && meters <= SAME_NAME_METERS) return true;
  return meters <= NEAR_SIMILAR_METERS && tokenSimilarity(leftName.tokens, rightName.tokens) >= 0.6;
}

function mergeFacts(left: PlaceFacts, right: PlaceFacts): PlaceFacts {
  const heritage = [...new Set([...(left.heritage ?? []), ...(right.heritage ?? [])])];
  const instanceOf = [...new Set([...(left.instanceOf ?? []), ...(right.instanceOf ?? [])])];
  const builtYear = left.builtYear ?? right.builtYear;
  const creator = left.creator ?? right.creator;
  const elevationMeters = left.elevationMeters ?? right.elevationMeters;
  return {
    ...(builtYear === undefined ? {} : { builtYear }),
    ...(heritage.length === 0 ? {} : { heritage }),
    ...(instanceOf.length === 0 ? {} : { instanceOf }),
    ...(creator === undefined ? {} : { creator }),
    ...(elevationMeters === undefined ? {} : { elevationMeters }),
  };
}

/** `base` wins identity and position; `other` fills what `base` lacks. */
function merge(base: InterestingPlace, other: InterestingPlace): InterestingPlace {
  const wikidataId = base.wikidataId ?? other.wikidataId;
  return {
    ...base,
    id: wikidataId !== null ? `wikidata:${wikidataId}` : base.id,
    // The longer, sourced sentence reads better than a bare tag.
    description: (other.description?.length ?? 0) > (base.description?.length ?? 0) ? other.description : base.description,
    image: base.image ?? other.image,
    wikidataId,
    categories: [...new Set([...base.categories, ...other.categories])],
    facts: mergeFacts(base.facts, other.facts),
    tags: [...new Set([...base.tags, ...other.tags])],
    confidence: Math.min(1, Math.max(base.confidence, other.confidence) + 0.1),
    provenance: [...base.provenance, ...other.provenance],
  };
}

/** About 550 m of latitude: wider than the widest match distance. */
const CELL_DEGREES = 0.005;

/**
 * Collapses duplicates. `positionRank(sourceId)` (lower first) decides whose
 * coordinate and name lead: OSM's mapped position before an article's pin.
 *
 * Only places in neighbouring cells, or sharing a Wikidata id, are compared.
 * Comparing every pair took eight seconds on a 100-mile rider radius and held
 * up the whole server while it did.
 */
export function dedupePlaces(
  places: readonly InterestingPlace[],
  positionRank: (sourceId: string) => number,
): readonly InterestingPlace[] {
  const ordered = [...places].sort((left, right) =>
    positionRank(left.provenance[0]?.sourceId ?? "") - positionRank(right.provenance[0]?.sourceId ?? "") ||
    left.id.localeCompare(right.id),
  );
  const kept: InterestingPlace[] = [];
  const names: Named[] = [];
  const cells = new Map<string, number[]>();
  const byWikidata = new Map<string, number[]>();
  const file = (map: Map<string, number[]>, key: string, index: number): void => {
    const list = map.get(key);
    if (list === undefined) map.set(key, [index]);
    else list.push(index);
  };
  for (const place of ordered) {
    const placeName = named(place.name);
    const x = Math.floor(place.coordinate.lon / CELL_DEGREES);
    const y = Math.floor(place.coordinate.lat / CELL_DEGREES);
    // A degree of longitude shrinks toward the poles, so look further sideways there.
    const reach = Math.ceil(SAME_NAME_METERS / (111_320 * CELL_DEGREES * Math.max(0.05, Math.cos((place.coordinate.lat * Math.PI) / 180))));
    // The earliest kept match wins, as it would in a straight scan.
    let match = -1;
    const consider = (indexes: readonly number[] | undefined): void => {
      for (const index of indexes ?? []) {
        if ((match === -1 || index < match) && samePlace(kept[index]!, names[index]!, place, placeName)) match = index;
      }
    };
    if (place.wikidataId !== null) consider(byWikidata.get(place.wikidataId));
    for (let dx = -reach; dx <= reach; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) consider(cells.get(`${x + dx}:${y + dy}`));
    }
    if (match === -1) {
      match = kept.push(place) - 1;
      names.push(placeName);
      file(cells, `${x}:${y}`, match);
      if (place.wikidataId !== null) file(byWikidata, place.wikidataId, match);
    } else {
      const before = kept[match]!;
      kept[match] = merge(before, place);
      const gained = kept[match]!.wikidataId;
      if (before.wikidataId === null && gained !== null) file(byWikidata, gained, match);
    }
  }
  return kept;
}
