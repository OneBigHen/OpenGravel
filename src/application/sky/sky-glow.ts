/**
 * How dark the sky is at a place, estimated from the towns around it.
 *
 * Walker's law: the sky glow a town throws on a place grows with its people
 * and falls off with distance to the 2.5 power. Summed over every town and
 * township within 250 km, that glow is set against the natural sky (about 22
 * magnitudes per square arcsecond) to give a sky brightness a meter would
 * read. One constant is fitted so Cherry Springs State Park, the East's
 * darkest park, reads 21.75; Ricketts Glen, Hawk Mountain and Lancaster then
 * land where their skies are known to be. It is an estimate from town sizes,
 * not a measurement, and the words say so.
 */

import type { Coordinate } from "@/domain/ride/types";

/** A light source: [name, lat, lon, people, radius km]. */
export type TownLight = readonly [string, number, number, number, number];

/** The natural sky, magnitudes per square arcsecond. */
const NATURAL_SKY = 22;
/** Glow (people · km^-2.5) to brightness over the natural sky, fitted at Cherry Springs. */
const GLOW_TO_SKY = 0.0049;
/** Glow from farther than this is too faint to count. */
const REACH_KM = 250;
const EARTH_KM = 6371;
const RAD = Math.PI / 180;

export type DarknessWords = "Truly dark sky" | "Dark sky" | "Fairly dark sky" | "Some town glow" | "Bright town glow";

export interface SkyDarkness {
  /** The estimated sky brightness, magnitudes per square arcsecond (higher is darker). */
  readonly sqm: number;
  readonly words: DarknessWords;
  /** Where most of the glow comes from, when one way holds much of it. */
  readonly glowFrom: { readonly name: string; readonly bearing: number } | null;
}

function kilometers(a: Coordinate, lat: number, lon: number): number {
  const dLat = (lat - a.lat) * RAD, dLon = (lon - a.lon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function bearing(a: Coordinate, lat: number, lon: number): number {
  const y = Math.sin((lon - a.lon) * RAD) * Math.cos(lat * RAD);
  const x = Math.cos(a.lat * RAD) * Math.sin(lat * RAD) - Math.sin(a.lat * RAD) * Math.cos(lat * RAD) * Math.cos((lon - a.lon) * RAD);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** "Philadelphia County (outside towns)" → "Philadelphia"; "Lancaster city" → "Lancaster". */
export function townName(name: string): string {
  return name.replace(/ \(outside towns\)$/, "").replace(/ (?:County|city|borough|township|town|village|CDP|municipality|City)$/, "").trim();
}

export function darknessWords(sqm: number): DarknessWords {
  return sqm >= 21.5 ? "Truly dark sky" : sqm >= 21 ? "Dark sky" : sqm >= 20.3 ? "Fairly dark sky" : sqm >= 19.5 ? "Some town glow" : "Bright town glow";
}

/** The sky's darkness at `at`, from the town lights around it. */
export function skyDarkness(at: Coordinate, towns: readonly TownLight[]): SkyDarkness {
  let glow = 0;
  const sectors = new Array<number>(8).fill(0);
  // Per way, the brightest town a rider would know by name: a city, borough or town over a township.
  const biggest: ({ name: string; glow: number; bearing: number; known: boolean } | null)[] = new Array(8).fill(null);
  for (const [name, lat, lon, people, radius] of towns) {
    const away = kilometers(at, lat, lon);
    if (away > REACH_KM) continue;
    // Inside a town its glow is all around: never nearer than its own size, or a kilometre.
    const share = people * Math.max(away, radius, 1) ** -2.5;
    glow += share;
    const toward = bearing(at, lat, lon);
    const sector = Math.round(toward / 45) % 8;
    sectors[sector]! += share;
    const known = !/ township$/.test(name);
    const current = biggest[sector] ?? null;
    if (away > radius && (current === null || (known && !current.known) || (known === current.known && share > current.glow))) {
      biggest[sector] = { name, glow: share, bearing: toward, known };
    }
  }
  const sqm = NATURAL_SKY - 2.5 * Math.log10(1 + GLOW_TO_SKY * glow);
  const strongest = sectors.indexOf(Math.max(...sectors));
  const source = biggest[strongest];
  // A glow worth naming: one way holds a third of it, and a town there throws real light.
  const glowFrom = source && glow > 0 && sectors[strongest]! / glow >= 1 / 3 && sqm < 21.7
    ? { name: townName(source.name), bearing: Math.round(source.bearing) }
    : null;
  return { sqm: Math.round(sqm * 100) / 100, words: darknessWords(sqm), glowFrom };
}
