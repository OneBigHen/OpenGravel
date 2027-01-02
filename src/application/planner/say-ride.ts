/**
 * "Two hours, some gravel, stop for coffee, back by five": a rider's own words
 * turned into the choices the home's question already has (#534). Plain rules,
 * on the phone, with no signal needed. What it does not understand it leaves
 * alone. A place that is named is only ever words for the place search: the rider
 * picks the real one.
 */

import { estimatedRideMinutesForMiles } from "@/application/explore/ride-time-estimate";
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
  /** The kinds of stop that were asked for, in the order said. */
  readonly stops?: readonly SaidStop[];
  /** Somewhere to go, in the rider's words: the place search finds the real one. */
  readonly to?: string;
  /** "To Hawk Mountain, then Jim Thorpe": the places before `to`, in the order they are ridden. */
  readonly via?: readonly string[];
  /** "The long way to Lehighton": the ride there may take the extra time its good roads need. */
  readonly longWay?: true;
  /** "Skip the coffee": the kind of stop to take off, or "stop" for any, "all" for every one. */
  readonly drop?: string;
  readonly noTolls?: true;
  /** "Shorter", "longer": a step along the lengths on the list, from the ride there is. */
  readonly length?: "shorter" | "longer";
  /** "Less gravel": a step down from the kind of road there is. */
  readonly gravel?: "less";
}

export interface SaidStop {
  readonly label: string;
  /** What the place search is asked for. */
  readonly words: string;
  readonly icon: "coffee" | "gas" | "food" | "view";
  /** "Around halfway": the ones nearest the middle of the ride come first. */
  readonly halfway?: true;
  /** "In Kempton": looked for there, whether or not the ride goes by. */
  readonly near?: string;
}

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

/** A place name ends where the next thing said begins. */
const NAME_ENDS = /,|\b(?:and|then|with|for|via|by|before|after|but|please|leav(?:e|ing)|start(?:ing)?|stop(?:ping)?|back|home by|avoid(?:ing)?|without|no|on the way|along the way|halfway|tomorrow|today|tonight|this|(?:on )?(?:mon|tues|wednes|thurs|fri|satur|sun)day|at \d.*|the (?:curvy|twisty|scenic|long|fast(?:est)?|quick(?:est)?|dirt|gravel) way|in (?:\d|an? |the )|using|taking)\b/;
const GO_TO = /(?:\b(?:take (?:me|us)|bring (?:me|us)|get (?:me|us)|go|going|ride|riding|run|trip|head|heading|directions|navigate|route me)(?: (?:out|over|up|down))? |^)to (.+)/;
/** "The long way to Lehighton", "gravel to Bowmanstown": somewhere to go as well, unless what follows is a thing to do. */
const ROADS_TO = /\b(?:ways?|roads|route|gravel|dirt|twisties|curves|pavement) to (?!(?:ride|take|go|start|finish|end|explore|avoid|enjoy|try|look|spend|burn|kill|make|stop|eat|use|pass|cover|cruise)\b)(.+)/;
/** "Get me home the fun way" goes home; "get me home by five" is a ride that is back by then. */
const GO_HOME = /\b(?:take|get|bring|route|navigate) (?:me|us) (?:back )?home\b(?! (?:by|before|at|around|for)\b)/;
/** "Through Palmerton to Lehighton" is said the other way round: to Lehighton, via Palmerton. */
const THROUGH = /\b(?:(?:go|going|ride|riding|head|heading) )?(?:through|via|by way of) ([a-z][a-z' ]*?) to (?=[a-z])(.+)/;
/** "To somewhere nice", "to the start", "to get gas": no place the search could know. */
const NO_NAME = /^(?:some(?:where|place)?|any(?:where)?|a|an|be|do|get|see|find|the (?:start|end|finish)|where|my)\b/;
const nameIn = (said: string): string | null => {
  const name = said.split(NAME_ENDS)[0]!.replace(/^the /, "").trim();
  return name.length < 2 || NO_NAME.test(said.trim()) || /^(?:coffee|gas|fuel|food|lunch|breakfast|dinner|eat|home)$/.test(name) ? null : name;
};
const titled = (name: string): string => name.replace(/(^|[ -])([a-z])/g, (_, gap: string, letter: string) => gap + letter.toUpperCase());

/** What joins one place to the next: "then", "and", a comma, "via". */
const JOINS = /((?:\s*(?:,|\b(?:and|then|after that|finally|lastly|via|by way of)\b))+)\s*/;
/** "Then on to", "and finish at". */
const ONWARD = /^(?:(?:go|going|head|heading|ride|riding|continue|carry|on|over|up|down|out|finish|finishing|end|ending) )*(to|at|in) /;
/** Said after a place, and no place: a wish, an order, a time. */
const NO_PLACE = new RegExp(`^(?:${NUMBER}|go|make|stop|get|grab|find|add|skip|avoid|don't|do|keep|come|be|it|i|i'm|we|you|have|take|use|see|show|some|more|less|most|mostly|back|home|return|leave|leaving|start|end|finish|stay|nice|easy|relaxed|gentle|fun|good|pretty|slow|fast|quick|scenic|only|just|all|lots|plenty|maybe|absolutely|definitely|really|please|preferably|ideally|sunset|sunrise|dark)\\b`);
/** A road is not somewhere to stop: "via Route 309". */
const A_ROAD = /^(?:(?:route|rte?|us|pa|sr|i|highway|hwy|interstate)[ -]?)?\d|\b(?:road|rd|street|pike|turnpike|highway|hwy|avenue|ave|lane|drive)$/;
const MAX_PLACES = 8;

/** The places said one after another, in riding order, and what else was said. */
function placesIn(first: string, after: string): { readonly names: readonly string[]; readonly rest: string } {
  const [lead = "", ...parts] = after.split(JOINS);
  const said = Array.from({ length: parts.length / 2 }, (_, index) => {
    const [join, words] = [parts[index * 2]!.trim(), parts[index * 2 + 1]!.trim()];
    const onward = ONWARD.exec(words);
    const told = (onward === null ? words : words.slice(onward[0].length)).replace(/^the /, "");
    const home = /^(?:back )?home$/.exec(told)?.[0];
    const name = home ?? nameIn(told);
    // "Then to Overlook Park" or "to 123 Main Street" says it is a place; "then lunch" and "then twisty roads" do not.
    const place = name !== null
      && (home !== undefined || onward?.[1] === "to" || (!A_ROAD.test(name) && !NO_PLACE.test(told) && ![...STOPS, ...TASTES].some(([says]) => says.test(name))));
    return { join, words, left: name === null ? "" : told.slice(name.length), name: !place ? null : home === undefined ? name : "home", via: /via|by way of/.test(join), joins: join !== "," || onward !== null };
  });
  // A comma alone joins nothing ("Hawk Mountain, nice and easy"); before an "and" or a "then" it does ("A, B and C").
  const taken = new Set<number>();
  for (let index = said.length - 1; index >= 0; index -= 1) {
    const { name, joins } = said[index]!;
    if (name !== null && (joins || taken.has(index + 1))) taken.add(index);
  }
  const names = [first];
  let passing = false;
  let rest = lead;
  said.forEach(({ join, words, left, name, via }, index) => {
    if (name === null || !taken.has(index) || names.length >= MAX_PLACES) { rest += ` ${join} ${words}`; return; }
    passing = via || (passing && !/then|after|lastly|finally/.test(join));
    if (passing) names.splice(names.length - 1, 0, name); else names.push(name);
    rest += ` , ${left}`;
  });
  return { names, rest };
}

const DROP = /\b(?:no|skip|drop|remove|cancel|lose|forget|without|don't need|take (?:off|out))(?: more)?(?: the| that| my| any| all)*(?: last| first)? (coffees?|cafe|gas|fuel|food|lunch|breakfast|dinner|overlooks?|views?|stops?)\b/;
const NO_TOLLS = /\b(?:no|avoid|avoiding|without|skip|stay off)(?: the| any| all)* (?:toll(?: ?roads?|s)?|turnpikes?|pike)\b/;

/** Each kind of stop once, in the order said, with where on the ride or in which town. */
function stopsIn(said: string): readonly SaidStop[] {
  const found = STOPS.flatMap(([says, stop]) => { const at = says.exec(said); return at === null ? [] : [{ stop, at: at.index, end: at.index + at[0].length }]; }).sort((a, b) => a.at - b.at);
  return found.map(({ stop, at, end }, index) => {
    const after = said.slice(end, found[index + 1]?.at);
    const before = said.slice(Math.max(found[index - 1]?.end ?? 0, at - 24), at);
    const place = /^(?: stop| break| shop| station| place)* (?:in|near|around|at) ([a-z].*)/.exec(after);
    const near = place === null || /^(?:noon|midday|mid|half|about|around|night|lunch|sunset|sunrise|dark)/.test(place[1]!) || /^(?:the|[a-z]+ (?:hours?|minutes?|miles?|o'?clock))\b/.test(place[1]!) || numberOf(place[1]!.split(" ")[0]!) >= 0 ? null : nameIn(place[1]!);
    if (near !== null) return { ...stop, words: `${stop.words} in ${titled(near)}`, near: titled(near) };
    return /\b(?:half ?way|midway|in the middle|half way)\b/.test(after) || /\b(?:half ?way|midway)[ ,a-z]*$/.test(before) && index === 0 ? { ...stop, halfway: true as const } : stop;
  });
}

/** Whether this place name says what kind of stop it is ("Main Street Coffee"). */
export function isStopKind(kind: string, name: string): boolean {
  const asked = STOPS.find(([says]) => says.test(kind));
  return asked !== undefined && asked[0].test(name.toLowerCase());
}

/** Said of the ride there is: "an hour longer", "too long", "not so far". */
const LONGER = new RegExp(`\\b(?:(?:an?|one|half an?|${NUMBER}) (?:hours?|hrs?|minutes?|mins?) (?:longer|more(?! \\w))|(?:make it |a (?:bit|little) |much )?(?:longer|farther|further)|too short|not long enough)\\b`);
const SHORTER = new RegExp(`\\b(?:(?:an?|one|half an?|${NUMBER}) (?:hours?|hrs?|minutes?|mins?) (?:shorter|less(?! \\w))|(?:make it |a (?:bit|little) |much )?(?:shorter|quicker)|too (?:long|far)|not (?:so|as|that) (?:long|far))\\b`);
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
  if (clock !== null) {
    // "Leave at nine", said at ten past nine or in the evening, is tomorrow morning and not tonight.
    const late = new Date(clock);
    const bare = !/^(?:around |about )?\S+(?: \S+)? ?(?:pm|p\.m|in the evening|tonight)|^(?:1[3-9]|2[0-3])\b/.test(at![1]!);
    if (bare && !/\btonight\b/.test(text) && late.getHours() >= 20 && late.getHours() < 24) late.setHours(late.getHours() + 12);
    return late.toISOString();
  }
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

/** "60 miles" is a length too, at the pace the app states. "20 miles of gravel" and "within 50 miles" are not the ride's length. */
function milesIn(text: string): number | null {
  const said = /(?<!\b(?:within|first|last|next|every) )\b(\d{2,3}|a hundred|one hundred|two hundred)[ -]*(?:mi|miles?|milers?)\b(?! (?:of|away|from|out|in|ahead|longer|shorter|more|less|off)\b)/.exec(text)?.[1];
  return said === undefined ? null : estimatedRideMinutesForMiles(/hundred/.test(said) ? (said.startsWith("two") ? 200 : 100) : Number(said));
}

const LONG_WAY = /\b(?:long|longer|scenic|pretty|fun) (?:way|route|road)\b/;

/** What was understood; an empty object when nothing was. */
export function rideSaid(words: string, nowMs: number): SaidRide {
  const whole = words.toLowerCase().replace(/[’]/g, "'").replace(/[,;!?]|\.(?!\d|m\b)/g, " , ").replace(/\s+/g, " ").trim()
    .replace(THROUGH, (said: string, by: string, rest: string) => { const name = nameIn(rest); return name === null || nameIn(by) !== by.trim() || A_ROAD.test(by) || /\broads?$/.test(by) || NO_PLACE.test(by) || [...STOPS, ...TASTES].some(([says]) => says.test(by)) ? said : `to ${name} via ${by}${rest.replace(/^the /, "").slice(name.length)}`; });
  const going = GO_TO.exec(whole) ?? ROADS_TO.exec(whole);
  const to = going === null ? null : nameIn(going[1]!);
  // A name is not a wish: "Coffee Run Road" asks for no coffee.
  const home = to === null ? GO_HOME.exec(whole) : null;
  const places = home !== null ? { names: ["home"], rest: whole.slice(home.index + home[0].length) } : to === null || going === null ? null : placesIn(to, going[1]!.replace(/^the /, "").slice(to.length));
  const clauses = places === null ? whole : `${whole.slice(0, (home ?? going)!.index)}${home === null ? /^(?:gravel|dirt|twisties|curves|pavement)/.exec(going![0])?.[0] ?? "" : ""}, ${places.rest}`.replace(/\s+/g, " ");
  // "No coffee" and "skip the gas" are not stops.
  const dropped = DROP.exec(clauses)?.[1];
  const wanted = clauses.replace(new RegExp(DROP, "g"), "");
  const noTolls = NO_TOLLS.test(clauses);
  const stops = stopsIn(wanted);
  // What a stop's town is called says nothing about the roads or the hours either.
  const text = stops.reduce((left, { near }) => (near === undefined ? left : left.replace(near.toLowerCase(), " ")), clauses).replace(/ ?, ?/g, " ").replace(/\s+/g, " ").trim();
  const back = /\b(?:back|home|done|return(?:ing)?|finish(?:ed)?)(?: home| here)? (?:by|before|at|around|for) (.+)/.exec(text);
  // Without that clock time, so "back by 5" is not five of anything; what is said after it still counts.
  const asked = back === null ? text : `${text.slice(0, back.index)}| ${text.slice(back.index + back[0].length - back[1]!.replace(/^\S+/, "").length)}`;
  const leaveAt = leaveIn(asked, nowMs) ?? (/\b(?:right now|leave now|leaving now)\b/.test(text) ? "now" : null);
  const from = leaveAt === null || leaveAt === "now" ? nowMs : Date.parse(leaveAt);
  const backBy = back === null ? null : /^(?:dark|sunset|sundown|the sun|it'?s dark|it gets dark|nightfall)/.test(back[1]!) ? "dark" : clockIn(back[1]!, from);
  const step = SHORTER.test(asked) ? "shorter" as const : LONGER.test(asked) ? "longer" as const : undefined;
  // "An hour longer" is not an hour's ride.
  const long = asked.replace(LONGER, " ").replace(SHORTER, " ");
  const length = minutesIn(long) ?? (places === null ? milesIn(long) : null);
  const less = LESS_GRAVEL.test(text);
  const taste = less ? undefined : TASTES.find(([says]) => says.test(text))?.[1];
  return {
    ...(length === null || !(length > 0) ? {} : { minutes: RIDE_HOURS.reduce<number>((best, each) => (Math.abs(each - length) < Math.abs(best - length) ? each : best), RIDE_HOURS[0]) }),
    ...(step === undefined || length !== null ? {} : { length: step }), ...(less ? { gravel: "less" as const } : {}),
    ...(taste === undefined ? {} : { taste }), ...(leaveAt === null ? {} : { leaveAt }),
    ...(backBy === null ? {} : { backBy }), ...(stops.length === 0 ? {} : { stops }),
    ...(places === null ? {} : { to: titled(places.names.at(-1)!), ...(places.names.length < 2 ? {} : { via: places.names.slice(0, -1).map(titled) }) }), ...(places !== null && LONG_WAY.test(whole) ? { longWay: true as const } : {}), ...(noTolls ? { noTolls: true as const } : {}),
    ...(dropped === undefined ? {} : { drop: /^stops$/.test(dropped) ? "all" : dropped }),
  };
}
