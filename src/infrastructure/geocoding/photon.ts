/**
 * Photon geocoder adapter (MVP parity M1; behavior ported from SwitchBack
 * `src/lib/geocoding/photon.ts`).
 *
 * Photon answers both questions the planner asks: forward search on `/api` and
 * reverse lookup on its sibling `/reverse`. This module turns its GeoJSON into
 * `PlaceMatch` values with rider-readable US labels ("Jim Thorpe, PA") and ranks
 * US places first, because OpenGravel is a US product and a query like "Lebanon"
 * should not open on the Middle East. Everything upstream-specific stays here;
 * the HTTP route and the UI only ever see `PlaceMatch`.
 */

import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import type { PlaceMatch } from "@/application/geocoding/place-search";
import { US_STATE_CODES, US_STATE_NAMES, US_STATES, usStateCode } from "@/application/geocoding/us-states";

export const PHOTON_DEFAULT_URL = "https://photon.komoot.io/api/";
export const PHOTON_TIMEOUT_MS = 6_000;

export class GeocoderUnavailableError extends Error {
  constructor(readonly status: number) {
    super("Place search is temporarily unavailable.");
    this.name = "GeocoderUnavailableError";
  }
}

export interface PhotonOptions {
  readonly baseUrl?: string;
  readonly fetcher?: typeof fetch;
  readonly timeoutMs?: number;
}

export interface PhotonGeocoder {
  search(
    query: string,
    options?: { readonly bias?: Coordinate; readonly limit?: number; readonly signal?: AbortSignal; readonly osmTags?: readonly string[] },
  ): Promise<PlaceMatch[]>;
  reverse(coordinate: Coordinate, options?: { readonly signal?: AbortSignal }): Promise<PlaceMatch | null>;
}

interface PhotonProperties {
  readonly osm_id?: string | number;
  readonly osm_type?: string;
  readonly osm_key?: string;
  readonly osm_value?: string;
  readonly type?: string;
  readonly name?: string;
  readonly housenumber?: string;
  readonly street?: string;
  readonly district?: string;
  readonly city?: string;
  readonly county?: string;
  readonly state?: string;
  readonly country?: string;
  readonly countrycode?: string;
  readonly postcode?: string;
}

interface PhotonFeature {
  readonly geometry?: { readonly type?: string; readonly coordinates?: readonly number[] } | null;
  readonly properties?: PhotonProperties;
}

/** Feature classes whose `name` is a road, a building or an area, not a destination. */
const UNNAMEABLE_KEYS = new Set(["highway", "building", "landuse", "boundary", "place", "railway"]);

/** Beyond this, a reverse name is a neighbour, and the label says "Near". */
const NEAR_THRESHOLD_METERS = 1_500;
/** A named POI only names the pin when the pin is actually at it. */
const POI_NAME_RADIUS_METERS = 150;

function isUs(properties: PhotonProperties): boolean {
  return properties.countrycode?.toUpperCase() === "US" || properties.country === "United States";
}

function regionLabel(properties: PhotonProperties): string {
  const state = properties.state ?? "";
  if (isUs(properties)) return usStateCode(state);
  return [state, properties.country].filter(Boolean).join(", ");
}

function unique(parts: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const part of parts) {
    const trimmed = part?.trim();
    if (!trimmed || seen.has(trimmed.toLowerCase())) continue;
    seen.add(trimmed.toLowerCase());
    kept.push(trimmed);
  }
  return kept;
}

function coordinateOf(feature: PhotonFeature): Coordinate | null {
  const coordinates = feature.geometry?.coordinates;
  if (feature.geometry?.type !== "Point" || coordinates === undefined) return null;
  const [lon, lat] = coordinates;
  if (lon === undefined || lat === undefined) return null;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lon, lat };
}

function featureId(properties: PhotonProperties, fallback: number): string {
  return `photon:${properties.osm_type ?? "F"}${properties.osm_id ?? fallback}`;
}

/** One forward-search result: `Name, Town, ST` with a context line beneath. */
export function placeFromSearchFeature(feature: PhotonFeature, index: number): PlaceMatch | null {
  const coordinate = coordinateOf(feature);
  if (coordinate === null) return null;
  const properties = feature.properties ?? {};
  const street = unique([
    [properties.housenumber, properties.street].filter(Boolean).join(" "),
  ])[0];
  const name = properties.name ?? street ?? properties.city ?? properties.county;
  if (name === undefined || name.trim() === "") return null;
  const locality = properties.city ?? properties.district;
  const region = regionLabel(properties);
  // The label is what the point keeps, so it stays short: `Name, Town, ST`.
  // A named place's street address goes on the context line instead.
  const label = unique([name, locality, region]).join(", ");
  const context = unique([
    properties.name === undefined ? undefined : street,
    locality === name ? undefined : locality,
    properties.county === undefined ? undefined : `${properties.county} County`,
    region,
  ])
    .filter((part) => part.toLowerCase() !== name.toLowerCase())
    .join(", ");
  return {
    id: featureId(properties, index),
    label,
    name,
    context,
    coordinate,
    provider: "photon",
  };
}

/**
 * The name for a dropped pin: the town it is in (`Jim Thorpe, PA`), the named
 * place it sits on when it sits on one (`Hawk Mountain Sanctuary, Kempton, PA`),
 * and `Near …` when the nearest named thing is far away. A street name alone is
 * not a place a rider recognizes, so roads and houses only contribute their town.
 *
 * `settlement` is the nearest town-level feature, when the caller found one. A
 * reverse answer's nearest feature is often a building whose `city` tag belongs
 * to the municipality the mapper recorded, not the one the point is in: the end
 * of an imported track read "Palmerton" because the house 30 m away is tagged
 * Palmerton, while the point itself is beside the next town. Naming from the
 * settling itself fixes the pin, not the reader.
 */
export function placeFromReverseFeature(
  feature: PhotonFeature,
  query: Coordinate,
  settlement?: PhotonFeature,
): PlaceMatch | null {
  const coordinate = coordinateOf(feature);
  if (coordinate === null) return null;
  const properties = feature.properties ?? {};
  const nearestDistance = haversine(query, coordinate);
  const town = settlementNameOf(settlement);
  const townCoordinate = settlement === undefined ? null : coordinateOf(settlement);
  const townDistance = townCoordinate === null ? nearestDistance : haversine(query, townCoordinate);
  // A town feature is its own locality; everything else is *in* one.
  const locality = town
    ?? (properties.osm_key === "place" ? properties.name : undefined)
    ?? properties.city
    ?? properties.district
    ?? (properties.county === undefined ? undefined : `${properties.county} County`);
  const townRegion = settlement === undefined || town === undefined ? "" : regionLabel(settlement.properties ?? {});
  const region = townRegion !== "" ? townRegion : regionLabel(properties);
  const poi =
    properties.name !== undefined &&
    !UNNAMEABLE_KEYS.has(properties.osm_key ?? "") &&
    nearestDistance <= POI_NAME_RADIUS_METERS
      ? properties.name
      : undefined;
  const parts = unique([poi, locality, region]);
  if (parts.length === 0 || (poi === undefined && locality === undefined)) return null;
  const base = parts.join(", ");
  const labelDistance = town === undefined ? nearestDistance : townDistance;
  const label = labelDistance > NEAR_THRESHOLD_METERS ? `Near ${base}` : base;
  return {
    id: featureId(properties, 0),
    label,
    name: poi ?? locality ?? base,
    context: unique([poi === undefined ? undefined : locality, region]).join(", "),
    // The name describes the rider's coordinate; the feature's own position
    // is not a place the rider chose.
    coordinate: query,
    provider: "photon",
  };
}

/**
 * The town-level name of a feature, or `undefined` when it is not one. A
 * postcode, a house or a road is not a settlement.
 */
function settlementNameOf(feature: PhotonFeature | undefined): string | undefined {
  const properties = feature?.properties ?? {};
  if (properties.osm_key !== "place" || !TOWN_VALUES.has(properties.osm_value ?? "")) return undefined;
  const name = properties.name?.trim();
  return name === undefined || name === "" ? undefined : name;
}

/**
 * The US state a query names at its end ("Denver, CO", "Moab Utah"), as its
 * two-letter code, or `null`. An abbreviation counts after a comma, or in
 * capitals, so "coffee in" is not Indiana.
 */
export function namedUsState(query: string): string | null {
  const trimmed = query.trim().replace(/[.\s]+$/, "");
  for (const [name, code] of US_STATE_NAMES) {
    if (trimmed.toLowerCase().endsWith(name)) {
      const before = trimmed.slice(0, trimmed.length - name.length);
      if (before === "" || /[\s,]$/.test(before)) return before.trim() === "" ? null : code;
    }
  }
  const match = /(,\s*|\s)([A-Za-z]{2})$/.exec(trimmed);
  if (match === null || trimmed.length <= 3) return null;
  const code = match[2]!.toUpperCase();
  if (!US_STATE_CODES.has(code)) return null;
  return match[1]!.includes(",") || match[2] === code ? code : null;
}

/**
 * US places first, then provider order — except that nearby namesakes lead when
 * the rider's ride is already somewhere (the bias), so "Newville" near Carlisle
 * finds the Pennsylvania one.
 */
export function rankPlaces(
  places: readonly PlaceMatch[],
  usFlags: readonly boolean[],
  bias?: Coordinate,
  states?: readonly (string | null)[],
  namedState?: string | null,
  /** Per place: a town or city whose name is exactly what the rider typed. */
  exactTowns?: readonly boolean[],
): PlaceMatch[] {
  return places
    .map((place, index) => ({
      place,
      index,
      us: usFlags[index] ?? false,
      state: states?.[index] ?? null,
      exact: exactTowns?.[index] ?? false,
    }))
    .sort((left, right) => {
      // PT-02: "Lyon, France" is the city of Lyon, even for a ride that starts
      // in Paris, where "Gare de Lyon" is near. A town named exactly what was
      // typed outranks things merely named after it; the bias then only
      // chooses among same-named towns.
      if (left.exact !== right.exact) return left.exact ? -1 : 1;
      // The state the rider typed outranks everything, the bias included:
      // "Denver, CO" is Colorado even for a rider whose ride is in Lancaster.
      if (namedState !== undefined && namedState !== null) {
        const inLeft = left.state === namedState;
        const inRight = right.state === namedState;
        if (inLeft !== inRight) return inLeft ? -1 : 1;
      }
      if (left.us !== right.us) return left.us ? -1 : 1;
      if (bias !== undefined) {
        const nearLeft = haversine(bias, left.place.coordinate) < 150_000;
        const nearRight = haversine(bias, right.place.coordinate) < 150_000;
        if (nearLeft !== nearRight) return nearLeft ? -1 : 1;
      }
      return left.index - right.index;
    })
    .map(({ place }) => place);
}

const TOWN_VALUES: ReadonlySet<string> = new Set(["city", "town", "village", "hamlet", "municipality"]);

/** A settlement (not a station or a road) whose name is exactly the typed name. */
function isExactTown(properties: PhotonProperties, typedName: string): boolean {
  if (typedName.length === 0 || properties.name === undefined) return false;
  const town = (properties.osm_key === "place" && TOWN_VALUES.has(properties.osm_value ?? ""))
    || properties.type === "city";
  return town && properties.name.trim().toLowerCase() === typedName;
}

function reverseUrl(baseUrl: string): URL {
  const url = new URL(baseUrl);
  url.search = "";
  url.pathname = /\/api\/?$/.test(url.pathname)
    ? url.pathname.replace(/\/api\/?$/, "/reverse")
    : `${url.pathname.replace(/\/+$/, "")}/reverse`;
  return url;
}

export function createPhotonGeocoder(options: PhotonOptions = {}): PhotonGeocoder {
  const baseUrl = options.baseUrl ?? PHOTON_DEFAULT_URL;
  const timeoutMs = options.timeoutMs ?? PHOTON_TIMEOUT_MS;

  async function features(url: URL, signal: AbortSignal | undefined): Promise<PhotonFeature[]> {
    const timeout = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await (options.fetcher ?? fetch)(url, {
        headers: { accept: "application/geo+json, application/json" },
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
      });
    } catch {
      throw new GeocoderUnavailableError(503);
    }
    if (!response.ok) throw new GeocoderUnavailableError(response.status >= 500 ? 502 : 503);
    try {
      const body = (await response.json()) as { features?: unknown };
      return Array.isArray(body.features) ? (body.features as PhotonFeature[]) : [];
    } catch {
      throw new GeocoderUnavailableError(502);
    }
  }

  return {
    async search(query, searchOptions = {}) {
      const url = new URL(baseUrl);
      url.searchParams.set("q", query);
      url.searchParams.set("limit", String(Math.max(1, Math.min(searchOptions.limit ?? 8, 12))));
      url.searchParams.set("lang", "en");
      // A category answer is places of that kind near the rider, not every
      // name containing the word: filter on the OSM tags and lean on the bias.
      for (const tag of searchOptions.osmTags ?? []) url.searchParams.append("osm_tag", tag);
      if ((searchOptions.osmTags ?? []).length > 0) url.searchParams.set("location_bias_scale", "0.1");
      const namedState = namedUsState(query);
      // A named state is the rider's own answer to "where": the location bias
      // (their ride, or OpenGravel's home region) would only pull namesakes in.
      const bias = namedState === null ? searchOptions.bias : undefined;
      if (bias !== undefined) {
        url.searchParams.set("lat", bias.lat.toFixed(4));
        url.searchParams.set("lon", bias.lon.toFixed(4));
      }
      // PT-02: a place the rider qualified ("Lyon, France") may be far from
      // the bias, which then filters it out entirely. Ask once without the
      // bias too, and let the ranking below choose.
      const qualified = bias !== undefined && query.includes(",");
      const unbiasedUrl = new URL(url);
      unbiasedUrl.searchParams.delete("lat");
      unbiasedUrl.searchParams.delete("lon");
      const [biasedRaw, unbiasedRaw] = await Promise.all([
        features(url, searchOptions.signal),
        qualified ? features(unbiasedUrl, searchOptions.signal).catch(() => [] as PhotonFeature[]) : Promise.resolve([] as PhotonFeature[]),
      ]);
      const raw = [...biasedRaw, ...unbiasedRaw];
      const places: PlaceMatch[] = [];
      const usFlags: boolean[] = [];
      const states: (string | null)[] = [];
      const exactTowns: boolean[] = [];
      const typedName = query.split(",")[0]?.trim().toLowerCase() ?? "";
      const labels = new Set<string>();
      raw.forEach((feature, index) => {
        const place = placeFromSearchFeature(feature, index);
        if (place === null || labels.has(place.label)) return;
        labels.add(place.label);
        places.push(place);
        usFlags.push(isUs(feature.properties ?? {}));
        states.push(US_STATES[feature.properties?.state ?? ""] ?? null);
        exactTowns.push(isExactTown(feature.properties ?? {}, typedName));
      });
      return rankPlaces(places, usFlags, bias, states, namedState, exactTowns).slice(0, 6);
    },

    async reverse(coordinate, reverseOptions = {}) {
      const url = reverseUrl(baseUrl);
      url.searchParams.set("lat", coordinate.lat.toFixed(5));
      url.searchParams.set("lon", coordinate.lon.toFixed(5));
      url.searchParams.set("limit", "1");
      url.searchParams.set("lang", "en");
      // The nearest feature names a POI; the nearest *settlement* names the
      // place. One request cannot answer both (a building's city tag is not the
      // town the point is in), so ask together and prefer the settlement.
      const settlementUrl = new URL(url);
      settlementUrl.searchParams.set("osm_tag", "place");
      settlementUrl.searchParams.set("limit", "5");
      settlementUrl.searchParams.set("radius", "10");
      const [nearest, places] = await Promise.all([
        features(url, reverseOptions.signal),
        // An older Photon, or a filtered-out answer, costs the town name and
        // nothing else: the nearest feature still names the pin.
        features(settlementUrl, reverseOptions.signal).catch(() => [] as PhotonFeature[]),
      ]);
      const settlement = places.find((candidate) => settlementNameOf(candidate) !== undefined);
      const [first] = nearest;
      if (first === undefined) {
        return settlement === undefined ? null : placeFromReverseFeature(settlement, coordinate);
      }
      return placeFromReverseFeature(first, coordinate, settlement);
    },
  };
}
