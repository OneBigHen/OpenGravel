/** How the voice says a distance and a road: the way a person on the back seat would, never the way a sign is spelled. */

const METERS_PER_MILE = 1609.344;
const FEET_PER_METER = 3.28084;
/** Below this it is feet: nobody pictures "a quarter mile" for a thousand feet. */
const FEET_UNTIL = 1_150;
const PARTS = ["", " and a quarter", " and a half", " and three quarters"] as const;

/** "300 feet", "a quarter mile", "a mile and a half", "12 miles". */
export function distanceWords(meters: number): string {
  const feet = meters * FEET_PER_METER;
  if (feet < FEET_UNTIL) {
    const step = feet < 500 ? 50 : 100;
    return `${Math.max(50, Math.round(feet / step) * step)} feet`;
  }
  const miles = meters / METERS_PER_MILE;
  if (miles >= 9.75) return `${Math.round(miles)} miles`;
  const quarters = miles < 2 ? Math.max(1, Math.round(miles * 4)) : Math.round(miles * 2) * 2;
  if (quarters < 4) return ["a quarter mile", "half a mile", "three quarters of a mile"][quarters - 1]!;
  const [whole, part] = [Math.floor(quarters / 4), PARTS[quarters % 4]!];
  return whole === 1 ? `a mile${part}` : `${whole}${part} miles`;
}

const STATES = "AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY";
const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/\bI[ -](?=\d)/g, "Interstate "],
  [/\bUS[ -](?=\d)/g, "Route "],
  [new RegExp(`\\b(?:${STATES}|SR)[ -](?=\\d)`, "g"), "Route "],
  [/\b(?:CR|CO)[ -](?=\d)/g, "County Road "],
  [/\b(?:FR|FS|NF|FSR)[ -](?=\d)/g, "Forest Road "],
  [/\b(?:T|TR|TWP)[ -](?=\d)/g, "Township Road "],
];
const BOUND: Readonly<Record<string, string>> = { N: "north", S: "south", E: "east", W: "west", NB: "north", SB: "south", EB: "east", WB: "west" };

/** "PA 23" is Route 23, "I-476 N" is Interstate 476 north. A road's own name is said as it is written. */
export function roadWords(name: string): string {
  let words = name.trim();
  for (const [sign, said] of SYSTEMS) words = words.replace(sign, said);
  return words.replace(/(\d+[A-Z]?) (NB|SB|EB|WB|N|S|E|W)\b/g, (_, number: string, way: string) => `${number} ${BOUND[way]!}`).replace(/ ?[;/] ?/g, ", ");
}
