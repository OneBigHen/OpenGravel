/**
 * Satellite by season: what a place looks like in snow, at fall colour, or on
 * the last clear pass. The pictures are Sentinel-2's, which photographs every
 * place again every few days at about 30 ft to the dot: good for a valley or a
 * ridge, not for reading a driveway, which is what the plain aerial photo is for.
 */

export type MapSeason = "winter" | "spring" | "summer" | "fall" | "latest";

export const MAP_SEASONS: readonly { readonly id: MapSeason; readonly label: string }[] = [
  { id: "winter", label: "Winter" }, { id: "spring", label: "Spring" }, { id: "summer", label: "Summer" },
  { id: "fall", label: "Fall" }, { id: "latest", label: "Latest" },
];

export function isMapSeason(value: unknown): value is MapSeason {
  return MAP_SEASONS.some(({ id }) => id === value);
}

/** The weeks that look most like the season, as month-day, chosen for the Mid-Atlantic. */
const WEEKS: Readonly<Record<Exclude<MapSeason, "latest">, readonly [string, string]>> = {
  winter: ["01-05", "03-05"], spring: ["04-20", "05-25"], summer: ["06-25", "08-31"], fall: ["10-10", "11-05"],
};
const LATEST_DAYS = 60;
const YEARS = 2;

/** The stretches of time to look for clear pictures in, newest first. */
export function seasonWindows(season: MapSeason, now: Date): readonly (readonly [string, string])[] {
  if (season === "latest") return [[new Date(now.getTime() - LATEST_DAYS * 86_400_000).toISOString(), now.toISOString()].map((at) => `${at.slice(0, 10)}T00:00:00Z`) as [string, string]];
  const [from, to] = WEEKS[season];
  // A season still under way is not shown half-made: last year's stands until it is over.
  const newest = now.toISOString().slice(5, 10) > to ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  return Array.from({ length: YEARS }, (_, back) => [`${newest - back}-${from}T00:00:00Z`, `${newest - back}-${to}T00:00:00Z`] as const);
}

/** The zooms the pictures are worth asking for: farther out is slow, closer in shows nothing new. */
export const SEASON_MIN_ZOOM = 9;
export const SEASON_MAX_ZOOM = 13;
export const SEASON_CREDIT = "Contains modified Copernicus Sentinel data, via Microsoft Planetary Computer";
