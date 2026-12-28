/**
 * "Things worth riding to": which events and places earn a spot on a rider's
 * list, in what order, and the one true thing each card says about why.
 *
 * An events feed is mostly library story times, classes and church services, so
 * events are chosen by an allow-list: something not recognised is left out.
 * Every reason is built from what the source states; nothing is guessed.
 */

import type { NearbyPlace } from "@/application/places/types";
import type { Coordinate } from "@/domain/ride/types";
import {
  opportunityFromInterestingPlace,
  opportunityFromNearbyPlace,
  type RiderOpportunity,
} from "./rider-opportunities";
import type { InterestingPlace } from "./types";

export const THING_EVENT_LIMIT = 12;
export const THING_PLACE_LIMIT = 8;

const METERS_PER_MILE = 1609.344;
const HOUR_MS = 3_600_000;

export interface ThingTheme {
  readonly theme: string;
  readonly weight: number;
  readonly label: string;
}

const DRINK_VENUE = /\b(brew(?:ing|ery|eries|pub|works|house)?|tap ?room|tap ?house|beer garden|biergarten|beer hall|beer co(?:mpany)?|cider(?:works|y| house)|winery|vineyards?|distill(?:ery|ing|ers)|meadery)\b/i;

/** Made for riders: kept whatever else the listing says. */
const MOTO = /\b(motorcycles?|moto(?:rbikes?)?|bikers?|bike night|poker run|toy run|blessing of the bikes|harley(?:-davidson)?|dual[ -]sport)\b/i;
const CARS = /\b(car show|cruise[ -]?in|cruise night|cars? (?:and|&|n) coffee|hot rods?|classic cars?|auto show|swap meet)\b/i;

/** Not a ride: school-age, clinical, congregational, online or sit-and-learn. */
const NOT_A_RIDE = /\b(story ?times?|toddlers?|preschool|bab(?:y|ies)|kids?|kid's|children'?s?|teens?|tweens?|grades? [k0-9]|ages? \d+|seniors?|camps?|class(?:es)?|workshop|lecture|seminar|webinar|virtual|online|zoom|meeting|support group|yoga|meditation|sound (?:bath|healing)|tai chi|zumba|pickleball|book (?:club|discussion)|knit|stitch|sewing|chess|mah ?jongg|lego|homework|movie|matinee|film|screening|premiere|blood drive|worship|church service|christmas eve service|mass|torah|job fair|health fair|college|open hours|closed|closing|reservations?)\b/i;
const NOT_A_RIDE_VENUE = /\b(library|church|synagogue|elementary|middle school|high school)\b/i;

const THEMES: readonly (ThingTheme & { readonly title: RegExp })[] = [
  { theme: "show", weight: 2, label: "Big outdoor show", title: /\b(rodeo|air ?show|balloon festival|demolition derby|monster trucks?|tractor pull|renaissance fa(?:i)?re)\b/i },
  { theme: "foodtruck", weight: 2, label: "Food trucks", title: /\bfood[ -]?trucks?\b/i },
  { theme: "lights", weight: 1.9, label: "Holiday lights", title: /\b(light shows?|light displays?|(?:holiday|christmas|winter) lights|lights? (?:meander|spectacular|festival|trail|walk|stroll)|luminature|illumination|tree lighting|lantern festival)\b/i },
  { theme: "festival", weight: 1.7, label: "Festival", title: /\b(festival|fest|fair|faire|carnival|parade|oktoberfest|block party)\b/i },
  { theme: "market", weight: 1.5, label: "Market", title: /\b((?:farmers'?|flea|holiday|christmas|winter|night|makers'?|artisans?|vintage|pop[ -]?up|craft) (?:market|bazaar|show)|craft fair|bazaar|christkindl\w*)\b/i },
  { theme: "history", weight: 1.3, label: "Living history", title: /\b(re-?enactment|encampment|living history|candlelight tours?|historic (?:house )?tour|muster)\b/i },
  { theme: "outdoors", weight: 0.9, label: "Outdoors", title: /\b(first day hike|bonfire|stargazing|star party)\b/i },
];

function drinkPlace(text: string): string {
  return /winery|vineyard/i.test(text) ? "a winery" : /cider/i.test(text) ? "a cidery" : /distill/i.test(text) ? "a distillery" : "a brewery";
}

export function eventTheme(place: NearbyPlace): ThingTheme | null {
  const title = place.name;
  const venue = place.venue ?? "";
  if (place.motorcycleSpecific === true || MOTO.test(title) || MOTO.test((place.tags ?? []).join(" "))) {
    return { theme: "moto", weight: 3.2, label: "Motorcycle event" };
  }
  if (CARS.test(title)) return { theme: "cars", weight: 2.5, label: "Car show or meet" };
  if (NOT_A_RIDE.test(title) || NOT_A_RIDE_VENUE.test(venue)) return null;
  const named = THEMES.find((theme) => theme.title.test(title));
  // A brewery is a stop of its own, whatever is on there.
  if (DRINK_VENUE.test(venue) || DRINK_VENUE.test(title)) {
    const at = drinkPlace(`${venue} ${title}`);
    const label = /trivia|quizzo|quiz\b/i.test(title) ? `Trivia at ${at}`
      : /music|band|live|acoustic|jam|open mic/i.test(title) || place.category === "music" ? `Live music at ${at}`
        : named !== undefined ? `${named.label} at ${at}`
          : `At ${at}`;
    return { theme: "brewery", weight: Math.max(1.8, named?.weight ?? 0), label };
  }
  if (named !== undefined) return named;
  if (place.category === "market") return { theme: "market", weight: 1.4, label: "Market" };
  return null;
}

/** Nearest is not best: the sweet spot is far enough to be a ride. */
function rideDistance(meters: number): number {
  const miles = meters / METERS_PER_MILE;
  if (miles < 3) return 0.05;
  if (miles <= 12) return 0.3;
  if (miles <= 45) return 0.55;
  if (miles <= 75) return 0.25;
  return -0.2;
}

interface Scored {
  readonly item: RiderOpportunity;
  readonly score: number;
  readonly theme: string;
  readonly venue: string;
  /** Events only: enough to spot one happening listed several times. */
  readonly same?: { readonly day: string; readonly at: Coordinate; readonly words: ReadonlySet<string> };
}

const COMMON_WORDS = new Set("the and for with from annual day festival fest fair market farmers farm show parade tickets ticket live music holiday christmas winter lights light tour tours night weekend presented event new year years".split(" "));

/** The words that name this happening, not its kind or its town. */
function ownWords(name: string, city: string): ReadonlySet<string> {
  const town = new Set(city.toLowerCase().split(/[^a-z]+/));
  return new Set(name.toLowerCase().split(/[^a-z]+/).filter((word) => word.length > 2 && !COMMON_WORDS.has(word) && !town.has(word)));
}

/** Same day, same spot, and one title's own words are all in the other's. */
function sameHappening(left: Scored["same"], right: Scored["same"]): boolean {
  if (left === undefined || right === undefined || left.day !== right.day) return false;
  if (Math.abs(left.at.lat - right.at.lat) > 0.03 || Math.abs(left.at.lon - right.at.lon) > 0.04) return false;
  const [fewer, more] = left.words.size <= right.words.size ? [left.words, right.words] : [right.words, left.words];
  return fewer.size > 0 && [...fewer].every((word) => more.has(word));
}

/** Best first, but each repeat of a theme or a venue counts against the next. */
function varied(candidates: readonly Scored[], limit: number, perTheme: number): readonly RiderOpportunity[] {
  const remaining = [...candidates].sort((left, right) => right.score - left.score || left.item.id.localeCompare(right.item.id));
  const picked: RiderOpportunity[] = [];
  const themes = new Map<string, number>();
  const venues = new Map<string, number>();
  const names = new Set<string>();
  const happenings: Scored["same"][] = [];
  while (picked.length < limit) {
    let best = -1;
    let bestScore = Number.NEGATIVE_INFINITY;
    remaining.forEach((entry, index) => {
      const sameTheme = themes.get(entry.theme) ?? 0;
      if (sameTheme >= perTheme || names.has(entry.item.name.toLowerCase())) return;
      if (happenings.some((seen) => sameHappening(seen, entry.same))) return;
      const adjusted = entry.score - sameTheme * 0.45 - (venues.get(entry.venue) ?? 0) * 0.8;
      if (adjusted > bestScore) {
        best = index;
        bestScore = adjusted;
      }
    });
    if (best < 0) break;
    const [chosen] = remaining.splice(best, 1);
    if (chosen === undefined) break;
    picked.push({ ...chosen.item, score: Number(bestScore.toFixed(3)) });
    themes.set(chosen.theme, (themes.get(chosen.theme) ?? 0) + 1);
    venues.set(chosen.venue, (venues.get(chosen.venue) ?? 0) + 1);
    names.add(chosen.item.name.toLowerCase());
    happenings.push(chosen.same);
  }
  return picked;
}

export interface ThingsContext {
  readonly now: string;
  readonly center: Coordinate;
  /** The days asked about; absent means anything still to come. */
  readonly window?: { readonly from: string; readonly to: string } | null;
  readonly sourceLabel?: string;
}

const GONE = new Set(["cancelled", "postponed"]);
const NOTES: Readonly<Record<string, string>> = { sold_out: "Sold out", unconfirmed: "Not confirmed, check before you go" };

/** Still to come, and inside the days asked about. */
export function eventInWindow(place: Pick<NearbyPlace, "startUtc" | "endUtc">, context: Pick<ThingsContext, "now" | "window">): boolean {
  const start = Date.parse(place.startUtc ?? "");
  if (!Number.isFinite(start)) return false;
  const stated = Date.parse(place.endUtc ?? "");
  const end = Number.isFinite(stated) ? stated : start + 2 * HOUR_MS;
  const now = Date.parse(context.now);
  if (context.window == null) return end > now;
  return start < Date.parse(context.window.to) && end > Math.max(now, Date.parse(context.window.from));
}

export function rankThingEvents(places: readonly NearbyPlace[], context: ThingsContext): readonly RiderOpportunity[] {
  const candidates = places.flatMap((place): Scored[] => {
    if (place.kind !== "event" || GONE.has(place.eventStatus ?? "") || place.pick?.chore === true || !eventInWindow(place, context)) return [];
    const theme = eventTheme(place);
    if (theme === null) return [];
    const base = opportunityFromNearbyPlace(place, {
      now: context.now,
      center: context.center,
      routeAware: false,
      ...(context.sourceLabel === undefined ? {} : { placesSourceLabel: context.sourceLabel }),
    });
    const note = NOTES[place.eventStatus ?? ""] ?? null;
    const item: RiderOpportunity = {
      ...base,
      reason: place.free === true ? `${theme.label} · free` : theme.label,
      motorcycleSpecific: theme.theme === "moto",
      ...(place.free === true ? { free: true } : {}),
      ...(place.allDay === true ? { allDay: true } : {}),
      ...(place.approximatePin === true ? { approximatePin: true } : {}),
      ...(note === null ? {} : { note }),
    };
    // An exhibit that runs for weeks can be ridden to any time; tonight's cannot.
    const days = (Date.parse(place.endUtc ?? "") - Date.parse(place.startUtc ?? "")) / (24 * HOUR_MS);
    const score = theme.weight
      + rideDistance(base.distanceMeters ?? 0)
      + (place.imageUrl == null ? 0 : 0.15)
      + (place.free === true ? 0.1 : 0)
      // Settles near ties only: the provider's view of how good an outing it is.
      + (place.pick?.score ?? 0) * 0.1
      - (place.approximatePin === true ? 0.35 : 0)
      - (note === null ? 0 : 0.9)
      - (days > 10 ? 0.8 : 0);
    // Local calendar day, near enough on either side of daylight saving.
    const day = new Date(Date.parse(place.startUtc ?? "") - 5 * HOUR_MS).toISOString().slice(0, 10);
    const same = { day, at: place.coordinate, words: ownWords(place.name, place.city) };
    return [{ item, score, theme: theme.theme, venue: (place.venue || place.name).toLowerCase(), same }];
  });
  // Picked by worth, shown by the clock: a list that jumps Sunday, Saturday, Friday cannot be planned from.
  return [...varied(candidates, THING_EVENT_LIMIT, 4)].sort((left, right) =>
    Date.parse(left.startsAt ?? "") - Date.parse(right.startsAt ?? ""));
}

interface PlaceTheme {
  readonly theme: string;
  readonly weight: number;
  readonly label: string;
}

function placeTheme(place: InterestingPlace): PlaceTheme | null {
  const covered = /covered bridge/i.test(`${place.name} ${(place.facts.instanceOf ?? []).join(" ")}`);
  if (covered) return { theme: "covered-bridge", weight: 2.1, label: "Covered bridge" };
  switch (place.category) {
    case "viewpoint": return { theme: "viewpoint", weight: 1.7, label: "Overlook" };
    case "waterfall": return { theme: "waterfall", weight: 1.6, label: "Waterfall" };
    case "quirky": return { theme: "quirky", weight: 1.2, label: "Roadside curiosity" };
    case "ruins": return { theme: "ruins", weight: 1.1, label: "Ruins" };
    case "museum": return { theme: "museum", weight: 1.1, label: "Museum" };
    case "scenic": return { theme: "scenic", weight: 1, label: "Scenic spot" };
    // An ordinary road bridge is only a destination when someone wrote about it.
    case "bridge": return place.wikidataId === null ? null : { theme: "bridge", weight: 0.7, label: "Notable bridge" };
    case "history": return { theme: "history", weight: 0.8, label: "Historic site" };
    case "architecture": return { theme: "architecture", weight: 0.7, label: "Notable building" };
    case "roadside": return { theme: "roadside", weight: 0.6, label: "Roadside stop" };
    case "nature": return { theme: "nature", weight: 0.5, label: "Park or preserve" };
    default: return null;
  }
}

/** "Covered bridge, built 1874, on the National Register": only stated facts. */
export function placeReason(place: InterestingPlace, label: string): string {
  const facts: string[] = [label];
  if (place.facts.builtYear !== undefined) facts.push(`built ${place.facts.builtYear}`);
  const heritage = (place.facts.heritage ?? []).join(" ");
  if (/national historic landmark/i.test(heritage)) facts.push("National Historic Landmark");
  else if (/national register/i.test(heritage)) facts.push("on the National Register");
  if (place.category === "viewpoint" && place.facts.elevationMeters !== undefined) {
    facts.push(`${Math.round(place.facts.elevationMeters * 3.28084).toLocaleString("en-US")} ft up`);
  }
  return facts.join(", ");
}

export function rankThingPlaces(
  places: readonly InterestingPlace[],
  context: ThingsContext,
  limit = THING_PLACE_LIMIT,
): readonly RiderOpportunity[] {
  const candidates = places.flatMap((place): Scored[] => {
    const theme = placeTheme(place);
    if (theme === null) return [];
    const base = opportunityFromInterestingPlace(place, { now: context.now, center: context.center, routeAware: false });
    const score = theme.weight
      + rideDistance(base.distanceMeters ?? 0)
      + (place.image === null ? 0 : 0.5)
      + (place.wikidataId === null ? 0 : 0.35)
      + (place.description === null ? 0 : 0.2)
      + (place.facts.heritage === undefined ? 0 : 0.2);
    return [{
      item: { ...base, reason: placeReason(place, theme.label) },
      score,
      theme: theme.theme,
      venue: place.id,
    }];
  });
  return varied(candidates, limit, 3);
}
