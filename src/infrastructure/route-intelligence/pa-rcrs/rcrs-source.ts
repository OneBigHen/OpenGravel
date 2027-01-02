/**
 * PennDOT's own live road reports (RCRS, the system behind 511PA) as a
 * road-authority source: crashes, floods, downed trees, closures, road work
 * and winter road conditions on state roads. Free, with a login PennDOT
 * issues. RCRS payloads stay inside this file.
 *
 * An event names its two ends, not the road between them, so each end is a
 * point: it can warn a ride that passes it and can never reject one.
 */

import { createTtlCache, type CacheRead } from "@/application/route-intelligence/cache-policy";
import type { RoadAuthoritySource } from "@/application/route-intelligence/road-authority-source";
import type {
  AuthorityFeedSnapshot,
  BoundingBox,
  RoadAuthorityKind,
  RoadAuthorityRecord,
  RoadAuthoritySnapshot,
  RoadAuthoritySourceInfo,
  SourceBudget,
} from "@/application/route-intelligence/types";
import type { Coordinate } from "@/domain/ride/types";
import { plainDescription, zonedIso } from "@/infrastructure/route-intelligence/wzdx/wzdx-source";

const BASE_URL = "https://eventsdata.dot.pa.gov";
const TIME_ZONE = "America/New_York";
const PENNSYLVANIA: BoundingBox = { west: -80.52, south: 39.72, east: -74.69, north: 42.27 };

const INFO: RoadAuthoritySourceInfo = {
  id: "pa-rcrs",
  label: "PennDOT live road reports",
  authority: "authoritative-operational",
  family: "road-authority",
  facet: "closures",
  // State roads only: a township road it never mentions is unknown, not open.
  partial: true,
  coverage: [PENNSYLVANIA],
  precedence: 1,
};

const BUDGET: SourceBudget = {
  maxRemoteCallsPerPlan: 2,
  maxRecords: 5_000,
  timeoutMs: 6_000,
  concurrency: 2,
  cacheTtlMs: 60_000,
  // A closure older than this is not served: it may have reopened.
  serveStaleMs: 10 * 60_000,
  retry: "none",
  cancellable: false,
};

/** A winter report nobody has renewed for this long says nothing about the road now. */
const WINTER_REPORT_MS = 24 * 3_600_000;
const WORK = new Set(["roadwork", "moving roadwork", "utility work"]);
const OVER = new Set(["incident cleared", "rubbernecking"]);
const WINTER: Readonly<Record<number, string>> = {
  2: "Wet, with icy spots",
  3: "Covered in snow or slush",
  4: "Packed snow",
  5: "Icy",
  6: "Impassable in this weather",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** "40.1211,-74.9779": blank, zero and out-of-state pairs are no place at all. */
function place(value: unknown): Coordinate | null {
  const parts = text(value).split(",");
  if (parts.length !== 2) return null;
  const [lat, lon] = parts.map((part) => part.trim() === "" ? Number.NaN : Number(part)) as [number, number];
  return lat >= PENNSYLVANIA.south && lat <= PENNSYLVANIA.north && lon >= PENNSYLVANIA.west && lon <= PENNSYLVANIA.east
    ? { lon, lat }
    : null;
}

/** "2019-08-27 14:30" or "04/10/2016 08:21 AM", on Pennsylvania's clock. */
function instant(value: unknown): string | null {
  const raw = text(value);
  const iso = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(raw);
  if (iso !== null) return zonedIso(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), Number(iso[4]), Number(iso[5]), TIME_ZONE);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2})(?::\d{2})? ([AP])M$/i.exec(raw);
  if (us === null) return null;
  const hour = Number(us[4]) % 12 + (us[6]!.toUpperCase() === "P" ? 12 : 0);
  return zonedIso(Number(us[3]), Number(us[1]) - 1, Number(us[2]), hour, Number(us[5]), TIME_ZONE);
}

/** "PA - 093" and "0001 (US - 001)" are "PA 93" and "US 1"; a named road keeps its name. */
function road(value: unknown): string | null {
  const raw = text(value);
  const numbered = /\b(I|US|PA)\s*-\s*0*(\d+)\b/.exec(raw);
  if (numbered !== null) return numbered[1] === "I" ? `I-${numbered[2]}` : `${numbered[1]} ${numbered[2]}`;
  return raw === "" ? null : plainDescription(raw.split(" / ")[0]!);
}

/** The control room's sentence without its township codes. */
function said(value: unknown): string {
  return plainDescription(text(value).replace(/\s*\[[^\]]*\]/g, "").replace(/\s*\/?\s*\+\s*/g, " / "));
}

/** Tier 1 of PennDOT's winter restrictions names motorcycles; the higher tiers add to it. */
function barsMotorcycles(event: Record<string, unknown>): boolean {
  return /\bMOTORCYCLES?\b/i.test(text(event["VehicleRestrictText"])) || /^TIER [1-4]$/i.test(text(event["VehicleRestrictTier"]));
}

function values(payload: unknown): readonly Record<string, unknown>[] {
  if (!isRecord(payload) || !Array.isArray(payload["Values"])) throw new Error("not an RCRS answer");
  return (payload["Values"] as unknown[]).filter(isRecord);
}

/** One event at each place it names, told in the same words so a ride hears it once. */
function at(places: readonly (Coordinate | null)[], id: string, record: Omit<RoadAuthorityRecord, "sourceId" | "sourceRecordId" | "geometry">): readonly RoadAuthorityRecord[] {
  return places.filter((point): point is Coordinate => point !== null).map((coordinate, index) => ({
    ...record,
    sourceId: INFO.id,
    sourceRecordId: index === 0 ? id : `${id}#${index}`,
    geometry: { type: "point", coordinate },
  }));
}

/** The `liveEvents` answer. What has reopened is dropped; what can't be placed is never guessed. */
export function parseLiveEvents(payload: unknown): readonly RoadAuthorityRecord[] {
  return values(payload).flatMap((event, index) => {
    const type = text(event["EventType"]).toLowerCase();
    const lanes = text(event["LaneStatus"]).toLowerCase();
    if (text(event["ActualDateTimeOpened"]) !== "" || lanes === "open" || OVER.has(type)) return [];
    const closed = lanes === "closed";
    const barred = barsMotorcycles(event);
    const kind: RoadAuthorityKind = closed ? "closure"
      : barred || lanes === "no entry access" ? "restriction"
      : WORK.has(type) ? "work-zone" : "incident";
    const words = said(event["Description"]) || (closed ? "Road closed." : "Reported by PennDOT.");
    return at(
      [place(event["FromLocLatLong"]), place(event["ToLocLatLong"]), place(event["IncidentLocLatLong"])],
      String(event["EventID"] ?? `event-${index}`),
      {
        kind,
        roadName: road(event["Facility"]),
        description: barred && !closed ? `Motorcycles not allowed right now. ${words}` : words,
        validFrom: instant(event["DateTimeEventOccurs"]),
        validUntil: null,
        allLanesClosed: closed,
      },
    );
  });
}

/** The `winterConditions` answer: only roads PennDOT says are not clear. */
export function parseWinterConditions(payload: unknown): readonly RoadAuthorityRecord[] {
  return values(payload).flatMap((section, index) => {
    const condition = WINTER[Number(section["ConditionID"])];
    const reported = instant(section["LastUpdate"]);
    if (condition === undefined || reported === null) return [];
    return at(
      [place(section["FromLocLatLong"]), place(section["ToLocLatLong"])],
      `winter-${String(section["RoadSectionID"] ?? index)}`,
      {
        // Impassable is the road's own state, so it outranks a slippery one.
        kind: Number(section["ConditionID"]) === 6 ? "restriction" : "winter-condition",
        roadName: road(section["Facility"]),
        description: `${condition}, PennDOT reports.`,
        validFrom: reported,
        validUntil: new Date(Date.parse(reported) + WINTER_REPORT_MS).toISOString(),
      },
    );
  });
}

export interface RcrsSourceOptions {
  readonly username: string;
  readonly password: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly userAgent?: string;
}

export function createRcrsSource(options: RcrsSourceOptions): RoadAuthoritySource {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const cache = createTtlCache<"feed", AuthorityFeedSnapshot>({ ttlMs: BUDGET.cacheTtlMs, serveStaleMs: BUDGET.serveStaleMs, now });
  const authorization = `Basic ${Buffer.from(`${options.username}:${options.password}`).toString("base64")}`;

  async function ask(method: string, signal: AbortSignal): Promise<unknown> {
    const response = await doFetch(`${BASE_URL}/${method}`, {
      signal,
      // The login goes to PennDOT and nowhere it might redirect to.
      redirect: "error",
      headers: { accept: "application/json", authorization, ...(options.userAgent === undefined ? {} : { "user-agent": options.userAgent }) },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  async function load(): Promise<AuthorityFeedSnapshot> {
    const signal = AbortSignal.timeout(BUDGET.timeoutMs);
    // Both or neither: half an answer would pass for a whole one.
    const [events, winter] = await Promise.all([ask("liveEvents", signal), ask("winterConditions", signal)]);
    return {
      fetchedAt: new Date(now()).toISOString(),
      records: [...parseLiveEvents(events), ...parseWinterConditions(winter)].slice(0, BUDGET.maxRecords),
    };
  }

  function answer(read: Exclude<CacheRead<AuthorityFeedSnapshot>, { state: "miss" }>, box: BoundingBox, reason: string | null): RoadAuthoritySnapshot {
    return {
      status: read.state,
      fetchedAt: read.value.fetchedAt,
      reason,
      records: read.value.records.filter(({ geometry }) => geometry.type === "point" &&
        geometry.coordinate.lon >= box.west && geometry.coordinate.lon <= box.east &&
        geometry.coordinate.lat >= box.south && geometry.coordinate.lat <= box.north),
      covered: INFO.coverage,
    };
  }

  return {
    info: INFO,
    budget: BUDGET,
    probe: () => ({ available: true, reason: null }),
    async snapshot(corridor) {
      const cached = cache.read("feed");
      if (cached.state === "fresh") return answer(cached, corridor, null);
      try {
        await cache.load("feed", load);
        const fresh = cache.read("feed");
        if (fresh.state !== "miss") return answer(fresh, corridor, null);
      } catch {
        if (cached.state === "stale") return answer(cached, corridor, `${INFO.label} could not be refreshed; showing the last answer.`);
      }
      return { status: "unavailable", fetchedAt: null, reason: `${INFO.label} are unavailable right now.`, records: [], covered: [] };
    },
  };
}
