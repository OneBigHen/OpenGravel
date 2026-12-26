/**
 * "Two hours, some gravel, stop for coffee, back by five": a rider's own words
 * turned into the choices the home's question already has (#534). Plain rules,
 * on the phone, with no signal needed. What it does not understand it leaves
 * alone, and it never names a place or a road.
 */

import { nextClockTime } from "@/application/planner/home-by";
import { RIDE_HOURS, type RoadTaste } from "@/application/planner/ride-set";

export interface SaidRide {
  /** One of the lengths on the list, the nearest to what was said. */
  readonly minutes?: number;
  readonly taste?: RoadTaste;
  /** An instant, or "now". */
  readonly leaveAt?: string;
  /** An instant, or "dark" for the sunset. */
  readonly backBy?: string;
  /** The first kind of stop that was asked for, in the words the place search knows. */
  readonly stop?: SaidStop;
  /** "Shorter", "longer": a step along the lengths on the list, from the ride there is. */
  readonly length?: "shorter" | "longer";
  /** "Less gravel": a step down from the kind of road there is. */
  readonly gravel?: "less";
}

export interface SaidStop { readonly label: string; readonly words: string; readonly icon: "coffee" | "gas" | "food" | "view" }

const NUMBERS: Readonly<Record<string, number>> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, couple: 2,
};
const NUMBER = `(?:\\d+(?:\\.\\d+)?|${Object.keys(NUMBERS).join("|")})`;
/** The hour of a clock: whole, and never "a" or "an", so "back by afternoon" is no time at all. */
const HOUR = `(?:\\d{1,2}(?!\\d)|(?:${Object.keys(NUMBERS).filter((word) => !["a", "an", "couple"].includes(word)).join("|")})\\b)`;
const numberOf = (word: string): number => NUMBERS[word] ?? Number(word);

const STOPS: readonly (readonly [RegExp, SaidStop])[] = [
  [/\b(?:coffees?|cafe|espresso)\b/, { label: "coffee", words: "coffee", icon: "coffee" }],
  [/\b(?:gas|fuel|petrol|fill up)\b/, { label: "gas", words: "gas", icon: "gas" }],
  [/\b(?:food|lunch|breakfast|dinner|bite|eat|restaurant|diner|burgers?|bbq|pizza)\b/, { label: "food", words: "food", icon: "food" }],
  [/\b(?:overlooks?|views?|viewpoints?|scenic stops?)\b/, { label: "overlook", words: "overlooks", icon: "view" }],
];

/** Said of the ride there is: "an hour longer", "too long", "not so far". */
const LONGER = new RegExp(`\\b(?:(?:an?|one|half an?|${NUMBER}) (?:hours?|hrs?|minutes?|mins?) (?:longer|more)|(?:make it |a (?:bit|little) |much )?(?:longer|farther|further)|too short|not long enough)\\b`);
const SHORTER = new RegExp(`\\b(?:(?:an?|one|half an?|${NUMBER}) (?:hours?|hrs?|minutes?|mins?) (?:shorter|less)|(?:make it |a (?:bit|little) |much )?(?:shorter|quicker)|too (?:long|far)|not (?:so|as|that) (?:long|far))\\b`);
const LESS_GRAVEL = /\b(?:less|not (?:so|as|that) much|too much|fewer) (?:gravel|dirt|unpaved)\b/;

const TASTES: readonly (readonly [RegExp, RoadTaste])[] = [
  // What the rider does not want is read first: "no gravel" is not a wish for gravel.
  [/\b(?:no|without|avoid|skip(?: the)?|zero) (?:any )?(?:gravel|dirt|unpaved)\b|\b(?:all|only|just|stay on) (?:pavement|paved|tarmac)\b|\bpaved (?:roads? )?only\b/, "curvy"],
  [/\b(?:some|a (?:little|bit|taste) of|a (?:little|bit)|bit of|little|mix(?:ed)?(?: of)?|maybe|light) (?:the )?(?:gravel|dirt)\b|\bmixed\b/, "mixed"],
  [/\b(?:most(?:ly)?|all|lots? of|max(?:imum)?|as much|more|tons of|only) (?:the )?(?:gravel|dirt|unpaved)\b|\b(?:off[- ]?road|dirt|gravel) (?:ride|loop|roads?|day)\b/, "dirt"],
  [/\b(?:gravel|dirt)\b/, "mixed"],
  [/\b(?:twist(?:y|ies|ier)|curv(?:y|es|ier)|bends?|corners|paved|pavement|tarmac)\b/, "curvy"],
];

/** "5", "5:30", "17:30", "half past five": the next time the clock says so after `fromMs`. */
function clockIn(said: string, fromMs: number): string | null {
  const words = said.replace(/^(?:around|about|like|maybe|roughly) /, "");
  if (/^noon\b|^midday\b/.test(words)) return nextClockTime("12:00", fromMs);
  const half = new RegExp(`^half past (${HOUR})`).exec(words);
  const match = half ?? new RegExp(`^(${HOUR})(?:[: ](\\d{2}|thirty|fifteen|forty five))?\\s*(am|pm|a\\.m\\.?|p\\.m\\.?|o'?clock|in the morning|in the afternoon|in the evening|tonight)?`).exec(words);
  if (match === null) return null;
  const hour = numberOf(match[1]!);
  if (!Number.isInteger(hour) || hour > 23) return null;
  const past = match[2];
  const minutes = half !== null ? 30 : past === undefined ? 0 : ({ thirty: 30, fifteen: 15, "forty five": 45 } as Record<string, number>)[past] ?? Number(past);
  const part = half === null ? match[3] ?? "" : "";
  const at = (hours: number): string | null => nextClockTime(`${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`, fromMs);
  if (hour === 0 || hour > 12) return at(hour);
  if (/^p|afternoon|evening|tonight/.test(part)) return at(hour === 12 ? 12 : hour + 12);
  if (/^a|morning/.test(part)) return at(hour === 12 ? 0 : hour);
  // Said bare it is whichever comes first, morning or afternoon.
  const [early, late] = [at(hour === 12 ? 0 : hour), at(hour === 12 ? 12 : hour + 12)];
  return early === null || (late !== null && Date.parse(late) < Date.parse(early)) ? late : early;
}

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** When the ride leaves: "leave at nine", "tomorrow morning", "saturday at 10". */
function leaveIn(text: string, nowMs: number): string | null {
  const day = /\btomorrow\b/.test(text) ? 1 : (() => {
    const named = DAYS.findIndex((name) => new RegExp(`\\b${name}\\b`).test(text));
    return named < 0 ? 0 : ((named - new Date(nowMs).getDay() + 7) % 7) || 7;
  })();
  const morning = new Date(nowMs);
  morning.setDate(morning.getDate() + day);
  morning.setHours(day === 0 ? morning.getHours() : 5, day === 0 ? morning.getMinutes() : 0, 0, 0);
  const at = new RegExp(`\\b(?:leav(?:e|ing)|start(?:ing)?|go(?:ing)?|head(?:ing)? out|set(?:ting)? off|roll(?:ing)? out|(?:tomorrow|${DAYS.join("|")})(?: morning| afternoon)?)(?: \\w+day| tomorrow)?(?: morning)? (?:at|around|about) (.+)`).exec(text);
  const clock = at === null ? null : clockIn(at[1]!, morning.getTime());
  if (clock !== null) return clock;
  if (day === 0) return null;
  morning.setHours(/\bafternoon\b/.test(text) ? 13 : 9);
  return morning.toISOString();
}

function minutesIn(text: string): number | null {
  if (/\b(?:all day|whole day|full day)\b/.test(text)) return 300;
  if (/\bhalf (?:a )?day\b/.test(text)) return 180;
  if (/\bhalf (?:an? )?hour\b/.test(text) && !/\band (?:a )?half\b/.test(text)) return 30;
  const hours = new RegExp(`\\b(${NUMBER})(?: of)?(?: and (?:a )?half| 1/2)?[ -]*(?:h|hrs?|hours?)(?: and (?:a )?half)?\\b`).exec(text);
  const minutes = new RegExp(`\\b(${NUMBER}|thirty|forty five|ninety)[ -]*(?:mins?|minutes?)\\b(?! (?:stop|break|spare))`).exec(text);
  const tens: Readonly<Record<string, number>> = { thirty: 30, "forty five": 45, ninety: 90 };
  if (hours !== null) return numberOf(hours[1]!) * 60 + (/half|1\/2/.test(hours[0]) ? 30 : 0) + (minutes === null ? 0 : tens[minutes[1]!] ?? numberOf(minutes[1]!));
  return minutes === null ? null : tens[minutes[1]!] ?? numberOf(minutes[1]!);
}

/** What was understood; an empty object when nothing was. */
export function rideSaid(words: string, nowMs: number): SaidRide {
  const text = words.toLowerCase().replace(/[’]/g, "'").replace(/[,;!?]|\.(?!\d|m\b)/g, " ").replace(/\s+/g, " ").trim();
  // "No coffee" and "skip the gas" are not stops.
  const wanted = text.replace(/\b(?:no|skip(?: the)?|without|don't need) (?:coffee|gas|fuel|food|lunch)\b/g, "");
  const back = /\b(?:back|home|done|return(?:ing)?|finish(?:ed)?)(?: home| here)? (?:by|before|at|around|for) (.+)/.exec(text);
  // Without that clock time, so "back by 5" is not five of anything; what is said after it still counts.
  const asked = back === null ? text : `${text.slice(0, back.index)}| ${text.slice(back.index + back[0].length - back[1]!.replace(/^\S+/, "").length)}`;
  const leaveAt = leaveIn(asked, nowMs) ?? (/\b(?:right now|leave now|leaving now)\b/.test(text) ? "now" : null);
  const from = leaveAt === null || leaveAt === "now" ? nowMs : Date.parse(leaveAt);
  const backBy = back === null ? null : /^(?:dark|sunset|sundown|the sun|it'?s dark|it gets dark|nightfall)/.test(back[1]!) ? "dark" : clockIn(back[1]!, from);
  const step = SHORTER.test(asked) ? "shorter" as const : LONGER.test(asked) ? "longer" as const : undefined;
  // "An hour longer" is not an hour's ride.
  const length = minutesIn(asked.replace(LONGER, " ").replace(SHORTER, " "));
  const less = LESS_GRAVEL.test(text);
  const taste = less ? undefined : TASTES.find(([says]) => says.test(text))?.[1];
  const stop = STOPS.find(([says]) => says.test(wanted))?.[1];
  return {
    ...(length === null || !(length > 0) ? {} : { minutes: RIDE_HOURS.reduce<number>((best, each) => (Math.abs(each - length) < Math.abs(best - length) ? each : best), RIDE_HOURS[0]) }),
    ...(step === undefined || length !== null ? {} : { length: step }), ...(less ? { gravel: "less" as const } : {}),
    ...(taste === undefined ? {} : { taste }), ...(leaveAt === null ? {} : { leaveAt }),
    ...(backBy === null ? {} : { backBy }), ...(stop === undefined ? {} : { stop }),
  };
}
