/**
 * Seasonal satellite tiles from Microsoft's Planetary Computer: free, no key.
 *
 * A "search" (clear Sentinel-2 pictures between these dates, clearest first) is
 * registered once and answers with an id; its tiles are then drawn from that
 * id. The id is kept for half a day, so "latest" moves on by itself.
 */

import { SEASON_MAX_ZOOM, SEASON_MIN_ZOOM, seasonWindows, type MapSeason } from "@/application/map/seasons";

const MOSAIC = "https://planetarycomputer.microsoft.com/api/data/v1/mosaic";
const SEARCH_TTL_MS = 12 * 60 * 60 * 1_000;
/** Percent of a picture that may be cloud. The last two months have fewer clear ones to choose from. */
const CLOUD = { season: 10, latest: 20 } as const;
/** About 60 MB: a rider's own area, and the next rider's, without asking the service again. */
const KEPT_TILES = 400;
const KEPT_MS = 24 * 60 * 60 * 1_000;
/** Bare Sentinel-2 is dark on a phone in daylight. */
const LOOK = "Gamma RGB 1.4 Saturation 1.15";

export function seasonSearch(season: MapSeason, now: Date): unknown {
  const during = seasonWindows(season, now).map((window) => ({ op: "t_intersects", args: [{ property: "datetime" }, { interval: window }] }));
  return {
    collections: ["sentinel-2-l2a"],
    "filter-lang": "cql2-json",
    filter: { op: "and", args: [
      { op: "<=", args: [{ property: "eo:cloud_cover" }, season === "latest" ? CLOUD.latest : CLOUD.season] },
      during.length === 1 ? during[0] : { op: "or", args: during },
    ] },
    // The clearest picture on top. The newest was once a whole county of cloud, which reads as snow.
    sortby: [{ field: "eo:cloud_cover", direction: "asc" }, { field: "datetime", direction: "desc" }],
  };
}

export function isSeasonTile(z: number, x: number, y: number): boolean {
  return [z, x, y].every(Number.isInteger) && z >= SEASON_MIN_ZOOM && z <= SEASON_MAX_ZOOM && x >= 0 && y >= 0 && x < 2 ** z && y < 2 ** z;
}

export function createSeasonTiles(fetchImpl: typeof fetch = fetch, now: () => number = Date.now, mayAsk: () => boolean = () => true) {
  const searches = new Map<MapSeason, { readonly at: number; readonly id: Promise<string> }>();

  const register = async (season: MapSeason): Promise<string> => {
    const response = await fetchImpl(`${MOSAIC}/register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(seasonSearch(season, new Date(now()))), signal: AbortSignal.timeout(10_000),
    });
    const id = response.ok ? ((await response.json()) as { readonly searchid?: unknown }).searchid : undefined;
    if (typeof id !== "string" || !/^[\w.-]+$/.test(id)) throw new Error("No picture search");
    return id;
  };

  const searchId = (season: MapSeason): Promise<string> => {
    const known = searches.get(season);
    if (known !== undefined && now() - known.at < SEARCH_TTL_MS) return known.id;
    const id = register(season);
    const entry = { at: now(), id };
    searches.set(season, entry);
    // One refusal must not switch the season off for half a day.
    id.catch(() => { if (searches.get(season) === entry) searches.delete(season); });
    return id;
  };

  const draw = async (season: MapSeason, z: number, x: number, y: number): Promise<ArrayBuffer | null> => {
    // Only a tile the service has to draw counts against the day; a kept one costs it nothing.
    if (!mayAsk()) throw new Error("Asked enough today");
    const query = new URLSearchParams({ assets: "visual", asset_bidx: "visual|1,2,3", nodata: "0", collection: "sentinel-2-l2a", format: "webp", color_formula: LOOK });
    const response = await fetchImpl(`${MOSAIC}/${await searchId(season)}/tiles/WebMercatorQuad/${z}/${x}/${y}@2x?${query}`, { signal: AbortSignal.timeout(20_000) });
    if (response.ok) return response.arrayBuffer();
    if (response.status !== 404) throw new Error(`Pictures answered ${response.status}`);
    // "No assets found" is a gap in the pictures; any other 404 is a search the service has forgotten.
    if (!(await response.text()).includes("No assets found")) { searches.delete(season); throw new Error("Picture search forgotten"); }
    return null;
  };

  // The service takes 4 to 9 seconds a tile, so an answer is kept, and two askers share one request.
  const kept = new Map<string, { readonly at: number; readonly picture: Promise<ArrayBuffer | null> }>();

  /** The tile's picture, `null` where no clear one was taken; throws when the service cannot say. */
  return function seasonTile(season: MapSeason, z: number, x: number, y: number): Promise<ArrayBuffer | null> {
    const key = `${season}/${z}/${x}/${y}`;
    const known = kept.get(key);
    kept.delete(key);
    const entry = known !== undefined && now() - known.at < KEPT_MS ? known : { at: now(), picture: draw(season, z, x, y) };
    kept.set(key, entry);
    if (entry !== known) entry.picture.catch(() => { if (kept.get(key) === entry) kept.delete(key); });
    for (const oldest of kept.keys()) { if (kept.size <= KEPT_TILES) break; kept.delete(oldest); }
    return entry.picture;
  };
}
