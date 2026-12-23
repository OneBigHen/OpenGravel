import type { RideDetail } from "./types";

/**
 * A library ride's stored text is written for the library's own bookkeeping:
 * "BBR 4.5/5; 38 mi measured from the track; Cruiser roads. <the name again>."
 * A rider gets the rating as a rating, the kind of road as a fact, and only the
 * sentences that say something about the ride. Dropping is by known pattern:
 * anything not recognised as bookkeeping stays, so a warning is never lost.
 */

export interface RideWords {
  /** "4.5 of 5 on BestBikingRoads", the source's own rating, with its count when the source gave one. */
  readonly rating: string | null;
  /** "Mountain roads", when the source names the kind of country. */
  readonly setting: string | null;
  /** What is left to read. */
  readonly about: string | null;
}

const SITE = "(?:BBR|MCR|BestBikingRoads|MotorcycleRoads(?:\\.com)?)";
const SCORE = "(\\d(?:\\.\\d+)?)\\s?/\\s?5\\b";
const RATED = new RegExp(`\\b${SITE}(?:'s)?(?: community| overall| user| rider)?(?: rating| rated)?:? ${SCORE}(?: \\((\\d+) (?:reviews?|ratings?|votes?)\\))?`, "i");
const SETTING: Readonly<Record<string, string>> = { mountainous: "Mountain roads", rural: "Country roads", urban: "Town roads" };
const MILES = "~?[\\d.,]+[- ](?:mi|miles?|km)\\b";
const DATE = "(?:[A-Z][a-z]+\\.? \\d{1,2}, \\d{4}|\\d{4}(?:-\\d{2}){0,2})";

/** Sentences and clauses that record where the entry came from, never what the ride is like. */
const BOOKKEEPING: readonly RegExp[] = [
  new RegExp(`^${SITE}[^.]*${SCORE.replace("(", "(?:")}(?: \\([^)]*\\))?(?:,? (?:by|with|\\d+ (?:reviews?|ratings?))\\b.*)?$`, "i"),
  new RegExp(`^(?:un)?rated on ${SITE}$|^${SITE},? unrated\\b.*$|^not yet rated$|^rider rating .*$`, "i"),
  new RegExp(`^(?:measured )?${MILES}(?: \\(${MILES}\\))? ?(?:measured|measured track|claimed)?(?:,? (?:from|per) (?:the|a) .*)?(?:, ${MILES} (?:claimed|measured))?$`, "i"),
  new RegExp(`^${MILES} (?:per ${SITE}|measured in [\\w .]+)$`, "i"),
  new RegExp(`^measured (?:${MILES}|for|distance|in|from)\\b.*$`, "i"),
  new RegExp(`^(?:the )?${SITE}(?:'s)?(?: [\\w ]+)? (?:tracks?|route|terms|page|link)\\b.*$`, "i"),
  new RegExp(`^(?:the )?${SITE}: .*(?:claimed|measured|rated|posted).*$`, "i"),
  new RegExp(`^(?:contains the|author review on|link-only|solid|top-rated .* on) .*${SITE}.*$`, "i"),
  new RegExp(`^${SITE} (?:(?:rider|overall|community) )?ratings?\\b.*$`, "i"),
  new RegExp(`^${MILES}.*\\bmeasured\\b.*$|^(?:best|no) ${SITE} .*$|^${SCORE.replace("(", "(?:")}.*$`, "i"),
  /^(?:track data .*vintage.*|track vintage .*|loop|designated byway|no gpx.*|garmin-era gpx.*|direct gpx .*|track added .*|page claims .*|hosted gpx .*|its downloadable gpx .*|worth listing|named corridor|corridor record.*|trail-system record|link-only.*|dnr file bundles .*|no (?:free|public|hosted) gpx.*|pdf .* no gpx .*|clean hosted track)$/i,
  /^verify (?:road |current |trail )?(?:conditions|roads)(?: before riding)?$/i,
  /^(?:corners|scenery|surface|visibility) [\d.]+\/5\b.*$/i,
  new RegExp(`^(?:posted|added|by|author) .*${DATE}.*$`, "i"),
  /^(?:rural|urban|mountainous|cruiser|off road|highway|coastal)(?: roads)?$/i,
  /^.*\b(?:with a|clean) (?:clean )?measured track\b.*$/i,
  /^(?:genuinely good|decent|ordinary|named)\b.*(?:BBR|MCR|worth listing|downloadable).*$/i,
  /^(?:hosted file|gpx|file) .*(?:segment|network|download).*$/i,
];

const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Bookkeeping put in brackets or tacked on the end of a real sentence. */
function trim(sentence: string, name: string): string {
  let text = sentence.trim()
    .replace(new RegExp(`\\s*\\((?=[^)]*(?:measured|${SITE}|posted|Switchback))[^)]*\\)`, "gi"), "")
    .replace(new RegExp(`,? (?:${MILES}) (?:per|on) ${SITE}$`, "i"), "")
    .replace(/^.*\bID: ride_\d+ .*?\bTitle: /, "").replace(/ BMW MOAL member route.*$/, "")
    .replace(/,? on (?:rural|urban|mountainous|cruiser|off road) roads$/i, "")
    .replace(new RegExp(`,? ${MILES} (?:measured|claimed)$`, "i"), "");
  // "38 mi run — <name> — on cruiser roads" and "<name>: ..." say the title again.
  const lead = new RegExp(`^${MILES} (?:run|loop|ride|route)? ?— `, "i");
  if (lead.test(text)) text = text.replace(lead, "").replace(/ — on \w+(?: \w+)? roads$/i, "");
  if (text.toLowerCase().startsWith(name.toLowerCase())) {
    const rest = text.slice(name.length).replace(/^\s*[:—–-]\s+/, "").trim();
    // A name that starts a real sentence ("Falls Road from Baltimore to ...") stays in it.
    if (rest === "" || text.slice(name.length).match(/^\s*[:—–-]\s/) !== null) text = rest;
  }
  // "<name>, 84 mi (84.4 mi) measured from the track".
  if (text.toLowerCase().startsWith(`${name.toLowerCase()}, `) && new RegExp(`^${MILES}(?:.*\\bmeasured\\b.*|)$`, "i").test(text.slice(name.length + 2))) text = "";
  text = text.replace(new RegExp(`, ${MILES}(?: \\(${MILES}\\))? measured\\b[^,;]*$|,? ${SITE} ${SCORE.replace("(", "(?:")}[^,;]*$|, unrated on ${SITE}$`, "i"), "");
  // The miles are in the numbers above it.
  text = text.replace(new RegExp(`^${MILES} (?=\\p{L})(?!of\\b|on\\b|along\\b|per\\b|through\\b|under\\b|from\\b|to\\b)`, "iu"), "");
  // A bracket or dash whose other half was bookkeeping.
  if (/\([^)]*$/.test(text)) text = text.replace(/\s*\([^)]*?(?=Author|$)/, " ");
  return text.replace(/\s+([,.;])/g, "$1").replace(/[\s—–(,:]+$/, "").trim();
}

/** Sentence ends, but not "US. 89", "Rd. 5", "Jan. 3" or "St. Johns", nor the semicolons inside a bracket. */
function sentences(text: string, name: string): readonly string[] {
  const flat = text.replace(/\s+/g, " ").trim();
  // The title standing alone at the front: "Highway 53. MotorcycleRoads.com: ..."
  const body = flat.toLowerCase().startsWith(`${name.toLowerCase()}. `) ? flat.slice(name.length + 2) : flat;
  return body.split(/(?<=(?:[^\s.]{3}|\d)[.!?][”"')]?|[a-z][”"'])\s+(?=[\p{Lu}\d“"'(])|;\s+(?![^(]*\))|(?<=[\w”"'…])\.?\s+(?=(?:BBR|MCR|MotorcycleRoads(?:\.com)?|BestBikingRoads) (?:track|rating|\d|vintage))/u).map((part) => part.trim()).filter((part) => part !== "");
}

function kept(text: string, name: string): readonly string[] {
  const out: string[] = [];
  for (const sentence of sentences(text, name)) {
    const bare = sentence.replace(/[.\s]+$/, "");
    if (BOOKKEEPING.some((pattern) => pattern.test(bare))) continue;
    const said = trim(bare, name);
    if (said === "" || BOOKKEEPING.some((pattern) => pattern.test(said))) continue;
    if (plain(name).includes(plain(said)) || plain(said) === `${plain(name)} run`) continue;
    out.push(`${said.charAt(0).toUpperCase()}${said.slice(1)}${/[.!?][”"')]?$/.test(said) ? "" : "."}`);
  }
  return out;
}

export function rideWords(detail: Pick<RideDetail, "name" | "scoreReason" | "summary" | "sourceRating" | "credit">): RideWords {
  const reason = detail.scoreReason ?? "";
  const summary = detail.summary ?? "";
  const stated = RATED.exec(reason) ?? RATED.exec(summary);
  const site = stated === null ? detail.credit.sourceName : /^\W*(?:BBR|Best)/i.test(stated[0]) ? "BestBikingRoads" : "MotorcycleRoads";
  const value = detail.sourceRating !== null && detail.sourceRating.scale === 5 ? detail.sourceRating.value : stated === null ? null : Number(stated[1]);
  const count = detail.sourceRating?.count ?? (stated?.[2] === undefined ? null : Number(stated[2]));
  const ground = /\b(mountainous|rural|urban) roads\b/i.exec(`${reason} ${summary}`)?.[1]?.toLowerCase();

  // The summary is the fuller telling; the reason adds only what it does not say.
  const lines = [...kept(summary, detail.name)];
  for (const line of kept(reason, detail.name)) {
    const words = new Set(plain(line).split(" ").filter((word) => word.length > 3));
    const told = plain(lines.join(" "));
    const fresh = [...words].filter((word) => !told.includes(word)).length;
    if (fresh > words.size * 0.4) lines.push(line);
  }
  return {
    rating: value === null || !(value > 0) ? null : `${Number(value.toFixed(1))} of 5 on ${site}${count === null || count < 1 ? "" : ` (${count} ${count === 1 ? "review" : "reviews"})`}`,
    setting: ground === undefined ? null : SETTING[ground]!,
    about: lines.length === 0 ? null : lines.join(" ").replace(/\bBBR\b/g, "BestBikingRoads").replace(/\bMCR\b/g, "MotorcycleRoads"),
  };
}
