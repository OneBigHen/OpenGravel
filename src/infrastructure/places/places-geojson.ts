/**
 * Optional places provider `/api/v1` contract 1.0 → `NearbyPlace`.
 *
 * The provider's GeoJSON is validated feature by feature: a malformed feature is
 * dropped, never half-mapped, and a response that is not a FeatureCollection is a
 * parse failure. Unknown properties are ignored, so additive provider changes
 * (which keep `contract: "1.0"`) cannot break us.
 */

import {
  asPlaceId,
  type ArrivalState,
  type NearbyPlace,
  type OnArrival,
  type PlaceKind,
  type PlacePick,
  type PlaceStatus,
} from "@/application/places";

export const PLACES_CONTRACT = "1.0";

export class PlacesContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlacesContractError";
  }
}

export interface ParsedPlacesCollection {
  readonly places: readonly NearbyPlace[];
  readonly dropped: number;
  readonly fetchedAt: string;
  readonly attribution: string;
  readonly datesFrom?: string;
}

type Json = Record<string, unknown>;

const KINDS: readonly PlaceKind[] = ["happy_hour", "event", "venue", "brewery", "sight"];
const STATUSES: readonly PlaceStatus[] = ["now", "later", "done", "day", "upcoming"];

function record(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim() : fallback;
}

function optionalText(value: unknown): string | null {
  const out = text(value);
  return out === "" ? null : out;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function flag(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** Only https links reach the rider; anything else is dropped. */
function httpsUrl(value: unknown): string | null {
  const raw = text(value);
  if (raw === "") return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

const ARRIVAL_STATES: readonly ArrivalState[] = ["on", "open", "soon", "later", "ending", "over", "closed", "dark", "unknown"];
const DEFAULT_CATEGORY: Readonly<Record<PlaceKind, string>> = {
  happy_hour: "Bar", event: "Event", venue: "Place", brewery: "Brewery", sight: "Place",
};

/** `undefined` when not sent; `null` when sent and unreadable. */
function parsePick(value: unknown): PlacePick | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (!record(value)) return null;
  const score = finite(value["score"]);
  const chore = flag(value["chore"]);
  if (score === null || score < 0 || score > 1 || chore === null) return null;
  return {
    score,
    chore,
    kind: text(value["kind"]),
    lead: value["lead"] === true,
    outdoor: value["outdoor"] === true,
    why: Array.isArray(value["why"]) ? value["why"].filter((why): why is string => typeof why === "string") : [],
  };
}

function parseArrival(value: unknown): OnArrival | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (!record(value)) return null;
  const state = value["state"] as ArrivalState;
  const words = text(value["text"]);
  return ARRIVAL_STATES.includes(state) && words !== "" ? { state, text: words } : null;
}

export function parsePlaceFeature(feature: unknown): NearbyPlace | null {
  if (!record(feature) || feature["type"] !== "Feature") return null;
  const id = text(feature["id"]);
  const geometry = feature["geometry"];
  const props = feature["properties"];
  if (id === "" || !record(geometry) || !record(props) || geometry["type"] !== "Point") return null;
  const coords = geometry["coordinates"];
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const lon = finite(coords[0]);
  const lat = finite(coords[1]);
  if (lon === null || lat === null || lon < -180 || lon > 180 || lat < -90 || lat > 90) return null;
  const kind = props["kind"];
  if (!KINDS.includes(kind as PlaceKind)) return null;
  const status = props["status"] ?? (kind === "venue" || kind === "brewery" || kind === "sight" ? "day" : null);
  if (!STATUSES.includes(status as PlaceStatus)) return null;
  const name = text(props["name"]);
  const url = httpsUrl(props["url"]);
  if (name === "" || url === null) return null;
  const pick = parsePick(props["pick"]);
  const onArrival = parseArrival(props["on_arrival"]);
  // A judgement we cannot read is not one we may half-use.
  if (pick === null || onArrival === null) return null;
  const rating = finite(props["rating"]);
  const reviewCount = finite(props["review_count"]) ?? finite(props["rating_count"]);
  const arriveAt = optionalText(props["arrive_at"]);
  const etaMinutes = finite(props["eta_min"]);
  const aheadMiles = finite(props["ahead_mi"]);
  const detourMinutes = finite(props["detour_min"]);
  const specials = Array.isArray(props["specials"])
    ? props["specials"].filter((s): s is string => typeof s === "string" && s.trim() !== "").slice(0, 5)
    : [];
  return {
    id: asPlaceId(id),
    kind: kind as PlaceKind,
    name,
    coordinate: { lon, lat },
    category: text(props["category"], DEFAULT_CATEGORY[kind as PlaceKind]),
    label: text(props["label"]),
    status: status as PlaceStatus,
    city: text(props["city"]),
    address: text(props["address"]),
    specials,
    schedule: optionalText(props["schedule"]),
    startUtc: kind === "event" ? optionalText(props["start_utc"]) : null,
    endUtc: kind === "event" ? optionalText(props["end_utc"]) : null,
    timeZone: text(props["timezone"], "UTC"),
    rating: rating !== null && rating >= 0 && rating <= 5 ? rating : null,
    ...(reviewCount !== null && Number.isInteger(reviewCount) && reviewCount >= 0 ? { reviewCount } : {}),
    popular: props["popular"] === true,
    dogFriendly: flag(props["dog"]),
    patio: flag(props["patio"]),
    ...(optionalText(props["source_id"]) === null ? {} : { sourceId: optionalText(props["source_id"]) }),
    ...(optionalText(props["event_status"]) === null ? {} : { eventStatus: optionalText(props["event_status"]) }),
    ...(flag(props["is_free"]) === null ? {} : { free: flag(props["is_free"]) }),
    ...(props["all_day"] === true ? { allDay: true } : {}),
    ...(props["geo_precision"] === "town" ? { approximatePin: true } : {}),
    ...(httpsUrl(props["image"]) === null ? {} : { imageUrl: httpsUrl(props["image"]) }),
    ...(optionalText(props["venue"]) === null ? {} : { venue: optionalText(props["venue"]) }),
    ...(optionalText(props["source_label"]) === null ? {} : { sourceLabel: optionalText(props["source_label"]) }),
    ...(httpsUrl(props["source_url"]) === null ? {} : { sourceUrl: httpsUrl(props["source_url"]) }),
    ...(flag(props["motorcycle_specific"]) === null ? {} : { motorcycleSpecific: flag(props["motorcycle_specific"]) }),
    ...(Array.isArray(props["tags"])
      ? {
          tags: [...new Set(props["tags"]
            .filter((value): value is string => typeof value === "string" && value.trim() !== "")
            .map((value) => value.trim().toLowerCase()))].slice(0, 12),
        }
      : {}),
    ...(pick === undefined ? {} : { pick }),
    ...(onArrival === undefined ? {} : { onArrival }),
    ...(arriveAt === null || !Number.isFinite(Date.parse(arriveAt)) ? {} : { arriveAt }),
    ...(etaMinutes === null || etaMinutes < 0 ? {} : { etaMinutes }),
    ...(aheadMiles === null || aheadMiles < 0 ? {} : { aheadMiles }),
    ...(detourMinutes === null || detourMinutes < 0 ? {} : { detourMinutes }),
    ...(optionalText(props["hours"]) === null ? {} : { hours: text(props["hours"]) }),
    ...(httpsUrl(props["image_source_url"]) === null ? {} : { imageSourceUrl: httpsUrl(props["image_source_url"])! }),
    url,
    mapsUrl: httpsUrl(props["maps_url"]),
    offRouteMiles: finite(props["off_route_mi"]),
    routeMile: finite(props["route_mile"]),
  };
}

export function parsePlacesCollection(body: unknown): ParsedPlacesCollection {
  if (!record(body) || body["type"] !== "FeatureCollection" || !Array.isArray(body["features"])) {
    throw new PlacesContractError("not a FeatureCollection");
  }
  const meta = record(body["meta"]) ? body["meta"] : {};
  const contract = text(meta["contract"]);
  if (contract !== "" && contract.split(".")[0] !== PLACES_CONTRACT.split(".")[0]) {
    throw new PlacesContractError(`unsupported contract ${contract}`);
  }
  const places: NearbyPlace[] = [];
  let dropped = 0;
  for (const feature of body["features"]) {
    const place = parsePlaceFeature(feature);
    if (place === null) dropped += 1;
    else places.push(place);
  }
  return {
    places,
    dropped,
    fetchedAt: text(meta["generated_at"]) || new Date(0).toISOString(),
    attribution: text(meta["attribution"], "sample places provider"),
    ...(optionalText(meta["from"]) === null ? {} : { datesFrom: text(meta["from"]) }),
  };
}
