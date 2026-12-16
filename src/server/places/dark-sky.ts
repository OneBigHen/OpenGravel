/**
 * The dark-sky run's server half: the town lights beside the Discover index
 * (`town-lights.json`, built by infra/sky/build-town-lights.mjs from US Census
 * data), the overlooks within reach ranked by how dark their sky is, and the
 * week's nights with their moon and the forecast sky at full dark.
 */

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { FoodRunPlace, SunsetSky } from "@/application/places/food-runs";
import type { NightFacts } from "@/application/places/dark-sky-run";
import { skyDarkness, type TownLight } from "@/application/sky/sky-glow";
import type { NightSky } from "@/application/sky/night-sky";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

import type { OverlookSpot } from "./sunset-overlooks";

export const TOWN_LIGHTS_FILE = "town-lights.json";
/** Dark skies are farther out than a coffee: overlooks this far are in reach. */
export const DARK_REACH_MILES = 60;
const MIN_MILES = 8;
const METERS_PER_MILE = 1609.344;
/** Fairly dark (≈ Bortle 4) and better are worth the ride; with none in reach, the darkest few say so. */
const WORTH_SQM = 20.3;
const MAX_CANDIDATES = 12;
const READY_TTL_MS = 10 * 60_000;
const MISSING_TTL_MS = 60_000;

export type TownLights =
  | { readonly status: "ok"; readonly towns: readonly TownLight[] }
  | { readonly status: "unavailable"; readonly reason: string };

let cached: { readonly key: string; readonly expiresAt: number; readonly value: TownLights } | null = null;

export function clearTownLightsCache(): void {
  cached = null;
}

function isTown(value: unknown): value is TownLight {
  return Array.isArray(value) && value.length === 5 && typeof value[0] === "string"
    && value.slice(1).every((item) => typeof item === "number" && Number.isFinite(item));
}

/** The town lights beside the Discover index, read once per ten minutes; a missing file is retried after a minute. */
export async function loadTownLights(deps: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly now?: () => number;
  readonly read?: (path: string) => Promise<string>;
} = {}): Promise<TownLights> {
  const now = (deps.now ?? Date.now)();
  const indexPath = (deps.env ?? process.env)["OGV_DISCOVER_OSM_PLACES"]?.trim() ?? "";
  if (cached !== null && cached.key === indexPath && cached.expiresAt > now) return cached.value;
  const read = deps.read ?? ((file: string) => readFile(file, "utf8"));
  let value: TownLights = { status: "unavailable", reason: "Dark-sky estimates aren't set up on this server." };
  let ttl = MISSING_TTL_MS;
  if (indexPath !== "") {
    try {
      const parsed = JSON.parse(await read(join(dirname(indexPath), TOWN_LIGHTS_FILE))) as { towns?: unknown };
      const towns = Array.isArray(parsed.towns) ? parsed.towns.filter(isTown) : [];
      if (towns.length > 0) { value = { status: "ok", towns }; ttl = READY_TTL_MS; }
    } catch {
      // Unavailable, said above.
    }
  }
  cached = { key: indexPath, expiresAt: now + ttl, value };
  return value;
}

/**
 * Pure: the overlooks a dark-sky ride away (8–60 mi), darkest first, each with
 * its estimated sky. Fairly dark and better; with none, the darkest few, whose
 * words then say how much glow there is.
 */
export function darkSkyCandidates(spots: readonly OverlookSpot[], towns: readonly TownLight[], at: Coordinate): FoodRunPlace[] {
  const near = spots.filter((spot) => {
    const miles = haversine(at, spot.at) / METERS_PER_MILE;
    return miles >= MIN_MILES && miles <= DARK_REACH_MILES;
  });
  const read = near.map((spot) => ({ spot, dark: skyDarkness(spot.at, towns) })).sort((a, b) => b.dark.sqm - a.dark.sqm);
  const worth = read.filter((entry) => entry.dark.sqm >= WORTH_SQM);
  return (worth.length > 0 ? worth : read.slice(0, 3)).slice(0, MAX_CANDIDATES).map(({ spot, dark }) => ({
    place: { id: spot.id, name: spot.name, label: spot.name, context: "Overlook", coordinate: spot.at, provider: "places" },
    dark: { sqm: dark.sqm, words: dark.words, ...(dark.glowFrom === null ? {} : { glowFrom: dark.glowFrom }) },
  }));
}

/** The nights as the answer carries them, each with the forecast sky when its dark begins. */
export function nightFacts(nights: readonly NightSky[], skies: readonly SunsetSky[]): NightFacts[] {
  const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
  return nights.map((night, nth) => {
    const sky = skies.find((entry) => entry.nth === nth);
    return {
      nth,
      duskUtc: iso(night.duskMs)!,
      dawnUtc: iso(night.dawnMs)!,
      darkFromUtc: iso(night.dark?.fromMs ?? null),
      darkToUtc: iso(night.dark?.toMs ?? null),
      // Down, not to nearest: a moon under the thin line (15%) never reads 15%, so the words and the dark agree.
      moon: { name: night.moon.name, percent: Math.floor(night.moon.fraction * 100) },
      moonRiseUtc: iso(night.moonRiseMs),
      moonSetUtc: iso(night.moonSetMs),
      ...(sky === undefined ? {} : { sky }),
    };
  });
}
