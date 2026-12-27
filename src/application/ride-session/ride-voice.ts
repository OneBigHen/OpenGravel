/**
 * What a rider says to the ride while riding, turned into one of a few fixed
 * requests. Small on purpose: a helmet is loud and the app's own turn
 * directions can land in the microphone, so every request has to be the whole
 * sentence, and anything else is "didn't catch that" rather than a guess.
 */

import { PLACE_CATEGORIES } from "@/application/geocoding/place-query";
import { PLACE_QUERY_MAX_LENGTH } from "@/application/geocoding/place-search";

export type RideRequest =
  | { readonly kind: "find"; /** What to ask the place search. */ readonly query: string; /** The rider's own words. */ readonly said: string; readonly category: boolean }
  | { readonly kind: "how-far" | "next-turn" | "home" | "skip" | "skip-it" | "mute" | "unmute" | "yes" | "no" | "another" | "unknown" };

/** The microphone, as the ride uses it. Only the iPhone app has one. */
export interface RideListenPort {
  /** Whether this phone can turn speech into words by itself. */
  available(): Promise<boolean>;
  /** One sentence; `""` when nothing was said, `"denied"` as a status when the rider has not allowed it. */
  listen(phrases: readonly string[]): Promise<{ readonly status: "heard"; readonly text: string } | { readonly status: "denied" | "failed" }>;
  stop(): void;
  /** Says it and waits until it has been said, so the ride never hears itself. */
  say(text: string): Promise<void>;
}

/** Words the recogniser should lean towards. */
export const RIDE_PHRASES: readonly string[] = ["find gas", "find food", "find coffee", "how far", "how long", "next turn", "head home", "skip this stop", "mute", "unmute", "yes", "no", "next one"];

const EXACT: readonly (readonly [RegExp, Exclude<RideRequest["kind"], "find" | "unknown">])[] = [
  [/^(yes|yeah|yep|yup|sure|ok|okay|go|go there|do it|take me there|lets go|let us go|sounds good)( please)?$/, "yes"],
  [/^(no|nope|nah|cancel|never ?mind|stop|forget it|ride on|keep going|no thanks|no thank you)$/, "no"],
  [/^(next one|another|another one|something else|a different one|different one|show me another)$/, "another"],
  [/^(mute|quiet|be quiet|shut up|voice off|stop talking|mute( the)? voice|turn off( the)? voice|turn( the)? voice off)$/, "mute"],
  [/^(unmute|un mute|voice on|talk to me|unmute( the)? voice|turn on( the)? voice|turn( the)? voice on)$/, "unmute"],
  [/^((take|get|bring) me home|(head|go|going|lets go|lets head|ride)( back)? home|home|way home|early way home)$/, "home"],
  // Also what is left of "skip this stop" when the phone stops listening early.
  [/^skip( (it|this|that|one|(this|that) one))?$/, "skip-it"],
  [/^(skip|leave out) (?!(it|this|that|one|(this|that) one)$)[a-z0-9 ]+$/, "skip"],
  [/^((whats|what is|when is|wheres|where is)( the| my)? next( turn)?|next turn|where do i turn|whats next|which way|repeat|say (that|it) again|repeat that)$/, "next-turn"],
  [/^(how far|how long|how much (longer|further|farther|more)|how (far|long|many miles|much time)( is| are| do i have| have i got)?( it)?( left| to go| until the end| to the end| till the end)?|time left|miles left|eta|(when|what time) (do|will|am|are) (i|we)( get| be| getting)? (there|back|arrive|done)|are we there yet)$/, "how-far"],
];

const FIND = /^(?:(?:can you |could you |please )?(?:find|find me|look for|search for|show me|get me to|take me to|go to|navigate to|wheres|where is|how far is|how far to|how far is it to|i need|i want|we need|stop for|stop at)(?: me)?) (?:to )?(?:the |a |an |some |any )?(?:(?:nearest|closest|next) )?(.+?)(?: (?:near me|nearby|near here|around here|close by|on the way|along the way|ahead|please))*$/;

/** The rider's words without case, punctuation, a leading "hey" or a "please". */
function plain(words: string): string {
  return words.normalize("NFKD").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").replace(/^ ?(hey|hi|ok|okay|um|uh|and) (?=\S)/, "").trim()
    // Good manners change nothing about what is asked.
    .replace(/^(please |((can|could|would) you|lets|let us|i want to|i wanna) (please )?(?=(skip|leave out|mute|unmute|find|repeat|say)\b))/, "").replace(/(?<=\S) please$/, "");
}

export function rideRequest(words: string): RideRequest {
  const said = plain(words);
  for (const [pattern, kind] of EXACT) if (pattern.test(said)) return { kind };
  const wanted = PLACE_CATEGORIES.has(said) ? said : FIND.exec(said)?.[1]?.trim();
  if (wanted === undefined || wanted.length < 2 || wanted.length > PLACE_QUERY_MAX_LENGTH) return { kind: "unknown" };
  if (/^(it|that|this|there|turn|way|home)$/.test(wanted)) return { kind: wanted === "home" ? "home" : wanted === "turn" ? "next-turn" : "unknown" };
  const category = PLACE_CATEGORIES.get(wanted) ?? PLACE_CATEGORIES.get(wanted.replace(/ (stop|place|station)s?$/, ""));
  return { kind: "find", query: category?.query ?? wanted, said: wanted, category: category !== undefined };
}

/** Card words as a helmet hears them: "4.2 mi" is letters to a speech engine. */
export function aloud(text: string): string {
  return text
    .replace(/~?\+(\d+) min\b/g, "about $1 more minutes")
    .replace(/(^|[^\d.])1 mi\b/g, "$11 mile").replace(/ mi\b/g, " miles")
    .replace(/(^|[^\d.])1 ft\b/g, "$11 foot").replace(/ ft\b/g, " feet")
    .replace(/(^|\D)1 h\b/g, "$11 hour").replace(/(\d) h\b/g, "$1 hours")
    .replace(/(^|\D)1 min\b/g, "$11 minute").replace(/(\d) min\b/g, "$1 minutes")
    .replace(/ · /g, ", ");
}
