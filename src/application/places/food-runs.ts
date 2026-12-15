/**
 * Food runs: a reason to ride. "Ice cream run", "diner breakfast", "BBQ",
 * "happy hour": a local place a good ride away that is open when you get there.
 *
 * Nearby search answers "the closest coffee". A food run answers a rider's
 * question instead: somewhere worth riding *to*, 8 to 40 miles out, not a
 * chain, and still open when the rider arrives. Picking one is the existing
 * Directions flow; this module only finds and ranks.
 *
 * Honest limits:
 * - Distances are as the crow flies, and the arrival time used for "open when
 *   you get there" is a rough one (crow-flies miles × 1.3 at 40 mph). The words
 *   never claim a minute-exact arrival.
 * - "Local" means no chain brand is known for it; a place with no brand data
 *   and an unfamiliar name counts as local.
 * - Hours a provider did not give are unknown, never open.
 *
 * Pure: no clock (callers pass `nowMs`), no provider.
 */

import type { PlaceMatch } from "@/application/geocoding/place-search";
import { openingAt } from "@/application/places/opening-hours";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

export const FOOD_RUN_IDS = ["ice-cream", "diner", "coffee", "bakery", "bbq", "brewery", "happy-hour", "events"] as const;
export type FoodRunId = (typeof FOOD_RUN_IDS)[number];

export interface FoodRunKind {
  readonly id: FoodRunId;
  /** The button's word. */
  readonly label: string;
  /** The results heading. */
  readonly title: string;
  /** What the POI search is asked for (`null`: the places feed answers instead: happy hours, events). */
  readonly query: string | null;
  readonly empty: string;
}

export const FOOD_RUNS: readonly FoodRunKind[] = [
  { id: "ice-cream", label: "Ice cream", title: "Ice cream runs", query: "ice cream", empty: "No local ice cream stands found 8–40 mi from here." },
  { id: "diner", label: "Diner", title: "Diner runs", query: "diner", empty: "No local diners found 8–40 mi from here." },
  { id: "coffee", label: "Coffee", title: "Coffee runs", query: "coffee", empty: "No local coffee shops found 8–40 mi from here." },
  { id: "bakery", label: "Pie & bakery", title: "Pie and bakery runs", query: "bakery", empty: "No local bakeries found 8–40 mi from here." },
  { id: "bbq", label: "BBQ", title: "BBQ runs", query: "barbecue", empty: "No local BBQ found 8–40 mi from here." },
  { id: "brewery", label: "Brewery", title: "Brewery runs", query: "brewery", empty: "No local breweries found 8–40 mi from here." },
  { id: "happy-hour", label: "Happy hour", title: "Happy hour runs", query: null, empty: "No happy hours found 8–40 mi from here today." },
  { id: "events", label: "Events", title: "Worth the ride this week", query: null, empty: "No events found 8–40 mi from here this week." },
];

export function foodRunKind(id: string | null | undefined): FoodRunKind | null {
  return FOOD_RUNS.find((kind) => kind.id === id) ?? null;
}

/** Closer than this is an errand, not a ride. */
export const FOOD_RUN_MIN_MILES = 8;
/** Farther than this and it is a day trip, not a run. */
export const FOOD_RUN_MAX_MILES = 40;
/** The run riders mean: about half an hour each way. */
const FOOD_RUN_SWEET_MILES = 22;
const ROAD_FACTOR = 1.3;
const RUN_MPH = 40;
const METERS_PER_MILE = 1609.344;
const MAX_ROWS = 8;

/** One candidate as the server returns it: a place, and for a happy hour its specials. */
export interface FoodRunPlace {
  readonly place: PlaceMatch;
  /** Happy-hour specials, verbatim from the source ("$5 drafts"). */
  readonly specials?: readonly string[];
  /** The happy hour's window today (ISO), when the source gave one. */
  readonly fromUtc?: string | null;
  readonly untilUtc?: string | null;
  /** The source's weekly schedule ("Mon–Fri 3–6 PM"). */
  readonly schedule?: string | null;
  /** The source's own short time label ("Sat 7 PM"), for an event without parseable times. */
  readonly when?: string | null;
  /** Only an explicit `true` from the source: a motorcycle event (bike night, rally, show). */
  readonly motorcycle?: boolean;
  /** Where an event happens and what it is ("Hellerick's Farm · festival"). */
  readonly about?: string | null;
}

export type FoodRunAnswer =
  | { readonly status: "ok"; readonly kind: FoodRunId; readonly places: readonly FoodRunPlace[] }
  | { readonly status: "unavailable"; readonly kind: FoodRunId; readonly reason: string };

/**
 * National and big regional chains riders do not ride out for. A TomTom brand
 * already marks most chains; this catches the ones listed without one.
 */
const CHAIN_NAMES = [
  "dairy queen", "rita's", "ritas italian", "baskin", "cold stone", "carvel", "friendly'?s", "dunkin", "starbucks", "tim hortons",
  "panera", "ihop", "denny'?s", "waffle house", "cracker barrel", "bob evans", "perkins", "sheetz", "wawa",
  "mcdonald'?s", "burger king", "wendy'?s", "chick-fil-a", "subway", "dickey'?s", "famous dave'?s", "sonic drive",
  "applebee'?s", "krispy kreme", "chili'?s", "buffalo wild wings", "olive garden", "red robin",
  "ruby tuesday", "texas roadhouse", "outback", "kfc", "taco bell", "arby'?s", "popeyes", "five guys", "tgi friday'?s?",
  "7-eleven", "royal farms", "turkey hill", "chickie'?s", "dave & buster'?s", "hooters", "twin peaks", "yard house",
  "bj'?s restaurant", "caribou coffee", "peet'?s", "dutch bros", "auntie anne'?s", "cinnabon", "tropical smoothie",
];

/**
 * Words a chain puts after its own name ("Perkins Restaurant & Bakery",
 * "Dairy Queen Grill & Chill"). A name with any other word after the chain's
 * ("Perkins Family Farm Creamery", "Outback Trail Diner") is a local place.
 */
const CHAIN_TAIL_WORDS = [
  "and", "restaurants?", "bakery", "grill", "chill", "bar", "coffee", "donuts?", "doughnuts?", "cafe", "café", "family",
  "express", "drive-?in", "old", "country", "store", "kitchen", "creamery", "italian", "ices?", "burgers?", "fries",
  "bar-?b-?que", "barbecue", "bbq", "pit", "brewhouse", "pretzels?", "smoothie", "minit", "market", "robbins",
  "steakhouse", "house", "wings", "pancakes?", "shop", "eatery", "co", "company", "cream", "markets?", "bake", "bread",
  "louisiana", "chicken", "neighborhood", "gourmet", "brews", "pete'?s", "fashioned", "hamburgers?", "frozen", "custard",
].join("|");

const CHAINS = new RegExp(
  `^(?:the\\s+)?(?:${CHAIN_NAMES.join("|")})(?:[\\s'’&+,.\\-]+(?:${CHAIN_TAIL_WORDS})\\b)*[\\s'’&+,.]*(?:[-–—#(@|:].*|\\s(?:at|of|in)\\s.*|\\d.*)?$`,
  "i",
);

/** How far a place is from the run riders mean; a short hop counts worse than a longer ride. */
function fit(mile: number): number {
  return mile < FOOD_RUN_SWEET_MILES ? (FOOD_RUN_SWEET_MILES - mile) * 1.5 : mile - FOOD_RUN_SWEET_MILES;
}

/** Not a place to stop: plants, warehouses, wholesalers and companies that share a food word ("Bimbo Bakeries", "Gemco Stores Inc"). */
const NOT_A_STOP = /\b(?:bakeries|wholesale(?:rs?)?|distribut(?:or|ors|ion|ing)|warehouse|(?:frozen |food )?products|headquarters|corporate|(?:stores?|enterprises|industries|holdings),?\s+(?:inc|llc))\b/i;

export function isNotAStop(name: string): boolean {
  return NOT_A_STOP.test(name);
}

export function isChain(place: Pick<PlaceMatch, "name"> & { readonly brand?: string }): boolean {
  return (place.brand !== undefined && place.brand.trim() !== "") || CHAINS.test(place.name);
}

/** A row for the results list (the shape `StopResults` draws), plus the happy-hour words. */
export interface FoodRunRow {
  readonly place: PlaceMatch;
  /** Crow-flies miles from the rider. */
  readonly mile: number;
  readonly extra: null;
  readonly arrival: number | null;
  readonly open: boolean | undefined;
  readonly hours: string;
  readonly reason: string;
  /** One line under the row: the first specials, or the schedule. */
  readonly note?: string;
}

function clock(iso: string, timeZone: string | undefined): string | null {
  const instant = Date.parse(iso);
  if (!Number.isFinite(instant)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true, ...(timeZone ? { timeZone } : {}) })
      .format(new Date(instant)).replace(":00", "").replace(/\s?(AM|PM)$/i, (_match, half: string) => ` ${half.toLowerCase()}`);
  } catch {
    return null;
  }
}

function dayClock(iso: string, timeZone: string | undefined): string | null {
  const instant = Date.parse(iso);
  if (!Number.isFinite(instant)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { weekday: "short", hour: "numeric", minute: "2-digit", hour12: true, ...(timeZone ? { timeZone } : {}) })
      .format(new Date(instant)).replace(":00", "").replace(/\s?(AM|PM)$/i, (_match, half: string) => ` ${half.toLowerCase()}`);
  } catch {
    return null;
  }
}

/** An event with a start and no end is taken as over this long after it started. */
const EVENT_OPEN_ENDED_MS = 6 * 3_600_000;

/** An event: over by arrival drops it; on now says till when; later says the day and hour. */
function eventStatus(candidate: FoodRunPlace, arrivalMs: number, timeZone: string | undefined) {
  const from = candidate.fromUtc ? Date.parse(candidate.fromUtc) : Number.NaN;
  const until = candidate.untilUtc ? Date.parse(candidate.untilUtc) : Number.NaN;
  if (Number.isFinite(until) && arrivalMs >= until) return null;
  // No end time: a start long past is last week's row, never "On now".
  if (!Number.isFinite(until) && Number.isFinite(from) && arrivalMs - from > EVENT_OPEN_ENDED_MS) return null;
  if (Number.isFinite(from) && arrivalMs < from) {
    return { open: true, hours: `Starts ${dayClock(candidate.fromUtc!, timeZone) ?? candidate.when ?? "later"}`, startsMs: from };
  }
  if (Number.isFinite(from)) {
    const end = Number.isFinite(until) ? clock(candidate.untilUtc!, timeZone) : null;
    return { open: true, hours: end ? `On now till ${end}` : "On now", startsMs: arrivalMs };
  }
  return { open: undefined, hours: candidate.when ?? "Time unknown", startsMs: Number.POSITIVE_INFINITY };
}

function happyHourStatus(candidate: FoodRunPlace, arrivalMs: number, timeZone: string | undefined) {
  const from = candidate.fromUtc ? Date.parse(candidate.fromUtc) : Number.NaN;
  const until = candidate.untilUtc ? Date.parse(candidate.untilUtc) : Number.NaN;
  if (!Number.isFinite(until)) return { open: undefined, hours: candidate.schedule ?? "Times unknown" };
  const end = clock(candidate.untilUtc!, timeZone);
  if (arrivalMs >= until) return { open: false, hours: "Over by the time you get there" };
  if (Number.isFinite(from) && arrivalMs < from) {
    const start = clock(candidate.fromUtc!, timeZone);
    const sameHalf = start !== null && end !== null && start.slice(-2) === end.slice(-2);
    return { open: true, hours: start && end ? `Happy hour ${sameHalf ? start.slice(0, -3) : start}–${end}` : "Happy hour later today" };
  }
  return { open: true, hours: end ? `Happy hour till ${end}` : "Happy hour on when you get there" };
}

/**
 * The runs worth riding, best first: a good ride away (8–40 mi), never a chain,
 * open (or on) when the rider gets there before unknown, unknown before closed,
 * then nearest to a half-hour ride. At most eight.
 */
export function rankFoodRun(
  kind: FoodRunId,
  candidates: readonly FoodRunPlace[],
  at: Coordinate,
  nowMs: number,
  timeZone?: string,
): FoodRunRow[] {
  const seen = new Set<string>();
  const rows = candidates.flatMap((candidate): (FoodRunRow & { readonly rank: number })[] => {
    const { place } = candidate;
    const key = `${place.name.toLowerCase()}|${place.coordinate.lat.toFixed(3)}|${place.coordinate.lon.toFixed(3)}`;
    if (seen.has(key) || isChain(place) || isNotAStop(place.name)) return [];
    seen.add(key);
    const mile = haversine(at, place.coordinate) / METERS_PER_MILE;
    if (mile < FOOD_RUN_MIN_MILES || mile > FOOD_RUN_MAX_MILES) return [];
    const arrival = nowMs + (mile * ROAD_FACTOR / RUN_MPH) * 3_600_000;
    let open: boolean | undefined;
    let hours: string;
    if (kind === "events") {
      const status = eventStatus(candidate, arrival, timeZone);
      if (status === null) return [];
      const note = [candidate.motorcycle ? "Motorcycle event" : null, candidate.about ?? null].filter(Boolean).join(" · ");
      // Motorcycle events first, then soonest, then nearest a half-hour ride.
      const soon = Number.isFinite(status.startsMs) ? Math.max(0, status.startsMs - nowMs) / 3_600_000 : 1e6;
      return [{
        place, mile, extra: null, arrival, open: status.open, hours: status.hours,
        rank: (candidate.motorcycle ? 0 : 1e7) + soon * 10 + fit(mile) / 100,
        reason: candidate.motorcycle ? "A motorcycle event a good ride away" : "A good ride away, and on soon",
        ...(note === "" ? {} : { note }),
      }];
    }
    if (kind === "happy-hour") {
      ({ open, hours } = happyHourStatus(candidate, arrival, timeZone ?? place.hours?.zone));
    } else {
      const schedule = openingAt(place.hours, arrival);
      open = schedule?.open ?? undefined;
      hours = schedule === null ? "Hours unknown" : !schedule.open ? "Closed by the time you get there"
        : schedule.until ? `Open till ${schedule.until}` : "Open when you get there";
    }
    const specials = (candidate.specials ?? []).filter((line) => line.trim() !== "").slice(0, 2);
    const note = specials.length > 0 ? specials.join(" · ") : kind === "happy-hour" && candidate.schedule ? candidate.schedule : undefined;
    const rank = (open === true ? 0 : open === undefined ? 1 : 2) * 1000 + fit(mile);
    return [{
      place, mile, extra: null, arrival, open, hours, rank,
      reason: open === true ? "Local, a good ride away, open when you get there" : "Local and a good ride away",
      ...(note === undefined ? {} : { note }),
    }];
  });
  return rows.sort((a, b) => a.rank - b.rank).slice(0, MAX_ROWS).map((row): FoodRunRow => {
    const { rank, ...rest } = row;
    void rank;
    return rest;
  });
}
