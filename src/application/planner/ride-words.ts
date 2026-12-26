/**
 * The ride question, said in a sentence: "three hours of twisty roads, leave at
 * nine, back by sunset". Parsed on the phone, with no network and no model, into
 * the same choices the question's buttons make (#534, phase 1). Words it cannot
 * place are left alone; the rider still sees every choice and taps Show rides.
 *
 * It only fills in what the rider asked for. Roads, closures and surfaces are
 * still the planner's and the map data's to decide.
 */
import { DEFAULT_RESERVE_MINUTES, type HomeBy } from "@/application/planner/home-by";
import { clockWords, dayWords } from "@/application/planner/leave-time";
import { RIDE_HOURS, ROAD_TASTES, type RoadTaste } from "@/application/planner/ride-set";

export interface RideWords {
  /** One of the ride lengths on the question, nearest to what was said. */
  readonly minutes?: number;
  readonly taste?: RoadTaste;
  /** When to leave; `null` for now. Absent when nothing was said about leaving. */
  readonly leaveAt?: string | null;
  /** When to be back. Absent when nothing was said about it. */
  readonly homeBy?: HomeBy;
  /** What was understood, in the question's own words, for the rider to check. */
  readonly understood: readonly string[];
}

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, twenty: 20, thirty: 30, forty: 40, "forty-five": 45, fifty: 50, ninety: 90, couple: 2, few: 3,
};
const NUMBER = String.raw`(\d+(?:\.\d+)?|${Object.keys(NUMBER_WORDS).sort((a, b) => b.length - a.length).join("|")})`;
/** An hour on a clock face, as said: never "a" or "a couple". */
const HOUR = String.raw`(\d{1,2}|${["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"].join("|")})`;
const MINUTE_MS = 60_000;
/** A leave time sooner than this after now reads as a slip, so the later one is meant. */
const SOON_MS = 5 * MINUTE_MS;

function numberOf(word: string): number {
  return NUMBER_WORDS[word] ?? Number(word);
}

/** "a couple of hours", "2.5 hrs", "an hour and a half", "90 minutes", "half an hour". */
function minutesSaid(text: string): number | null {
  if (/\bhalf (?:an )?hour\b/.test(text)) return 30;
  if (/\ball day\b/.test(text)) return RIDE_HOURS.at(-1)!;
  if (/\b(?:all|the whole) (?:morning|afternoon)\b/.test(text)) return 180;
  const hours = new RegExp(String.raw`\b${NUMBER}(?: of)?(?: and a half| and half)? ?(?:hours?|hrs?|h)\b(?: and a half)?`).exec(text);
  // "in 2 hours" says when to leave, not how long to ride.
  if (hours !== null && !/\bin $/.test(text.slice(0, hours.index))) {
    const half = /and (?:a )?half/.test(hours[0]) ? 0.5 : 0;
    return Math.round((numberOf(hours[1]!) + half) * 60);
  }
  const minutes = new RegExp(String.raw`\b${NUMBER} ?(?:minutes?|mins?|m)\b`).exec(text);
  // "in 30 minutes" says when to leave, not how long to ride.
  if (minutes !== null && !/\bin $/.test(text.slice(0, minutes.index))) return numberOf(minutes[1]!);
  return null;
}

/** The ride length on the question nearest to the one said; a tie goes to the longer. */
function nearestLength(minutes: number): number {
  return RIDE_HOURS.reduce<number>((best, each) => (Math.abs(each - minutes) <= Math.abs(best - minutes) ? each : best), RIDE_HOURS[0]);
}

function tasteSaid(text: string): RoadTaste | null {
  const mixed = /\b(?:some|a bit of|a little|bit of|little|a taste of|light|mixed|mix of|easy) (?:gravel|dirt)\b|\bmixed\b/;
  // "Mostly paved with a bit of gravel" asks for some gravel, not none.
  if (mixed.test(text)) return "mixed";
  if (/\b(?:no|avoid|without|skip|not) (?:any )?(?:gravel|dirt)\b|\b(?:paved|pavement|tarmac|asphalt)(?: only)?\b|\bstay on (?:the )?road\b/.test(text)) {
    return "curvy";
  }
  if (/\b(?:gravel|dirt|off[- ]?road|unpaved|adventure|fire roads?|forest roads?)\b/.test(text)) return "dirt";
  if (/\b(?:twist(?:y|ies)?|curv(?:y|es)|bend(?:y|s)|sweepers?|canyons?|mountain roads?|fun roads?)\b/.test(text)) return "curvy";
  return null;
}

interface Clock { readonly hours: number; readonly minutes: number; readonly half: "am" | "pm" | null }

// Not "about 3 hours": a number followed by a length is not a clock time.
const CLOCK = String.raw`(noon|midday|midnight|${HOUR})(?::([0-5]\d))? ?(a\.?m\.?|p\.?m\.?|in the morning|in the afternoon|in the evening|tonight|o'?clock)?(?![.\d]| ?(?:hours?|hrs?|h\b|minutes?|mins?|m\b|of\b))`;

function clockOf(match: RegExpExecArray, at: number): Clock | null {
  const [word, minute, suffix] = [match[at]!, match[at + 2], match[at + 3]];
  if (word === "noon" || word === "midday") return { hours: 12, minutes: 0, half: "pm" };
  if (word === "midnight") return { hours: 0, minutes: 0, half: "am" };
  const hours = numberOf(word);
  if (!Number.isInteger(hours) || hours < 0 || hours > 23) return null;
  const half = suffix === undefined ? null : /^a|morning/.test(suffix) ? "am" : /^p|afternoon|evening|tonight/.test(suffix) ? "pm" : null;
  return { hours, minutes: minute === undefined ? 0 : Number(minute), half };
}

/** The first moment after `afterMs` (on `day` days later, when one is said) that the clock reads. */
function nextAt(clock: Clock, afterMs: number, day: number | null): number | null {
  const candidates: number[] = [];
  const hoursOf = clock.hours > 12 || clock.half === null
    ? clock.hours > 12 || clock.hours === 0 ? [clock.hours] : [clock.hours % 12, (clock.hours % 12) + 12]
    : [(clock.hours % 12) + (clock.half === "pm" ? 12 : 0)];
  for (const offset of day === null ? [0, 1] : [day]) {
    for (const hours of hoursOf) {
      const date = new Date(afterMs);
      date.setDate(date.getDate() + offset);
      date.setHours(hours, clock.minutes, 0, 0);
      // On "tomorrow" with no am or pm, a ride leaves in daylight: 7 means the morning.
      if (day !== null && clock.half === null && hours < 6) continue;
      if (date.getTime() > afterMs) candidates.push(date.getTime());
    }
  }
  return candidates.length === 0 ? null : Math.min(...candidates);
}

const PART_OF_DAY: Readonly<Record<string, number>> = { morning: 9, afternoon: 13, evening: 17 };

function dayOffset(text: string): number | null {
  if (/\btomorrow\b/.test(text)) return 1;
  if (/\b(?:today|tonight|this (?:morning|afternoon|evening))\b/.test(text)) return 0;
  return null;
}

/** When to leave: "now", "in 20 minutes", "at 9", "tomorrow morning", "leave at 7:30am". */
function leaveSaid(text: string, nowMs: number): string | null | undefined {
  if (/\b(?:leave|leaving|go|going|ride|riding|start|head out|heading out)(?: right)? now\b|\bright now\b|^ now\b/.test(text)) return null;
  const inMatch = new RegExp(String.raw`\bin ${NUMBER} ?(minutes?|mins?|hours?|hrs?)\b`).exec(text);
  if (inMatch !== null) {
    const amount = numberOf(inMatch[1]!) * (/^h/.test(inMatch[2]!) ? 60 : 1);
    return new Date(nowMs + amount * MINUTE_MS).toISOString();
  }
  const day = dayOffset(text);
  // A clock time that is not the time to be back.
  const withoutBack = text.replace(new RegExp(String.raw`\b(?:back|home|return|be back|get back)(?: by| at| before| for)? (?:${CLOCK}|sunset|dark|dinner)`, "g"), " ");
  const cue = new RegExp(String.raw`\b(?:leave|leaving|start|starting|go|going|head out|heading out|depart|ride|riding)?(?: (?:tomorrow|today))? (?:at|around|about|by) ${CLOCK}`).exec(withoutBack)
    ?? new RegExp(String.raw`\b(?:tomorrow|today)(?: at)? ${CLOCK}`).exec(withoutBack);
  if (cue !== null) {
    const clock = clockOf(cue, 1);
    const at = clock === null ? null : nextAt(clock, nowMs + SOON_MS, day);
    if (at !== null) return new Date(at).toISOString();
  }
  const part = /\b(?:tomorrow|this) (morning|afternoon|evening)\b|\bin the (morning|afternoon|evening)\b/.exec(withoutBack);
  if (part !== null) {
    const hour = PART_OF_DAY[part[1] ?? part[2]!]!;
    const at = nextAt({ hours: hour, minutes: 0, half: hour >= 12 ? "pm" : "am" }, nowMs + SOON_MS, day);
    if (at !== null) return new Date(at).toISOString();
  }
  if (day === 1) {
    const at = nextAt({ hours: 9, minutes: 0, half: "am" }, nowMs, 1);
    return at === null ? undefined : new Date(at).toISOString();
  }
  return undefined;
}

/** When to be back: "back by 5", "home by sunset", "back before dark". */
function backSaid(text: string, leaveMs: number, sunset: string | null): HomeBy | undefined {
  const base = { stopMinutes: 0, reserveMinutes: DEFAULT_RESERVE_MINUTES };
  if (/\b(?:back|home|return)(?: by| before| at)? (?:sunset|dark|dusk|nightfall)\b|\bbefore (?:sunset|dark)\b/.test(text)) {
    return sunset !== null && Date.parse(sunset) > leaveMs ? { ...base, at: sunset, dark: true } : undefined;
  }
  const match = new RegExp(String.raw`\b(?:back|home|return|be back|get back)(?: by| before| at| for)? ${CLOCK}`).exec(text);
  if (match === null) return undefined;
  const clock = clockOf(match, 1);
  // The time to be back is later than the leaving: the earliest such clock time after a short ride.
  const at = clock === null ? null : nextAt(clock, leaveMs + 30 * MINUTE_MS, null);
  return at === null ? undefined : { ...base, at: new Date(at).toISOString() };
}

/** Stops said along the way, which the question does not ask: told back so the rider can add them after. */
function stopsSaid(text: string): readonly string[] {
  const stops: string[] = [];
  if (/\b(?:coffee|espresso|caf[eé])\b/.test(text)) stops.push("coffee");
  if (/\b(?:lunch|food|eat|breakfast|dinner|diner)\b/.test(text)) stops.push("food");
  if (/\b(?:gas|fuel|petrol|fill up)\b/.test(text)) stops.push("gas");
  return stops;
}

/** Reads a sentence into the ride question's choices. `sunset` is today's (or the leaving day's), when known. */
export function readRideWords(said: string, nowMs: number, sunset: string | null = null): RideWords & { readonly stops: readonly string[] } {
  const text = ` ${said.toLowerCase().replace(/[,.!?;]+(?=\s|$)/g, " ").replace(/\s+/g, " ").trim()} `;
  const saidMinutes = minutesSaid(text);
  const minutes = saidMinutes === null ? undefined : nearestLength(saidMinutes);
  const taste = tasteSaid(text) ?? undefined;
  const leaveAt = leaveSaid(text, nowMs);
  const homeBy = backSaid(text, leaveAt == null ? nowMs : Date.parse(leaveAt), sunset);
  const words = {
    ...(minutes === undefined ? {} : { minutes }),
    ...(taste === undefined ? {} : { taste }),
    ...(leaveAt === undefined ? {} : { leaveAt }),
    ...(homeBy === undefined ? {} : { homeBy }),
  };
  return { ...words, understood: understoodOf(words, nowMs), stops: stopsSaid(text) };
}

/** The choices that were set, in the question's own words, for the rider to check. */
export function understoodOf(words: Omit<RideWords, "understood">, nowMs: number): string[] {
  const understood: string[] = [];
  if (words.minutes !== undefined) understood.push(`${words.minutes / 60} h`);
  if (words.taste !== undefined) understood.push(ROAD_TASTES[words.taste].label.toLowerCase());
  if (words.leaveAt === null) understood.push("leave now");
  else if (words.leaveAt !== undefined) understood.push(`leave ${dayWords(words.leaveAt, nowMs).toLowerCase()} ${clockWords(words.leaveAt)}`);
  if (words.homeBy !== undefined) understood.push(words.homeBy.dark === true ? `back by sunset, ${clockWords(words.homeBy.at)}` : `back by ${clockWords(words.homeBy.at)}`);
  return understood;
}

/** The sentence that tells the rider what was understood, or that nothing was. */
export function understoodWords(words: RideWords & { readonly stops: readonly string[] }): string {
  const stops = words.stops.length === 0 ? "" : ` Add the ${words.stops.join(" and ")} stop${words.stops.length === 1 ? "" : "s"} from Where to? once the rides show.`;
  if (words.understood.length === 0) return `I didn't catch a time or a kind of road. Pick them below.${stops}`;
  const [first, ...rest] = words.understood;
  const list = rest.length === 0 ? first! : `${[first, ...rest.slice(0, -1)].join(", ")} and ${rest.at(-1)}`;
  return `Got it: ${list}.${stops}`;
}
