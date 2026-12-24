/**
 * Road bridges Pennsylvania lists as closed to all traffic.
 *
 * The state has no open feed of closed roads, but it publishes its whole bridge
 * inventory, keyless, and marks each closed one (`POST_STATUS` "C": "bridge,
 * closed to all traffic", PennDOT BMS2 dictionary). OpenStreetMap still lets
 * the router over about 260 of them (2026-12-23).
 *
 * Three kinds of closed bridge are left out, because their point would shut a
 * road that is open: one that stood over another road (the point lies on I-95,
 * not on the abandoned overpass), one with an open bridge beside it, which is
 * mostly the bridge that replaced it, and one whose point lies on a road by
 * another name (the First Street bridge, listed on Glass Street).
 */

import type { RoadAuthoritySource } from "@/application/route-intelligence/road-authority-source";
import type { BoundingBox, SourceBudget } from "@/application/route-intelligence/types";
import type { Coordinate } from "@/domain/ride/types";

export const PA_BRIDGES_URL =
  "https://gis.penndot.pa.gov/arcgis/rest/services/opendata/pennsylvaniabridges/MapServer/0/query";
/** A ride this close to the listed point is on the bridge; its point is on the deck. */
export const ON_BRIDGE_METERS = 12;
/** An open bridge this near a closed one is taken for its replacement. */
const REPLACEMENT_METERS = 40;
const PENNSYLVANIA: BoundingBox = { west: -80.53, south: 39.71, east: -74.68, north: 42.28 };
/** NBI "service on" codes that carry a road. */
const CARRIES_ROAD = new Set(["1", "4", "5", "6", "7", "8"]);
/** NBI "service under" codes with a road below. */
const OVER_ROAD = new Set(["1", "4", "6", "8"]);
const BUDGET: SourceBudget = {
  maxRemoteCallsPerPlan: 2,
  maxRecords: 2_000,
  timeoutMs: 15_000,
  concurrency: 1,
  cacheTtlMs: 12 * 3_600_000,
  // A closed bridge stays closed for months: last week's list still helps.
  serveStaleMs: 7 * 24 * 3_600_000,
  retry: "none",
  cancellable: false,
};
/** The router answers riders first. */
const NAME_LOOKUPS_AT_ONCE = 4;
/** After a failed refresh, how long before the state is asked again. */
const RETRY_AFTER_MS = 5 * 60_000;

export interface ClosedBridge {
  readonly id: string;
  readonly coordinate: Coordinate;
  /** The road it carries, when the state's name for it reads as one. */
  readonly road: string | null;
  /** The state's own words for the road, to hold against the map's. */
  readonly listedAs: string | null;
  /** What it crosses, e.g. "Pickering Creek" or "a stream". */
  readonly over: string;
}

export interface ClosedBridgeSnapshot {
  readonly fetchedAt: string;
  readonly bridges: readonly ClosedBridge[];
}

const WORDS: Readonly<Record<string, string>> = {
  RD: "Road", ST: "Street", AV: "Avenue", AVE: "Avenue", LN: "Lane", LA: "Lane", DR: "Drive", BLVD: "Boulevard", HWY: "Highway", HW: "Highway", PK: "Pike", CT: "Court", PL: "Place", TER: "Terrace",
};
/** The list cuts names at 18 letters, so one that does not end like a road's name is not shown. */
const ROAD_ENDING = /\b(?:Road|Street|Avenue|Lane|Drive|Boulevard|Highway|Pike|Court|Place|Terrace|Way|Hollow|Alley|Circle|Trail|Hill)$/;

function titled(text: string): string {
  const words = text.split(" ");
  return words
    .map((word, index) => (index === words.length - 1 ? WORDS[word.toUpperCase().replace(/\.$/, "")] : undefined)
      ?? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase().replace(/^c([a-z]{4,})$/, (rest, name: string) => (/^mc/i.test(word) ? `c${name.charAt(0).toUpperCase()}${name.slice(1)}` : rest)))
    .join(" ");
}

/** "T-471 GOLF ROAD" and "CREEK ROAD(T542)" → the road's name; a bare number → null. */
export function roadNameOf(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw
    .replace(/\(.*?\)?$/, " ")
    .replace(/\b(?:T|TR|TWP|LR|SR|CR|PA|US|FR)[- .]*\d+[A-Z]?\b/gi, " ")
    .replace(/[,.;]+(?=\s|$)/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[-\s]+|[-\s]+$/g, "");
  if (!/^[A-Za-z][A-Za-z' .-]*$/.test(name)) return null;
  if (!name.includes(" ") || /\b(unknown|no name|br|bridge|co|ramp|incomplete|twp|walkwy)\b/i.test(name)) return null;
  const road = titled(name);
  return ROAD_ENDING.test(road) ? road : null;
}

/** The creek's own name when it reads as one, else "a stream": the list is full of shorthand. */
export function crossingOf(raw: unknown, under: unknown): string {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (/^(?:[A-Za-z']{4,} ){1,3}(?:creek|run|river|brook|branch)$/i.test(name) && !/^(?:unnamed|trib|branch)/i.test(name)) return titled(name);
  return under === "2" || under === "7" ? "a railroad" : "a stream";
}

const ORDINALS: Readonly<Record<string, string>> = {
  first: "1st", second: "2nd", third: "3rd", fourth: "4th", fifth: "5th", sixth: "6th", seventh: "7th", eighth: "8th", ninth: "9th", tenth: "10th", eleventh: "11th", twelfth: "12th",
};
/** Words that say what a thing is, not which one. */
const GENERIC = new Set("road rd street st avenue ave av lane ln la drive dr boulevard blvd highway hw hwy pike pk court ct place pl way alley al trail the old north south east west n s e w ext extension bridge br brg closed incomplete unknown no name co cty county".split(" "));

function tellingWords(raw: string): readonly string[] {
  return raw.toLowerCase()
    .replace(/\(.*?\)?$/, " ")
    .replace(/([a-z])\.(?=\s|$)/g, "$1 ")
    .replace(/\b(?:township|twp)\s+(?:road|rd)\b|\b[a-z]+\s+(?:twp|township)\b/g, " ")
    .replace(/\b(?:t|tr|twp|lr|sr|cr|pa|us|fr)[- .]*\d+[a-z]?\b|#\s*\d+/g, " ")
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .map((word) => ORDINALS[word] ?? word)
    .filter((word) => word.length > 1 && !GENERIC.has(word) && !/^\d+$/.test(word));
}

/** Whether two words are one word spelt twice: "broadhead" and "brodhead", never "elm" and "herz". */
function sameWord(left: string, right: string): boolean {
  if (left === right) return true;
  if (/^\d/.test(left) || /^\d/.test(right)) return false;
  const allowed = Math.min(left.length, right.length) >= 7 ? 2 : Math.min(left.length, right.length) >= 5 ? 1 : 0;
  if (allowed === 0 || Math.abs(left.length - right.length) > allowed) return false;
  let row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= right.length; j += 1) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (left[i - 1] === right[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[right.length]! <= allowed;
}

/** False only when both sides name a road and it is not the same one. */
export function mayBeSameRoad(listed: string | null, mapped: string | null): boolean {
  if (listed === null || mapped === null) return true;
  const left = tellingWords(listed);
  const right = tellingWords(mapped);
  if (left.length === 0 || right.length === 0) return true;
  // "School House" and "Schoolhouse", "Depues" and "De Pues": also compared run together.
  return left.some((word) => right.some((other) => sameWord(word, other))) || sameWord(left.join(""), right.join(""));
}

interface Feature { readonly attributes?: Readonly<Record<string, unknown>>; readonly geometry?: { readonly x?: unknown; readonly y?: unknown } }

function featuresOf(payload: unknown): readonly Feature[] {
  const features = typeof payload === "object" && payload !== null ? (payload as { readonly features?: unknown }).features : undefined;
  // The server answers an error with HTTP 200 and no features.
  if (!Array.isArray(features)) throw new Error("not an ArcGIS feature list");
  return features as readonly Feature[];
}

function pointOf(feature: Feature): Coordinate | null {
  const { x, y } = feature.geometry ?? {};
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y) ? { lon: x, lat: y } : null;
}

export function parseClosedBridges(payload: unknown): readonly ClosedBridge[] {
  return featuresOf(payload).flatMap((feature): ClosedBridge[] => {
    const values = feature.attributes ?? {};
    const coordinate = pointOf(feature);
    if (coordinate === null || values["POST_STATUS"] !== "C") return [];
    if (!CARRIES_ROAD.has(String(values["SERVTYPON"])) || OVER_ROAD.has(String(values["SERVTYPUND"]))) return [];
    return [{
      id: String(values["BRKEY"]),
      coordinate,
      road: roadNameOf(values["FACILITY"]),
      listedAs: typeof values["FACILITY"] === "string" ? values["FACILITY"] : null,
      over: crossingOf(values["FEATINT"], values["SERVTYPUND"]),
    }];
  });
}

/** Closed bridges with no open bridge standing beside them. */
export function withoutReplaced(closed: readonly ClosedBridge[], openPayload: unknown): readonly ClosedBridge[] {
  const open = featuresOf(openPayload).flatMap((feature) => pointOf(feature) ?? []);
  return closed.filter(({ coordinate }) => !open.some((other) =>
    Math.hypot(
      (other.lon - coordinate.lon) * 111_320 * Math.cos((coordinate.lat * Math.PI) / 180),
      (other.lat - coordinate.lat) * 111_320,
    ) <= REPLACEMENT_METERS));
}

export interface ClosedBridgeList {
  /** The list, from memory, disk or the state; `null` when nobody could tell. Never throws. */
  read(): Promise<{ readonly snapshot: ClosedBridgeSnapshot; readonly stale: boolean } | null>;
}

export function createClosedBridgeList(options: {
  readonly userAgent: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  /** The name of the road the router has at a point; `null` when it has none or cannot say. */
  readonly roadNameAt?: (at: Coordinate) => Promise<string | null>;
  readonly store?: {
    read(key: string): Promise<ClosedBridgeSnapshot | null>;
    write(key: string, value: ClosedBridgeSnapshot): Promise<void>;
  };
}): ClosedBridgeList {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  let held: ClosedBridgeSnapshot | null = null;
  let storeRead: Promise<void> | null = null;
  let refreshing: Promise<void> | null = null;
  let failedAt = Number.NEGATIVE_INFINITY;

  async function query(parameters: Readonly<Record<string, string>>): Promise<unknown> {
    const response = await doFetch(PA_BRIDGES_URL, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", "user-agent": options.userAgent },
      body: new URLSearchParams({ f: "json", outSR: "4326", returnGeometry: "true", ...parameters }).toString(),
      signal: AbortSignal.timeout(BUDGET.timeoutMs),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  async function load(): Promise<void> {
    const payload = await query({ where: "POST_STATUS='C'", outFields: "BRKEY,FACILITY,FEATINT,POST_STATUS,SERVTYPON,SERVTYPUND" });
    if ((payload as { readonly exceededTransferLimit?: unknown }).exceededTransferLimit === true) throw new Error("closed-bridge list was cut short");
    const closed = parseClosedBridges(payload);
    // This answer always says its limit was exceeded, whole or not (asked in
    // parts it returned the same bridges), so the flag is not read here.
    const beside = closed.length === 0 ? { features: [] } : await query({
      where: "POST_STATUS<>'C'",
      outFields: "BRKEY",
      geometry: JSON.stringify({ points: closed.map(({ coordinate }) => [coordinate.lon, coordinate.lat]), spatialReference: { wkid: 4326 } }),
      geometryType: "esriGeometryMultipoint",
      inSR: "4326",
      distance: String(REPLACEMENT_METERS),
      units: "esriSRUnit_Meter",
    });
    held = { fetchedAt: new Date(now()).toISOString(), bridges: await onTheirOwnRoad(withoutReplaced(closed, beside)) };
    await options.store?.write("list", held).catch(() => undefined);
  }

  async function onTheirOwnRoad(bridges: readonly ClosedBridge[]): Promise<readonly ClosedBridge[]> {
    const { roadNameAt } = options;
    if (roadNameAt === undefined) return bridges;
    const kept: ClosedBridge[] = [];
    for (let at = 0; at < bridges.length; at += NAME_LOOKUPS_AT_ONCE) {
      const few = bridges.slice(at, at + NAME_LOOKUPS_AT_ONCE);
      const names = await Promise.all(few.map((bridge) => roadNameAt(bridge.coordinate).catch(() => null)));
      kept.push(...few.filter((bridge, index) => mayBeSameRoad(bridge.listedAs, names[index] ?? null)));
    }
    return kept;
  }

  const age = (): number => (held === null ? Number.POSITIVE_INFINITY : now() - Date.parse(held.fetchedAt));
  function refresh(): Promise<void> {
    if (refreshing === null) {
      if (now() - failedAt < RETRY_AFTER_MS) return Promise.resolve();
      refreshing = load()
        .catch(() => { failedAt = now(); })
        .finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  return {
    async read() {
      storeRead ??= options.store === undefined ? Promise.resolve() : options.store.read("list").then(
        (stored) => { if (held === null && stored !== null && Array.isArray(stored.bridges) && Number.isFinite(Date.parse(stored.fetchedAt))) held = stored; },
        () => undefined,
      );
      await storeRead;
      const usable = (): boolean => age() <= BUDGET.cacheTtlMs + BUDGET.serveStaleMs;
      if (age() > BUDGET.cacheTtlMs) {
        const refreshed = refresh();
        // An old list answers now and is renewed behind the rider's back.
        if (!usable()) await refreshed;
      }
      return held === null || !usable() ? null : { snapshot: held, stale: age() > BUDGET.cacheTtlMs };
    },
  };
}

export function createPaClosedBridgesSource(list: ClosedBridgeList): RoadAuthoritySource {
  const label = "PennDOT closed bridges";
  const id = "pa-closed-bridges";
  return {
    info: {
      id,
      label,
      authority: "authoritative-operational",
      family: "road-authority",
      facet: "closures",
      partial: true,
      coverage: [PENNSYLVANIA],
      precedence: 2,
    },
    budget: BUDGET,
    probe: () => ({ available: true, reason: null }),
    async snapshot(corridor) {
      const answer = await list.read();
      if (answer === null) return { status: "unavailable", fetchedAt: null, reason: `${label} are unavailable right now.`, records: [], covered: [] };
      return {
        status: answer.stale ? "stale" : "fresh",
        fetchedAt: answer.snapshot.fetchedAt,
        reason: answer.stale ? `${label} could not be refreshed.` : null,
        records: answer.snapshot.bridges
          .filter(({ coordinate }) => coordinate.lon >= corridor.west && coordinate.lon <= corridor.east && coordinate.lat >= corridor.south && coordinate.lat <= corridor.north)
          .map((bridge) => ({
            sourceId: id,
            sourceRecordId: bridge.id,
            kind: "closure" as const,
            geometry: { type: "point" as const, coordinate: bridge.coordinate, withinMeters: ON_BRIDGE_METERS },
            roadName: bridge.road,
            description: `Pennsylvania lists ${bridge.road === null ? "the" : "its"} bridge over ${bridge.over} as closed.`,
            validFrom: null,
            validUntil: null,
            allLanesClosed: true,
          })),
        covered: [corridor],
      };
    },
  };
}
