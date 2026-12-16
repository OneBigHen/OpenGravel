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
import { compassWord } from "@/application/discover/sunset-view";
import { happyHourWindowAt, windowClock } from "@/application/places/happy-hour-schedule";
import { openingAt } from "@/application/places/opening-hours";
import { RIDE_WINDOW_ICE_AIR_F } from "@/application/weather/ride-window";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import type { DarkFacts, NightFacts } from "@/application/places/dark-sky-run";

export const FOOD_RUN_IDS = ["ice-cream", "diner", "coffee", "bakery", "bbq", "brewery", "happy-hour", "sunset", "sunrise", "dark-sky", "events"] as const;
export type FoodRunId = (typeof FOOD_RUN_IDS)[number];

export interface FoodRunKind {
  readonly id: FoodRunId;
  /** The button's word. */
  readonly label: string;
  /** The results heading. */
  readonly title: string;
  /** What the POI search is asked for (`null`: another source answers: the places feed for happy hours and events, the overlook index for sunsets). */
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
  { id: "sunset", label: "Sunset", title: "Sunset overlooks", query: null, empty: "No overlooks facing the sunset found 8–40 mi from here." },
  { id: "sunrise", label: "Sunrise", title: "Sunrise overlooks", query: null, empty: "No overlooks facing the sunrise found 8–40 mi from here." },
  { id: "dark-sky", label: "Stars", title: "Dark-sky overlooks", query: null, empty: "No overlooks with a dark sky found 8–60 mi from here." },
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

/** An overlook's next sunset, as the server measured it (`application/discover/sunset-view.ts`). */
export interface SunsetFacts {
  /** The last minute of sun over this overlook's own skyline. */
  readonly lastSunUtc: string;
  /** The standard sunset over a flat horizon. */
  readonly sunsetUtc: string;
  /** Where the sun goes down, degrees from north. */
  readonly azimuth: number;
  /** Minutes the far ridge takes off the day. */
  readonly ridgeMinutes: number;
  /** Why it faces the sunset: the mapper's direction, a lookout tower, or the land's drop. */
  readonly evidence: "tagged" | "tower" | "terrain";
  /** How far the valley toward the sunset lies below the overlook, in metres. */
  readonly valleyMeters: number;
  /** The mapper's direction nearest the sunset, when there is one. */
  readonly mappedToward?: number;
}

/** An overlook's next sunrise, as the server measured it (`application/discover/sunset-view.ts`). */
export interface SunriseFacts {
  /** The first minute of sun over this overlook's own skyline. */
  readonly firstSunUtc: string;
  /** The standard sunrise over a flat horizon. */
  readonly sunriseUtc: string;
  /** Civil dawn that morning at the overlook: light enough to see the road (absent when the sun never gets that low). */
  readonly dawnUtc?: string;
  /** Where the sun comes up, degrees from north. */
  readonly azimuth: number;
  /** Minutes the far ridge holds the sun back. */
  readonly ridgeMinutes: number;
  readonly evidence: "tagged" | "tower" | "terrain";
  /** How far the valley toward the sunrise lies below the overlook, in metres. */
  readonly valleyMeters: number;
  readonly mappedToward?: number;
}

/** The forecast sky at sunset (or sunrise) where the rider is. */
export interface SunsetSky {
  /** In a week's outlook: which upcoming sun this is (0 the next). */
  readonly nth?: number;
  readonly atUtc: string;
  /** The National Weather Service's words ("Partly Cloudy"). */
  readonly forecast: string;
  readonly precipChance?: number;
  readonly temperatureF?: number;
}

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
  /** A sunset overlook's next sunset. */
  readonly sunset?: SunsetFacts;
  /** A sunrise overlook's next sunrise. */
  readonly sunrise?: SunriseFacts;
  /** A dark-sky overlook: how dark its sky is, estimated from the towns around it. */
  readonly dark?: DarkFacts;
}

export type FoodRunAnswer =
  | {
    readonly status: "ok";
    readonly kind: FoodRunId;
    readonly places: readonly FoodRunPlace[];
    /** A sun run: the sky at the sun it planned for. */
    readonly sky?: SunsetSky | null;
    /** A sun run: the sky at each upcoming sun the forecast covers, to find a clearer day. */
    readonly outlook?: readonly SunsetSky[];
    /** A sun run: which upcoming sun it planned for (0 the next). */
    readonly nth?: number;
    /** A dark-sky run: the week's nights, with their moon and sky. */
    readonly nights?: readonly NightFacts[];
  }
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
  /** A sunset or sunrise overlook: when the rider leaves it, the show over (epoch ms). */
  readonly doneMs?: number;
  /** What to ride on to afterwards ("Then happy hour at …", "Then breakfast at …"). */
  readonly then?: string;
  /** The place `then` names, so the whole evening (or morning) can be planned in one tap. */
  readonly thenPlace?: PlaceMatch;
  /** A sunset or sunrise overlook: when to leave for it (epoch ms), when that is still ahead. */
  readonly leaveAtMs?: number;
  /**
   * A sunset or sunrise overlook: when to be there (epoch ms, on the minute),
   * the settle time before the sun. Directions plans the ride to arrive then,
   * so the real route's time sets the departure.
   */
  readonly arriveByMs?: number;
  /** A sunrise overlook: civil dawn that morning (epoch ms), to say when the ride there starts in the dark. */
  readonly dawnMs?: number;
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

/** Get there this long before the last sun: park, walk to the rail, watch the light go gold. */
export const SUNSET_SETTLE_MS = 20 * 60_000;
/** Arriving later than this before the last sun misses it. */
const SUNSET_LATEST_MS = 5 * 60_000;
/** Ride time to an overlook: real routes from Wellsboro ran ~1.4× the crow-flies miles at ~35 mph average. */
const SUNSET_ROAD_FACTOR = 1.4;
const SUNSET_MPH = 35;
/** The afterglow: a rider stays this long after the last sun. */
export const SUNSET_LINGER_MS = 10 * 60_000;
/** The light running down the valley: a rider stays this long after the first sun. */
export const SUNRISE_LINGER_MS = 20 * 60_000;
/**
 * A sun run plans for the next standard sunrise or sunset at least this far
 * ahead: the nearest overlook (8 mi, ~19 min up the hill, with the 5 minute
 * margin) can still be made with "Go now", though without time to settle.
 * Closer to it, every overlook would be too late, and the next day's is the
 * useful one. Measured on the standard time, so an overlook whose ridge holds
 * the first sun back past it is planned for the next day too.
 */
export const SUN_RUN_LOOKAHEAD_MS = 25 * 60_000;
/** Breakfast after a sunrise is worth it this close to the overlook. */
const AFTER_SUNRISE_MAX_MILES = 15;
/** A happy hour after the sunset is worth it this close to the overlook… */
const AFTER_SUNSET_MAX_MILES = 15;
/** …with at least this long left when the rider gets there. */
const AFTER_SUNSET_MIN_LEFT_MS = 30 * 60_000;

function localDay(instant: number, timeZone: string | undefined): string {
  try {
    return new Intl.DateTimeFormat("en-US", { year: "numeric", month: "numeric", day: "numeric", ...(timeZone ? { timeZone } : {}) }).format(new Date(instant));
  } catch {
    return new Date(instant).toDateString();
  }
}

function weekday(instant: number, timeZone: string | undefined): string {
  try {
    return new Intl.DateTimeFormat("en-US", { weekday: "short", ...(timeZone ? { timeZone } : {}) }).format(new Date(instant));
  } catch {
    return "";
  }
}

/** "Tomorrow: " for the next local day, "Tue: " for another, nothing for today. */
function dayPrefix(instant: number, nowMs: number, timeZone: string | undefined): string {
  if (localDay(instant, timeZone) === localDay(nowMs, timeZone)) return "";
  return localDay(instant, timeZone) === localDay(nowMs + 86_400_000, timeZone) ? "Tomorrow: " : `${weekday(instant, timeZone)}: `;
}

type SunPhase = "sunset" | "sunrise";

function longWeekday(instant: number, timeZone: string | undefined): string {
  try {
    return new Intl.DateTimeFormat("en-US", { weekday: "long", ...(timeZone ? { timeZone } : {}) }).format(new Date(instant));
  } catch {
    return weekday(instant, timeZone);
  }
}

/**
 * "Leave by 3:55 · last sun 4:41 pm", "Go now · first sun 7:24 am", or too
 * late; another day names itself ("Tomorrow: leave by…"). `sunMs` is the last
 * sun of a sunset or the first sun of a sunrise over the overlook's skyline.
 */
function sunStatus(phase: SunPhase, sunMs: number, nowMs: number, arrivalMs: number, timeZone: string | undefined): { readonly open: boolean; readonly hours: string; readonly leaveAtMs?: number } | null {
  if (!Number.isFinite(sunMs)) return null;
  if (arrivalMs + SUNSET_LATEST_MS > sunMs) return { open: false, hours: phase === "sunset" ? "The sun is down before you get there" : "The sun is up before you get there" };
  const sunClock = clock(new Date(sunMs).toISOString(), timeZone);
  if (sunClock === null) return null;
  const sunWords = `${phase === "sunset" ? "last" : "first"} sun ${sunClock}`;
  // To the minute before: an early leave costs a minute, a late one the show.
  const leaveBy = Math.floor((sunMs - (arrivalMs - nowMs) - SUNSET_SETTLE_MS) / 60_000) * 60_000;
  if (leaveBy <= nowMs) return { open: true, hours: `Go now · ${sunWords}` };
  const leaveClock = clock(new Date(leaveBy).toISOString(), timeZone) ?? "";
  // "3 pm" is "3:00" beside "last sun 4:41 pm": the half of day is said once.
  const leaveTime = leaveClock.includes(":") ? leaveClock : leaveClock.replace(/ (am|pm)$/, ":00 $1");
  const leave = leaveTime.slice(-2) === sunClock.slice(-2) ? leaveTime.slice(0, -3) : leaveTime;
  const day = dayPrefix(sunMs, nowMs, timeZone);
  return { open: true, hours: `${day}${day ? "leave" : "Leave"} by ${leave} · ${sunWords}`, leaveAtMs: leaveBy };
}

/** What we know about which way it looks, in a rider's words. */
function sunNote(phase: SunPhase, facts: { readonly azimuth: number; readonly evidence: SunsetFacts["evidence"]; readonly valleyMeters: number; readonly ridgeMinutes: number; readonly mappedToward?: number }): string {
  const toward = compassWord(facts.azimuth);
  const view = facts.evidence === "tower" ? "Lookout tower: open sky every way from the top"
    : facts.evidence === "tagged" ? `Mapped looking ${compassWord(facts.mappedToward ?? facts.azimuth)}, into the ${phase}`
    : `The land drops ${Math.max(10, Math.round((facts.valleyMeters * 3.281) / 10) * 10)} ft to the ${toward}`;
  if (facts.ridgeMinutes < 3) return view;
  return phase === "sunset" ? `${view} · a far ridge takes ${facts.ridgeMinutes} min off sunset` : `${view} · a far ridge holds the sun back ${facts.ridgeMinutes} min`;
}

/** One phrase's cloud cover, 0 (sunny, clear) to 4 (cloudy); `null` for words that say nothing of it ("Breezy"). */
function cloudScore(phrase: string): number | null {
  const words = phrase.trim();
  if (/^(?:sunny|clear)$/i.test(words)) return 0;
  if (/^mostly (?:sunny|clear)$/i.test(words)) return 1;
  if (/^partly (?:sunny|cloudy)$/i.test(words)) return 2;
  if (/^mostly cloudy$/i.test(words)) return 3;
  if (/^(?:cloudy|overcast)$/i.test(words)) return 4;
  return null;
}

/** A sky the words do not place: neither called grey nor offered as clear. */
const SKY_UNKNOWN = 2.5;

/**
 * How clear the National Weather Service's words say the sky is, 0 (sunny,
 * clear) to 5 (rain likely): 3 and up hides the sun. A slight chance of a
 * shower is a 3; a likely one, or a 30% chance and up, is a 5. A compound
 * forecast ("Mostly Sunny then Partly Cloudy") counts its cloudiest part;
 * words that say nothing of the sky ("Breezy") are {@link SKY_UNKNOWN}.
 */
export function skyScore(sky: Pick<SunsetSky, "forecast" | "precipChance">): number {
  const words = sky.forecast.trim();
  const wet = /thunder|storm|rain|shower|snow|sleet|drizzle|freezing|flurr|fog|haze|smoke/i.test(words);
  if (wet) return (sky.precipChance ?? 0) >= 30 || /likely|^(?!.*chance)/i.test(words) ? 5 : 3;
  const parts = words.split(/\s+(?:then|and|to|becoming)\s+/i).map(cloudScore).filter((score): score is number => score !== null);
  return parts.length === 0 ? SKY_UNKNOWN : Math.max(...parts);
}

/** "4:44 pm" today, "tomorrow 7:21 am", "Thu 4:42 pm" another day. */
function whenWords(iso: string, nowMs: number | undefined, timeZone: string | undefined): string | null {
  const instant = Date.parse(iso);
  const time = clock(iso, timeZone);
  if (time === null || nowMs === undefined || !Number.isFinite(instant)) return time;
  const day = dayPrefix(instant, nowMs, timeZone);
  return day === "" ? time : `${day === "Tomorrow: " ? "tomorrow" : day.slice(0, -2)} ${time}`;
}

/** The results' first line for a sunset run: the forecast sky at sunset near the rider. */
export function sunsetSkyLine(sky: SunsetSky | null | undefined, timeZone?: string, phase: SunPhase = "sunset", nowMs?: number): string | null {
  if (sky === null || sky === undefined || sky.forecast.trim() === "") return null;
  const when = whenWords(sky.atUtc, nowMs, timeZone);
  const rain = typeof sky.precipChance === "number" && sky.precipChance >= 30 ? `, ${sky.precipChance}% chance of rain` : "";
  return `Sky at ${phase}${when ? ` (${when})` : ""} near you: ${sky.forecast}${rain}.${skyScore(sky) >= 3 ? " The sun may not show." : ""}`;
}

/** A clearer sun to ride for: what to say, and which upcoming sun to plan for. */
export interface SunOutlookPick {
  readonly text: string;
  /** The button's words ("Plan for Thursday's sunset"); `null` when there is no clearer day to offer. */
  readonly label: string | null;
  readonly nth: number | null;
}

/**
 * When the sun planned for looks grey, the soonest clearer one this week
 * (partly cloudy or better, under a 30% chance of rain, above freezing, as
 * the best time to ride never offers ice): "Thursday looks clearer: Mostly
 * Sunny, 48°F." With none, says so, and says when the clearer ones are too
 * cold. `null` when the planned sky is fine or unknown: a guess is never
 * offered as a forecast.
 */
export function sunOutlookPick(outlook: readonly SunsetSky[] | undefined, plannedNth: number, nowMs: number, timeZone?: string, phase: SunPhase = "sunset"): SunOutlookPick | null {
  const planned = outlook?.find((entry) => entry.nth === plannedNth);
  if (outlook === undefined || planned === undefined || skyScore(planned) < 3) return null;
  const clearer = outlook
    .filter((entry) => entry.nth !== undefined && entry.nth !== plannedNth && skyScore(entry) <= 2 && (entry.precipChance ?? 0) < 30)
    .sort((a, b) => Date.parse(a.atUtc) - Date.parse(b.atUtc));
  // Unknown air is not warm air: only a known temperature above freezing is offered.
  const better = clearer.find((entry) => typeof entry.temperatureF === "number" && entry.temperatureF > RIDE_WINDOW_ICE_AIR_F);
  if (better === undefined) {
    const when = phase === "sunrise" ? "mornings" : "evenings";
    if (clearer.some((entry) => typeof entry.temperatureF === "number" && entry.temperatureF <= RIDE_WINDOW_ICE_AIR_F)) {
      return { text: `The clearer ${when} this week are below freezing.`, label: null, nth: null };
    }
    // Clearer days with no temperature are neither offered nor denied.
    if (clearer.length > 0) return null;
    return outlook.length >= 3 ? { text: "Nothing clearer in the forecast this week.", label: null, nth: null } : null;
  }
  const at = Date.parse(better.atUtc);
  const day = dayPrefix(at, nowMs, timeZone);
  const name = day === "" ? "today" : day === "Tomorrow: " ? "tomorrow" : longWeekday(at, timeZone);
  const warmth = typeof better.temperatureF === "number" ? `, ${Math.round(better.temperatureF)}°F` : "";
  const sentence = `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
  return { text: `${sentence} looks clearer: ${better.forecast}${warmth}.`, label: `Plan for ${name}'s ${phase}`, nth: better.nth! };
}

/**
 * The results' first line for a sunrise run: the sky at sunrise, and, when the
 * best overlook's ride starts before civil dawn, that it starts in the dark
 * (deer are out at dawn). `null` with nothing to say.
 */
export function sunriseLeadLine(sky: SunsetSky | null | undefined, rows: readonly FoodRunRow[], nowMs: number, timeZone?: string): string | null {
  const skyLine = sunsetSkyLine(sky, timeZone, "sunrise", nowMs);
  const best = rows.find((row) => row.open === true && row.dawnMs !== undefined);
  const leaves = best === undefined ? null : best.leaveAtMs ?? nowMs;
  const light = best?.dawnMs === undefined ? null : clock(new Date(best.dawnMs).toISOString(), timeZone);
  const dark = leaves !== null && best?.dawnMs !== undefined && light !== null && leaves < best.dawnMs
    ? `First light ${light}: the ride there starts in the dark, and deer are out at dawn.`
    : null;
  const line = [skyLine, dark].filter(Boolean).join(" ");
  return line === "" ? null : line;
}

function happyHourStatus(candidate: FoodRunPlace, arrivalMs: number, timeZone: string | undefined) {
  const from = candidate.fromUtc ? Date.parse(candidate.fromUtc) : Number.NaN;
  const until = candidate.untilUtc ? Date.parse(candidate.untilUtc) : Number.NaN;
  if (!Number.isFinite(until)) {
    // Most of the feed's happy hours come as a weekly schedule only: read it for the moment the rider gets there.
    const window = happyHourWindowAt(candidate.schedule, arrivalMs, timeZone);
    if (window === null) return { open: undefined, hours: candidate.schedule ?? "Times unknown" };
    if (window === "over") return { open: false, hours: "Over by the time you get there" };
    const end = windowClock(window.endMin);
    if (window.kind === "on") return { open: true, hours: `Happy hour till ${end}` };
    const start = windowClock(window.startMin);
    return { open: true, hours: `Happy hour ${start.slice(-2) === end.slice(-2) ? start.slice(0, -3) : start}–${end}` };
  }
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
 * then nearest to a half-hour ride. At most eight. A sunset overlook is "open"
 * when the rider can get there before its last sun.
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
    const sunRun = kind === "sunset" || kind === "sunrise";
    if (seen.has(key) || (!sunRun && (isChain(place) || isNotAStop(place.name)))) return [];
    seen.add(key);
    const mile = haversine(at, place.coordinate) / METERS_PER_MILE;
    if (mile < FOOD_RUN_MIN_MILES || mile > FOOD_RUN_MAX_MILES) return [];
    const arrival = nowMs + (mile * ROAD_FACTOR / RUN_MPH) * 3_600_000;
    let open: boolean | undefined;
    let hours: string;
    if (sunRun) {
      const phase: SunPhase = kind;
      const sunset = phase === "sunset" ? candidate.sunset : undefined;
      const sunrise = phase === "sunrise" ? candidate.sunrise : undefined;
      const facts = sunset ?? sunrise;
      if (facts === undefined) return [];
      const sunMs = sunset !== undefined ? Date.parse(sunset.lastSunUtc) : Date.parse(sunrise!.firstSunUtc);
      // Overlooks sit up mountain roads: a slower, longer ride than a run into town, and a missed sun is no do-over.
      const climb = nowMs + (mile * SUNSET_ROAD_FACTOR / SUNSET_MPH) * 3_600_000;
      const status = sunStatus(phase, sunMs, nowMs, climb, timeZone);
      if (status === null) return [];
      // Can make it first; then a mapper's word or a tower over the terrain's; a deep valley; a half-hour ride.
      const rank = (status.open ? 0 : 2) * 1000 + (facts.evidence === "terrain" ? 4 : 0) - Math.min(facts.valleyMeters, 300) / 30 + fit(mile);
      const dawnMs = sunrise?.dawnUtc === undefined ? Number.NaN : Date.parse(sunrise.dawnUtc);
      return [{
        place, mile, extra: null, arrival: climb, open: status.open, hours: status.hours, rank,
        reason: status.open ? `Faces the ${phase}, a good ride away` : `Faces the ${phase}, but too far for this one`,
        note: sunNote(phase, facts),
        doneMs: sunMs + (phase === "sunset" ? SUNSET_LINGER_MS : SUNRISE_LINGER_MS),
        ...(status.leaveAtMs === undefined ? {} : { leaveAtMs: status.leaveAtMs, arriveByMs: Math.floor((sunMs - SUNSET_SETTLE_MS) / 60_000) * 60_000 }),
        ...(Number.isFinite(dawnMs) ? { dawnMs } : {}),
      }];
    }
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
  // An overlook the rider cannot reach in time is worth a row only when none can be reached.
  const shown = (kind === "sunset" || kind === "sunrise") && rows.some((row) => row.open === true) ? rows.filter((row) => row.open === true) : rows;
  return shown.sort((a, b) => a.rank - b.rank).slice(0, MAX_ROWS).map((row): FoodRunRow => {
    const { rank, ...rest } = row;
    void rank;
    return rest;
  });
}

/**
 * When a happy hour is on, with half an hour to spare, for a rider walking in
 * at `arriveMs` (already started, or starting within that half hour): its end
 * in the rider's words; `null` when it is not, or its times are unknown.
 */
function happyHourTill(candidate: FoodRunPlace, arriveMs: number, timeZone: string | undefined): string | null {
  const until = candidate.untilUtc ? Date.parse(candidate.untilUtc) : Number.NaN;
  if (Number.isFinite(until)) {
    const from = candidate.fromUtc ? Date.parse(candidate.fromUtc) : Number.NaN;
    if (arriveMs + AFTER_SUNSET_MIN_LEFT_MS > until || (Number.isFinite(from) && from > arriveMs + AFTER_SUNSET_MIN_LEFT_MS)) return null;
    return clock(candidate.untilUtc!, timeZone) ?? "";
  }
  const window = happyHourWindowAt(candidate.schedule, arriveMs, timeZone);
  if (window === null || window === "over") return null;
  const spare = AFTER_SUNSET_MIN_LEFT_MS / 60_000;
  if (window.startMin > window.nowMin + spare || window.nowMin + spare > window.endMin) return null;
  return windowClock(window.endMin);
}

/**
 * Golden hour, then happy hour: for each overlook the rider can make tonight,
 * the nearest local happy hour within 15 mi of it that is still on, with half
 * an hour left, when the rider gets there after the afterglow. Only tonight's:
 * the feed's happy hours are today's. Rows without one are left as they are.
 */
export function afterSunset(rows: readonly FoodRunRow[], happyHours: readonly FoodRunPlace[], nowMs: number, timeZone?: string): FoodRunRow[] {
  const today = localDay(nowMs, timeZone);
  return rows.map((row) => {
    if (row.open !== true || row.doneMs === undefined || localDay(row.doneMs, timeZone) !== today) return row;
    const done = row.doneMs;
    let best: { readonly place: PlaceMatch; readonly name: string; readonly miles: number; readonly till: string } | null = null;
    for (const candidate of happyHours) {
      const { place } = candidate;
      if (isChain(place) || isNotAStop(place.name)) continue;
      const miles = haversine(row.place.coordinate, place.coordinate) / METERS_PER_MILE;
      if (miles > AFTER_SUNSET_MAX_MILES) continue;
      const arrive = done + (miles * ROAD_FACTOR / RUN_MPH) * 3_600_000;
      const till = happyHourTill(candidate, arrive, timeZone);
      if (till !== null && (best === null || miles < best.miles)) best = { place, name: place.name, miles, till };
    }
    if (best === null) return row;
    const till = best.till;
    const distance = best.miles < 1 ? "next door" : `${Math.round(best.miles)} mi on`;
    return { ...row, thenPlace: best.place, then: `Then happy hour at ${best.name}, ${distance}${till ? `, till ${till}` : ""}` };
  });
}

/** The clock a place opened at for the stretch of hours holding `instant` ("6 am"); `null` past midnight or unknown. */
function openedAt(hours: PlaceMatch["hours"], instant: number): string | null {
  if (hours === undefined || openingAt(hours, instant)?.open !== true) return null;
  try {
    const parts = new Intl.DateTimeFormat("sv-SE", {
      timeZone: hours.zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(instant);
    const part = (name: string) => parts.find((entry) => entry.type === name)?.value;
    const local = `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
    const range = hours.ranges.find(([start, end]) => start <= local && local < end);
    if (range === undefined || range[0].slice(0, 10) !== local.slice(0, 10)) return null;
    const hour = Number(range[0].slice(11, 13));
    const minutes = range[0].endsWith(":00") ? "" : range[0].slice(-3);
    return `${hour % 12 || 12}${minutes} ${hour < 12 ? "am" : "pm"}`;
  } catch {
    return null;
  }
}

/**
 * Sunrise, then breakfast: for each overlook the rider can make, the nearest
 * local diner within 15 mi of it that is open when the rider rolls in after
 * the light has come up the valley. Hours unknown is not open. Rows without
 * one are left as they are.
 */
export function afterSunrise(rows: readonly FoodRunRow[], diners: readonly FoodRunPlace[]): FoodRunRow[] {
  return rows.map((row) => {
    if (row.open !== true || row.doneMs === undefined) return row;
    const done = row.doneMs;
    let best: { readonly place: PlaceMatch; readonly name: string; readonly miles: number; readonly since: string | null } | null = null;
    for (const { place } of diners) {
      if (isChain(place) || isNotAStop(place.name)) continue;
      const miles = haversine(row.place.coordinate, place.coordinate) / METERS_PER_MILE;
      if (miles > AFTER_SUNRISE_MAX_MILES || (best !== null && miles >= best.miles)) continue;
      const arrive = done + (miles * ROAD_FACTOR / RUN_MPH) * 3_600_000;
      if (openingAt(place.hours, arrive)?.open !== true) continue;
      best = { place, name: place.name, miles, since: openedAt(place.hours, arrive) };
    }
    if (best === null) return row;
    const distance = best.miles < 1 ? "next door" : `${Math.round(best.miles)} mi on`;
    return { ...row, thenPlace: best.place, then: `Then breakfast at ${best.name}, ${distance}${best.since ? `, open from ${best.since}` : ""}` };
  });
}

/** Shared with the dark-sky run's words. */
export { clock as runClock, dayPrefix as runDayPrefix, longWeekday as runLongWeekday, fit as runFit };
