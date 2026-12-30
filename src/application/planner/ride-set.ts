/**
 * Words for a set of rides shown side by side (the "next" home, `src/ui/next`).
 *
 * Each ride gets a name a rider can tell apart from its neighbours and one plain
 * reason it is in the set. Both are read from the measured answer: a road the
 * route really follows, the way it really heads. A reason is a comparison, so it
 * is only said when every ride in the set measured that trait.
 */

import { routeChoiceWords } from "@/application/planner/route-choice-words";
import { bearingDegrees, loopCentroid } from "@/application/planner/loop-heading";
import type { RouteCardVm } from "@/application/planner/planner-view-model";
import type { Coordinate, RideDocument } from "@/domain/ride/types";
import type { RouteInstruction } from "@/domain/route/types";

export type RoadTaste = "curvy" | "mixed" | "dirt";

/** The three kinds of road a rider asks for, as the planner's own settings. */
export const ROAD_TASTES: Readonly<Record<RoadTaste, {
  readonly label: string;
  readonly note: string;
  readonly roadCharacter: RideDocument["intent"]["roadCharacter"];
  readonly surface: RideDocument["intent"]["surface"]["preference"];
}>> = {
  curvy: { label: "Twisty pavement", note: "Bends first, gravel kept low", roadCharacter: "curvy", surface: "mostly-pavement" },
  mixed: { label: "Some gravel", note: "Mostly paved, a taste of dirt", roadCharacter: "balanced", surface: "mixed" },
  dirt: { label: "Most dirt", note: "As much gravel as the time allows", roadCharacter: "balanced", surface: "dirt-preferred" },
};

export const RIDE_HOURS = [60, 120, 180, 300] as const;

export function tasteOf(intent: RideDocument["intent"]): RoadTaste {
  if (intent.surface.preference === "dirt-preferred") return "dirt";
  return intent.surface.preference === "mixed" ? "mixed" : "curvy";
}

export interface RideSetEntry {
  readonly card: RouteCardVm;
  readonly line: readonly Coordinate[];
  readonly instructions?: readonly RouteInstruction[] | undefined;
}

export interface RideSetWords {
  readonly name: string;
  /** "Via River Rd", when the name is the place the ride goes to. */
  readonly via: string | null;
  readonly reason: string;
  /** The one thing that sets this ride apart, short enough for its card: "Most bends", "12 mi bends". */
  readonly trait: string;
}

/** Half the towns in the country have one, so it says nothing about where a ride goes. */
const COMMON_STREET = /^((north|south|east|west|[nsew]\.?) )?(main|church|mill|market|broad|front|center|centre|high|park|state|water|school)( (street|road|avenue|st|rd|ave))?$/i;
/** How far down a ride's longest roads a telling name is looked for. */
const NAMING_ROADS = 4;

/** The name a ride is saved and shared under: "New Hope via River Rd". */
export function fullName(words: RideSetWords | undefined): string {
  return words === undefined ? "" : words.via === null ? words.name : `${words.name} ${words.via.replace(/^V/, "v")}`;
}

const COMPASS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"] as const;

/** Which way a loop goes from its start, or `null` when the line does not say. */
export function headsToward(line: readonly Coordinate[]): string | null {
  const from = line[0];
  const middle = loopCentroid(line);
  if (from === undefined || middle === null || line.length < 3) return null;
  return COMPASS[Math.round(bearingDegrees(from, middle) / 45) % 8] ?? null;
}

/** Named country roads by how far the ride follows them, longest first. Route numbers and ramps are not names. */
export function namedRoads(instructions: readonly RouteInstruction[] | undefined): readonly string[] {
  const meters = new Map<string, number>();
  for (const step of instructions ?? []) {
    const name = (step.roadName ?? "").replace(/\s*\(.*?\)/g, "").split(/[;,]/)[0]?.trim() ?? "";
    if (name === "" || /\d|^(ramp|exit)\b|\bramp( [a-z])?$/i.test(name) || !(step.distanceMeters > 0)) continue;
    meters.set(name, (meters.get(name) ?? 0) + step.distanceMeters);
  }
  return [...meters].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}

const SHORT_WORD: Readonly<Record<string, string>> = {
  road: "Rd", street: "St", avenue: "Ave", drive: "Dr", lane: "Ln", highway: "Hwy", boulevard: "Blvd", parkway: "Pkwy", turnpike: "Tpke",
};

/** The name as a road sign writes it. Only the last word is shortened: "West Chester Pike" starts with a town. */
export function shortRoad(name: string): string {
  return name.replace(/\b(Road|Street|Avenue|Drive|Lane|Highway|Boulevard|Parkway|Turnpike)$/i, (word) => SHORT_WORD[word.toLowerCase()] ?? word);
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const REASONS: Readonly<Record<string, string>> = {
  Twistiest: "most bends",
  Quickest: "home soonest",
  "Most dirt": "most gravel",
  "Fewest busy roads": "quietest roads",
};

/**
 * `title` is the ride's own name (a Library ride, a saved one); it leads the set and is never swapped for a road.
 * `asked` is a road the rider put in the ride: every ride has it, so each is named after it and the road that is its own.
 * `to` is the place a one-way trip ends at: it names every way there, and the road is what tells them apart.
 */
export function rideSetWords(rides: readonly RideSetEntry[], loop: boolean, title: string | null = null, asked: string | null = null, to: string | null = null): readonly RideSetWords[] {
  const words = routeChoiceWords(rides.map((ride) => ride.card));
  const roads = rides.map((ride) => namedRoads(ride.instructions).filter((name) => asked === null || shortRoad(name) !== shortRoad(asked)));
  const used = new Set<string>();
  return rides.map((ride, index) => {
    const beside = new Set(roads.flatMap((names, other) => (other === index ? [] : names.slice(0, 3))));
    const heading = loop ? headsToward(ride.line) : null;
    const own = roads[index] ?? [];
    const fallback = heading === null ? (loop ? `Loop ${index + 1}` : rides.length === 1 ? "Your route" : `Way ${index + 1}`) : `${capital(heading)} loop`;
    const telling = own.slice(0, NAMING_ROADS).filter((name) => !COMMON_STREET.test(name));
    const road = telling.find((name) => !beside.has(name) && !used.has(name)) ?? own.find((name) => !beside.has(name) && !used.has(name)) ?? own.find((name) => !used.has(name));
    const named = index === 0 ? title?.trim() || null : null;
    const name = named !== null ? named : asked !== null ? [asked, ...(road === undefined ? [] : [road])].map(shortRoad).join(" and ") : road === undefined ? fallback : loop ? `${shortRoad(road)} loop` : `Via ${shortRoad(road)}`;
    if (road !== undefined && named === null) used.add(road);
    const place = named === null && !loop && asked === null ? placeName(to) : null;
    const word = REASONS[words[ride.card.routeId] ?? ""];
    const bends = ride.card.measurements?.curvyMi ?? null;
    const parts = [
      heading === null ? null : `Heads ${heading}`,
      word ?? (bends !== null && bends > 0 ? `${bends} mi of bends` : null),
    ].filter((part): part is string => part !== null);
    return { name: place ?? name, via: place === null || road === undefined ? null : name, reason: capital(parts.join(" · ")), trait: capital(word ?? (bends !== null && bends > 0 ? `${bends} mi bends` : heading ?? "")) };
  });
}

/** "New Hope" of "New Hope, PA"; nothing for a bare pin, whose numbers name no place. */
function placeName(label: string | null): string | null {
  const name = label?.split(",")[0]?.trim() ?? "";
  return name === "" || /^-?\d+\.\d+/.test(name) ? null : name;
}

/** A loop by its first stop: "Via Baptistown", "Near Stockton", "Via Sandy Ridge Rd". The town, the state and a house number only fill the space. */
export function viaWords(label: string): string {
  const name = placeName(label) ?? label;
  if (name.startsWith("Near ")) return name;
  const road = shortRoad(name);
  return `Via ${road === name ? name : road.replace(/^\d+[A-Za-z]? /, "")}`;
}

/** Whole minutes a ride leaving now gets home after sunset; `null` when it is home in the light or unknown. */
export function minutesAfterDark(sunsetIso: string | null, nowMs: number, seconds: number | undefined): number | null {
  const sunset = sunsetIso === null ? Number.NaN : Date.parse(sunsetIso);
  if (seconds === undefined || !Number.isFinite(sunset) || !Number.isFinite(seconds)) return null;
  const late = Math.round((nowMs + seconds * 1000 - sunset) / 60_000);
  return late > 0 ? late : null;
}

/**
 * Which rides the cards show and in what order. Until the rider picks one, the
 * recommended ride leads. After that the cards hold still: a late answer joins
 * at the end instead of moving the card under a thumb.
 */
export function rideOrder<T extends string>(input: {
  readonly before: readonly T[];
  readonly offered: readonly T[];
  readonly chosen: T | null;
  readonly picked: boolean;
  readonly most: number;
}): readonly T[] {
  const { before, offered, chosen, picked, most } = input;
  const lead = picked ? before.filter((id) => offered.includes(id)) : chosen === null ? [] : [chosen];
  const order = [...new Set([...lead, ...offered])].slice(0, most);
  if (chosen === null || order.includes(chosen) || !offered.includes(chosen)) return order;
  return [...order.slice(0, most - 1), chosen];
}
