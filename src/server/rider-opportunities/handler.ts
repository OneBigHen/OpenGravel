import {
  opportunityFromInterestingPlace,
  opportunityFromNearbyPlace,
  rankRiderOpportunities,
  type RiderOpportunity,
} from "@/application/discover/rider-opportunities";
import type { RiderOpportunitiesBody } from "@/application/discover/rider-opportunities-contract";
import { rankThingEvents, rankThingPlaces } from "@/application/discover/things";
import type { PlaceEnricher } from "@/application/discover/interesting-place-source";
import type { NearbyPlace } from "@/application/places/types";
import { createSavedCopies, type SavedCopy } from "@/server/rider-opportunities/saved-copy";
import type { DiscoverCoordinator, InterestingPlace, InterestingPlaceSource } from "@/application/discover";
import { dedupePlaces } from "@/application/discover/dedupe";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import { defaultPlacesSource } from "@/server/places/handler";
import { discoverSourcesFromEnv, handleDiscoverCorridor } from "@/server/discover/handler";

type Env = Readonly<Record<string, string | undefined>>;

const DEFAULT_RADIUS_MILES = 100;
const MAX_RADIUS_MILES = 125;
const MAX_TILE_DEGREES = 1.45;
const MAX_TILES = 12;
const MAX_LINE_POINTS = 5_000;
const ROUTE_EVENT_BUFFER_MILES = 10;
const ROUTE_DISCOVER_BUFFER_METERS = 7_500;
const MILES_TO_METERS = 1609.344;
/** The provider's longest riding time. */
const MAX_RIDE_MINUTES = 7 * 24 * 60;
const GONE_ON_ARRIVAL = new Set(["over", "closed", "dark"]);

export interface RiderOpportunitiesDependencies {
  readonly env?: Env;
  readonly now?: () => number;
  /** Test/composition seam for corridor discovery; production uses env wiring. */
  readonly discoverCoordinator?: DiscoverCoordinator;
  readonly wikimediaSource?: InterestingPlaceSource | null;
  /** How long a near-me answer waits for Wikimedia. */
  readonly slowSourceMs?: number;
}

function finite(value: string | null): number | null {
  if (value === null || value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function boxAround(center: Coordinate, radiusMiles: number) {
  const meters = radiusMiles * MILES_TO_METERS;
  const latDegrees = meters / 111_320;
  const lonDegrees = meters / (111_320 * Math.max(0.2, Math.cos(center.lat * Math.PI / 180)));
  return {
    west: center.lon - lonDegrees,
    south: center.lat - latDegrees,
    east: center.lon + lonDegrees,
    north: center.lat + latDegrees,
  };
}

function tilesFor(center: Coordinate, radiusMiles: number) {
  const box = boxAround(center, radiusMiles);
  const xCount = Math.ceil((box.east - box.west) / MAX_TILE_DEGREES);
  const yCount = Math.ceil((box.north - box.south) / MAX_TILE_DEGREES);
  if (xCount * yCount > MAX_TILES) return [];
  const width = (box.east - box.west) / xCount;
  const height = (box.north - box.south) / yCount;
  return Array.from({ length: xCount * yCount }, (_, index) => {
    const x = index % xCount;
    const y = Math.floor(index / xCount);
    return {
      west: box.west + x * width,
      south: box.south + y * height,
      east: box.west + (x + 1) * width,
      north: box.south + (y + 1) * height,
    };
  });
}

function uniquePlaces<T extends { readonly id: string }>(values: readonly T[]): readonly T[] {
  return [...new Map(values.map((value) => [value.id, value])).values()];
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  run: (value: T) => Promise<R>,
): Promise<readonly R[]> {
  const results: R[] = new Array(values.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (next < values.length) {
      const index = next++;
      results[index] = await run(values[index]!);
    }
  }));
  return results;
}

const MINUTE_MS = 60_000;
/** The provider's clock: its `from` and `days` are local days there. */
const EVENTS_TIME_ZONE = "America/New_York";
/** A search is made from a rounded point (~5 km) so nearby asks share a saved copy. */
const CELL_DEGREES = 0.05;
const CELL_PADDING_MILES = 3;
/** How long an answer waits for Wikimedia before going without and filling in later. */
const DEFAULT_SLOW_MS = 900;
const ENRICH_BUDGET_MS = 6_000;
const ENRICH_CANDIDATES = 16;
const MAX_WINDOW_DAYS = 14;

interface EventsCopy {
  readonly places: readonly NearbyPlace[];
  readonly attribution: string;
  /** Every tile answered. */
  readonly complete: boolean;
  /** The provider honoured the dates asked, or none were asked. */
  readonly dated: boolean;
}

const eventCopies = createSavedCopies<EventsCopy>({ freshMs: 5 * MINUTE_MS, staleMs: 6 * 60 * MINUTE_MS, maxEntries: 200 });

export function clearRiderOpportunitiesCache(): void {
  eventCopies.clear();
}

type SourceReport = RiderOpportunitiesBody["sources"][number];

interface Part {
  readonly opportunities: readonly RiderOpportunity[];
  readonly sources: readonly SourceReport[];
  readonly pending?: boolean;
  readonly savedAt?: string;
}

interface Ask {
  readonly env: Env;
  readonly center: Coordinate;
  readonly radiusMiles: number;
  readonly window: { readonly from: string; readonly to: string } | null;
  readonly now: () => number;
  readonly signal: AbortSignal;
}

function localDay(at: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: EVENTS_TIME_ZONE }).format(at);
}

function providerDates(window: Ask["window"]): { readonly from: string; readonly days: number } | null {
  if (window === null) return null;
  const from = localDay(Date.parse(window.from));
  const last = localDay(Date.parse(window.to) - 1);
  return { from, days: Math.round((Date.parse(last) - Date.parse(from)) / 86_400_000) + 1 };
}

async function loadEvents(env: Env, center: Coordinate, radiusMiles: number, dates: ReturnType<typeof providerDates>): Promise<EventsCopy> {
  const source = await defaultPlacesSource(env);
  if (source === null) throw new Error("unconfigured");
  // Its own deadline, not the asker's: the answer is saved for the next rider.
  const answers = await mapWithConcurrency(tilesFor(center, radiusMiles), 4, (extent) =>
    source.inExtent(extent, { kinds: ["event"], window: "week", ...(dates === null ? {} : { dates }) }));
  const available = answers.flatMap((answer) => (answer.availability === "available" ? [answer] : []));
  if (available.length === 0) throw new Error("unavailable");
  return {
    places: uniquePlaces(available.flatMap((answer) => answer.places)),
    attribution: available[0]!.attribution,
    complete: available.length === answers.length,
    dated: dates === null || env["OGV_PLACES_FIXTURE"] === "1" || available.every((answer) => answer.datesFrom === dates.from),
  };
}

async function eventsPart(ask: Ask): Promise<Part> {
  const report = (status: SourceReport["status"], reason: string | null): readonly SourceReport[] =>
    [{ id: "events.henning.rodeo", status, reason }];
  const cell = {
    lat: Math.round(ask.center.lat / CELL_DEGREES) * CELL_DEGREES,
    lon: Math.round(ask.center.lon / CELL_DEGREES) * CELL_DEGREES,
  };
  const radius = ask.radiusMiles + CELL_PADDING_MILES;
  if (tilesFor(cell, radius).length === 0) return { opportunities: [], sources: report("unavailable", "That area is too large to check for events.") };
  const dates = providerDates(ask.window);
  const key = [cell.lat.toFixed(2), cell.lon.toFixed(2), radius, dates?.from ?? "", dates?.days ?? "", ask.env["OGV_PLACES_FIXTURE"] ?? ""].join("|");
  let copy: SavedCopy<EventsCopy>;
  try {
    copy = await eventCopies.get(
      key,
      ask.now,
      () => loadEvents(ask.env, cell, radius, dates),
      (value) => (value.complete ? 5 * MINUTE_MS : MINUTE_MS),
    );
  } catch (error) {
    const unconfigured = error instanceof Error && error.message === "unconfigured";
    return {
      opportunities: [],
      sources: report("unavailable", unconfigured ? "Events are not set up on this server." : "Events could not be checked right now."),
    };
  }
  const radiusMeters = ask.radiusMiles * MILES_TO_METERS;
  const opportunities = rankThingEvents(
    copy.value.places.filter((place) => haversine(ask.center, place.coordinate) <= radiusMeters),
    { now: new Date(ask.now()).toISOString(), center: ask.center, window: ask.window, sourceLabel: copy.value.attribution },
  );
  const farAhead = ask.window !== null && Date.parse(ask.window.from) - ask.now() > 3 * 86_400_000;
  const gap = !copy.value.complete
    ? "Only part of the riding radius could be checked."
    : !copy.value.dated && farAhead ? "Events that far ahead are not available yet." : null;
  return {
    opportunities,
    sources: report(gap === null ? "ok" : "partial", gap),
    ...(copy.fresh ? {} : { savedAt: new Date(copy.savedAt).toISOString() }),
  };
}

/** Resolves `late` when `work` has not settled in time; `work` carries on. */
function within<T>(work: Promise<T>, ms: number): Promise<{ readonly value: T } | "late"> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve("late"), ms);
    work.then(
      (value) => { clearTimeout(timer); resolve({ value }); },
      (error: unknown) => { clearTimeout(timer); reject(error); },
    );
  });
}

function canEnrich(source: InterestingPlaceSource): source is InterestingPlaceSource & PlaceEnricher {
  return "enrich" in source && typeof source.enrich === "function";
}

async function placesPart(ask: Ask, wikimediaSource: InterestingPlaceSource | null | undefined, slowMs: number): Promise<Part> {
  const radiusMeters = ask.radiusMiles * MILES_TO_METERS;
  const sources = discoverSourcesFromEnv(ask.env);
  const osm = sources.find((candidate) => candidate.id === "osm");
  const found = osm === undefined
    ? null
    : await osm.search({ samples: [{ center: ask.center, radiusMeters }] }, ask.signal)
      .catch(() => ({ status: "unavailable" as const, places: [], reason: "The regional places index could not be read." }));
  const mapped = found?.places ?? [];
  const reports: SourceReport[] = [{
    id: "osm-rider-places",
    status: found === null || found.status === "unavailable" ? "unavailable" : "ok",
    reason: found === null ? "The regional places index is not configured." : found.reason,
  }];
  const wiki = wikimediaSource !== undefined
    ? wikimediaSource
    : ask.env["OGV_PLACES_FIXTURE"] === "1" ? null : sources.find((source) => source.id === "wikimedia") ?? null;
  const context = { now: new Date(ask.now()).toISOString(), center: ask.center };
  const inRadius = (places: readonly InterestingPlace[]) =>
    dedupePlaces(places, (id) => (id === "osm" ? 0 : 1)).filter((place) => haversine(ask.center, place.coordinate) <= radiusMeters);
  let places = inRadius(mapped);
  let pending = false;

  if (wiki !== null && places.length === 0) {
    // Outside the regional index: Wikimedia searches a few circles instead.
    const tiles = tilesFor(ask.center, ask.radiusMiles);
    const centers = [ask.center, ...tiles.map((tile) => ({ lon: (tile.west + tile.east) / 2, lat: (tile.south + tile.north) / 2 }))]
      .filter((point) => haversine(ask.center, point) <= radiusMeters).slice(0, 12);
    const search = wiki.search(
      { samples: centers.map((center) => ({ center, radiusMeters: Math.min(10_000, radiusMeters) })) },
      AbortSignal.timeout(ENRICH_BUDGET_MS),
    ).catch(() => ({ status: "unavailable" as const, places: [], reason: "Wikimedia destinations could not be checked." }));
    const answered = await within(search, Math.max(slowMs, 1_500));
    if (answered === "late") {
      pending = true;
      reports.push({ id: "wikimedia", status: "partial", reason: "Still looking for places." });
    } else {
      const answer = answered.value;
      places = inRadius(answer.places);
      const wide = radiusMeters > 10_000;
      reports.push({
        id: "wikimedia",
        status: answer.status === "unavailable" ? "unavailable" : wide || answer.status === "stale" ? "partial" : "ok",
        reason: answer.reason ?? (wide ? "Selected destination areas were checked; Wikimedia coverage is incomplete across this riding radius." : null),
      });
    }
  }

  let opportunities = rankThingPlaces(places, context);
  if (wiki !== null && canEnrich(wiki) && mapped.length > 0) {
    // Photos and history for the leading few only; the list does not wait long.
    const leading = new Set(rankThingPlaces(places, context, ENRICH_CANDIDATES).map((item) => item.id));
    const candidates = places.filter((place) => leading.has(`discover:${place.id}`));
    const enriched = await within(
      wiki.enrich(candidates, AbortSignal.timeout(ENRICH_BUDGET_MS), ENRICH_BUDGET_MS).catch(() => candidates),
      slowMs,
    );
    if (enriched === "late") pending = true;
    else opportunities = rankThingPlaces(enriched.value, context);
  }
  return { opportunities, sources: reports, ...(pending ? { pending } : {}) };
}

function instant(value: string | null): number | null {
  if (value === null || value === "") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function invalid(message: string): Response {
  return Response.json({ error: { code: "validation", message } }, { status: 400 });
}

export async function handleRiderOpportunitiesNear(
  request: Request,
  dependencies: RiderOpportunitiesDependencies = {},
): Promise<Response> {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return invalid("Malformed opportunity query.");
  }
  const lat = finite(url.searchParams.get("lat"));
  const lon = finite(url.searchParams.get("lon"));
  const radiusMiles = finite(url.searchParams.get("radiusMiles")) ?? DEFAULT_RADIUS_MILES;
  if (lat === null || lon === null || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return invalid("A valid latitude and longitude are required.");
  }
  if (!(radiusMiles > 0) || radiusMiles > MAX_RADIUS_MILES) {
    return invalid(`radiusMiles must be greater than 0 and at most ${MAX_RADIUS_MILES}.`);
  }
  // `events` and `places` are asked apart so neither waits for the other.
  const part = url.searchParams.get("part");
  if (part !== null && part !== "events" && part !== "places") return invalid("part must be events or places.");
  const from = instant(url.searchParams.get("from"));
  const to = instant(url.searchParams.get("to"));
  const now = dependencies.now ?? Date.now;
  if (url.searchParams.has("from") || url.searchParams.has("to")) {
    if (from === null || to === null || to <= from || to - from > MAX_WINDOW_DAYS * 86_400_000 || Math.abs(from - now()) > 60 * 86_400_000) {
      return invalid("from and to must be ISO instants spanning at most two weeks, near today.");
    }
  }
  const center = { lon, lat };
  if (tilesFor(center, radiusMiles).length === 0) return invalid("The requested rider-opportunity area is too large.");

  const ask: Ask = {
    env: dependencies.env ?? process.env,
    center,
    radiusMiles,
    window: from === null || to === null ? null : { from: new Date(from).toISOString(), to: new Date(to).toISOString() },
    now,
    signal: request.signal,
  };
  const parts = await Promise.all([
    ...(part === "places" ? [] : [eventsPart(ask)]),
    ...(part === "events" ? [] : [placesPart(ask, dependencies.wikimediaSource, dependencies.slowSourceMs ?? DEFAULT_SLOW_MS)]),
  ]);
  const savedAt = parts.find((answer) => answer.savedAt !== undefined)?.savedAt;
  const body: RiderOpportunitiesBody = {
    generatedAt: new Date(now()).toISOString(),
    mode: "near",
    opportunities: parts.flatMap((answer) => answer.opportunities),
    searchedRadiusMiles: radiusMiles,
    sources: parts.flatMap((answer) => answer.sources),
    ...(parts.some((answer) => answer.pending === true) ? { pending: true } : {}),
    ...(savedAt === undefined ? {} : { savedAt }),
  };
  return Response.json(body, { headers: { "cache-control": "private, no-store" } });
}

function optionalPositive(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function optionalInstant(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function routePoint(value: unknown): Coordinate | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const lon = record["lon"];
  const lat = record["lat"];
  return typeof lon === "number" && Number.isFinite(lon) && lon >= -180 && lon <= 180
    && typeof lat === "number" && Number.isFinite(lat) && lat >= -90 && lat <= 90
    ? { lon, lat }
    : null;
}

export async function handleRiderOpportunitiesRoute(
  request: Request,
  dependencies: RiderOpportunitiesDependencies = {},
): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: { code: "validation", message: "A JSON body is required." } }, { status: 400 });
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return Response.json({ error: { code: "validation", message: "A JSON body is required." } }, { status: 400 });
  }
  const input = body as Record<string, unknown>;
  const raw = input["line"];
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > MAX_LINE_POINTS) {
    return Response.json({ error: { code: "validation", message: `line must contain 2–${MAX_LINE_POINTS} points.` } }, { status: 400 });
  }
  const line = raw.map(routePoint);
  if (line.some((point) => point === null)) {
    return Response.json({ error: { code: "validation", message: "line contains an invalid coordinate." } }, { status: 400 });
  }
  const route = line as Coordinate[];
  const routeDistanceMeters = optionalPositive(input["routeDistanceMeters"]);
  const routeDurationSeconds = optionalPositive(input["routeDurationSeconds"]);
  const departAt = optionalInstant(input["departAt"]);
  if (
    (input["routeDistanceMeters"] !== undefined && routeDistanceMeters === null)
    || (input["routeDurationSeconds"] !== undefined && routeDurationSeconds === null)
    || (input["departAt"] !== undefined && departAt === null)
  ) {
    return Response.json({
      error: {
        code: "validation",
        message: "routeDistanceMeters/routeDurationSeconds must be positive and departAt must be an ISO instant.",
      },
    }, { status: 400 });
  }
  const env = dependencies.env ?? process.env;
  const nowMs = (dependencies.now ?? Date.now)();
  const now = new Date(nowMs).toISOString();

  const placesSource = await defaultPlacesSource(env);
  const [placesAnswer, discoverAnswer] = await Promise.all([
    placesSource === null
      ? Promise.resolve(null)
      : placesSource.alongRoute(
          {
            line: route,
            bufferMiles: ROUTE_EVENT_BUFFER_MILES,
            // Lets the provider say what each place will be like on arrival.
            departAt: departAt ?? now,
            ...(routeDurationSeconds === null ? {} : { durationMinutes: Math.min(MAX_RIDE_MINUTES, routeDurationSeconds / 60) }),
            picks: true,
          },
          { kinds: ["event", "happy_hour", "brewery"], window: "week" },
          request.signal,
        ),
    handleDiscoverCorridor({
      line: route.map((point) => [point.lon, point.lat]),
      bufferMeters: ROUTE_DISCOVER_BUFFER_METERS,
      limit: 60,
    }, {
      env,
      ...(dependencies.discoverCoordinator === undefined
        ? {}
        : { coordinator: dependencies.discoverCoordinator }),
    }, request.signal),
  ]);

  const nearby = placesAnswer?.availability === "available"
    ? placesAnswer.places.filter((place) => place.pick?.chore !== true && !GONE_ON_ARRIVAL.has(place.onArrival?.state ?? ""))
    : [];
  const discovered = discoverAnswer.status === 200 && "places" in discoverAnswer.body
    ? discoverAnswer.body.places
    : [];
  const context = {
    now,
    routeAware: true,
    ...(routeDistanceMeters === null ? {} : { routeDistanceMeters }),
    ...(routeDurationSeconds === null ? {} : { routeDurationSeconds }),
    ...(departAt === null ? {} : { departAt }),
    placesSourceLabel: placesAnswer?.availability === "available"
      ? placesAnswer.attribution
      : "events.henning.rodeo",
  } as const;
  const opportunities: RiderOpportunity[] = [
    ...uniquePlaces(nearby).map((place) => opportunityFromNearbyPlace(place, context)),
    ...uniquePlaces(discovered).map((place) => opportunityFromInterestingPlace(place, context)),
  ];

  const bodyOut: RiderOpportunitiesBody = {
    generatedAt: now,
    mode: "route",
    opportunities: rankRiderOpportunities(opportunities, 8),
    searchedRadiusMiles: null,
    sources: [
      {
        id: "events.henning.rodeo",
        status: placesSource === null || placesAnswer === null || placesAnswer.availability === "unavailable" ? "unavailable" : "ok",
        reason: placesSource === null
          ? "The events and places provider is not configured."
          : placesAnswer?.availability === "unavailable"
            ? placesAnswer.reason
            : null,
      },
      {
        id: "discover",
        status: discoverAnswer.status === 200 ? "ok" : "unavailable",
        reason: discoverAnswer.status === 200 ? null : "Route-side places are unavailable right now.",
      },
    ],
  };
  return Response.json(bodyOut, { headers: { "cache-control": "private, no-store" } });
}
