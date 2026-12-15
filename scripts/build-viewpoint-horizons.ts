#!/usr/bin/env node

/**
 * Build `viewpoint-horizons.json`: the measured horizon of every viewpoint in
 * the Discover OSM index, for the Sunset overlook run.
 *
 *   node --import tsx scripts/build-viewpoint-horizons.ts \
 *     --places /root/Vibe/opengravel-data/discover/osm-places.json \
 *     --out /root/Vibe/opengravel-data/discover/viewpoint-horizons.json \
 *     [--tiles <dir to keep downloaded terrain tiles>] [--tags <saved Overpass answer>]
 *
 * Terrain: AWS "Terrain Tiles" (Terrarium, public and keyless), zoom 12 for the
 * ground within 3 km and zoom 11 for the far skyline. OSM's own `direction`
 * and observation-tower tags are read from Overpass and kept beside the
 * measurement: a mapper who stood there outranks the terrain.
 *
 * The answer key: `--check` prints how often the terrain rule agrees with the
 * directions mappers gave, so a change to the rule is measured, not guessed.
 *
 * The file goes beside the OSM index; the server finds it there, so there is
 * no new setting. Re-run it whenever the OSM index is rebuilt.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { HORIZON_REACH_M, measureHorizon, parseDirection, type HeightSampler } from "../src/application/discover/viewpoint-horizon";
import { facesAzimuth, type ViewpointHorizon } from "../src/application/discover/sunset-view";
import type { Coordinate } from "../src/domain/ride/types";
import { decodePng, type DecodedPng } from "../src/infrastructure/elevation/png-decode";

const TILE_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium";
const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
const NEAR_ZOOM = 12;
const FAR_ZOOM = 11;
const NEAR_REACH_M = 3_000;
const TILE_CACHE_MAX = 400;
const OVERPASS_BATCH = 150;

interface Args {
  readonly places: string;
  readonly out: string;
  readonly tiles: string | null;
  readonly tags: string | null;
}

function parseArgs(argv: readonly string[]): Args {
  const value = (flag: string): string | null => {
    const index = argv.indexOf(flag);
    return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1]! : null;
  };
  const places = value("--places");
  const out = value("--out");
  if (places === null || out === null) {
    throw new Error("usage: build-viewpoint-horizons.ts --places <osm-places.json> --out <viewpoint-horizons.json> [--tiles dir] [--tags overpass.json] [--check]");
  }
  return { places, out, tiles: value("--tiles"), tags: value("--tags") };
}

interface IndexPlace {
  readonly id: string;
  readonly name: string;
  readonly c: readonly string[];
  readonly at: readonly [number, number];
}

interface OverpassElement {
  readonly type: string;
  readonly id: number;
  readonly tags?: Record<string, string>;
}

const OSM_TYPE: Record<string, string> = { n: "node", w: "way", r: "relation" };

function osmRef(id: string): { readonly type: string; readonly id: number } | null {
  const match = /^osm:([nwr])(\d+)$/u.exec(id);
  return match === null ? null : { type: OSM_TYPE[match[1]!]!, id: Number(match[2]) };
}

/** One Overpass query; a busy server (429/5xx) is asked again after a pause, up to four times. */
async function overpass(query: string): Promise<{ elements?: OverpassElement[]; remark?: string }> {
  let status = 0;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 15_000 * attempt));
    const response = await fetch(OVERPASS_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "OpenGravel viewpoint-horizon build" },
      body: `data=${encodeURIComponent(query)}`,
    });
    if (response.ok) return (await response.json()) as { elements?: OverpassElement[]; remark?: string };
    status = response.status;
    if (status !== 429 && status < 500) break;
  }
  throw new Error(`Overpass ${status}`);
}

async function overpassTags(places: readonly IndexPlace[], saved: string | null): Promise<Map<string, Record<string, string>>> {
  let elements: OverpassElement[];
  if (saved !== null && existsSync(saved)) {
    const parsed = JSON.parse(readFileSync(saved, "utf8")) as { elements?: OverpassElement[] } | OverpassElement[];
    elements = Array.isArray(parsed) ? parsed : (parsed.elements ?? []);
  } else {
    const refs = places.map((place) => osmRef(place.id)).filter((ref): ref is NonNullable<typeof ref> => ref !== null);
    elements = [];
    // In batches: one giant query can time out, and Overpass then answers 200 with a `remark` and half the elements.
    for (let start = 0; start < refs.length; start += OVERPASS_BATCH) {
      const byType = new Map<string, number[]>();
      for (const ref of refs.slice(start, start + OVERPASS_BATCH)) byType.set(ref.type, [...(byType.get(ref.type) ?? []), ref.id]);
      const parts = [...byType].map(([type, ids]) => `${type}(id:${ids.join(",")});`).join("");
      const answer = await overpass(`[out:json][timeout:120];(${parts});out tags;`);
      if (typeof answer.remark === "string" && answer.remark.trim() !== "") throw new Error(`Overpass answered incompletely: ${answer.remark}`);
      elements.push(...(answer.elements ?? []));
    }
    // Saved only once every batch is complete, so a later run never reuses half an answer.
    if (saved !== null) writeFileSync(saved, JSON.stringify(elements));
  }
  const out = new Map<string, Record<string, string>>();
  for (const element of elements) {
    const letter = Object.entries(OSM_TYPE).find(([, type]) => type === element.type)?.[0];
    if (letter !== undefined && element.tags !== undefined) out.set(`osm:${letter}${element.id}`, element.tags);
  }
  return out;
}

function isObservationTower(tags: Record<string, string>): boolean {
  return tags["tower:type"] === "observation" || tags["man_made"] === "observation_tower";
}

/**
 * A lookout tower a rider can climb, so its top sees every way. OSM's
 * observation towers are a mixed bag: fire towers (cab often locked, stairs
 * sometimes closed), amusement-park drop towers, bird blinds and old railroad
 * towers. One counts only when it is named an observation or overlook tower
 * or stands at least 10 m tall, is no ride or artwork, is not closed, and is
 * not a fire tower ("Fire Tower", "Lookout Tower") unless OSM marks it open.
 */
export function isOpenTower(tags: Record<string, string> | undefined): boolean {
  if (tags === undefined || !isObservationTower(tags)) return false;
  const access = tags["access"];
  if (access === "no" || access === "private") return false;
  if (tags["attraction"] !== undefined || tags["tourism"] === "attraction" || tags["tourism"] === "artwork") return false;
  const name = tags["name"] ?? "";
  const open = access === "yes" || access === "permissive";
  // Pennsylvania names its fire towers "… Lookout Tower" as often as "… Fire Tower".
  if (/fire\s*tower|\bfire\b|lookout/iu.test(`${name} ${tags["alt_name"] ?? ""}`)) return open;
  const height = Number.parseFloat(tags["height"] ?? "");
  return /\b(?:observation|overlook|lookout)\s+tower\b/iu.test(name) || (Number.isFinite(height) && height >= 10);
}

/**
 * Whether a place in the viewpoint list is a view at all. The index counts
 * every observation tower as a viewpoint; a tower that is not one a rider can
 * climb, and that no mapper also marked `tourism=viewpoint`, is left out: its
 * ground is likely in the trees, and whether its stairs are open is unknown.
 */
export function isAView(tags: Record<string, string> | undefined): boolean {
  if (tags === undefined || !isObservationTower(tags)) return true;
  return isOpenTower(tags) || tags["tourism"] === "viewpoint";
}

/** Terrarium tiles, downloaded once and kept in memory (bounded) and on disk (when asked). */
function createTerrain(tileDir: string | null) {
  const decoded = new Map<string, DecodedPng | null>();
  const key = (zoom: number, x: number, y: number) => `${zoom}/${x}/${y}`;

  const load = async (zoom: number, x: number, y: number): Promise<void> => {
    const name = key(zoom, x, y);
    if (decoded.has(name)) return;
    const file = tileDir === null ? null : join(tileDir, `${zoom}-${x}-${y}.png`);
    let tile: DecodedPng | null = null;
    if (file !== null && existsSync(file)) {
      try {
        tile = decodePng(readFileSync(file));
      } catch {
        // A corrupt saved tile is fetched again.
      }
    }
    let absent = false;
    let failure = "";
    for (let attempt = 0; tile === null && !absent && attempt < 3; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 1_000 * attempt));
      try {
        const response = await fetch(`${TILE_URL}/${name}.png`, { signal: AbortSignal.timeout(20_000) });
        if (response.status === 404) {
          absent = true;
        } else if (!response.ok) {
          failure = `HTTP ${response.status}`;
        } else {
          const bytes = new Uint8Array(await response.arrayBuffer());
          tile = decodePng(bytes);
          if (file !== null) writeFileSync(file, bytes);
        }
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      }
    }
    // Only a tile the server says does not exist is remembered as missing; a failed download stops the build
    // rather than write a skyline measured with a hole in it.
    if (tile === null && !absent) throw new Error(`terrain tile ${name} could not be read (${failure || "no answer"})`);
    decoded.set(name, tile);
    while (decoded.size > TILE_CACHE_MAX) {
      const oldest = decoded.keys().next().value;
      if (oldest === undefined) break;
      decoded.delete(oldest);
    }
  };

  const pixel = (at: Coordinate, zoom: number) => {
    const scale = 256 * 2 ** zoom;
    const sin = Math.sin((Math.max(-85, Math.min(85, at.lat)) * Math.PI) / 180);
    return { px: ((at.lon + 180) / 360) * scale, py: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale };
  };

  const heightAtPixel = (zoom: number, gx: number, gy: number): number | null => {
    const tile = decoded.get(key(zoom, Math.floor(gx / 256), Math.floor(gy / 256)));
    if (tile === undefined || tile === null) return null;
    const index = ((gy % 256) * tile.width + (gx % 256)) * tile.channels;
    return tile.data[index]! * 256 + tile.data[index + 1]! + tile.data[index + 2]! / 256 - 32768;
  };

  /** Bilinear height; `null` if a needed tile is missing. */
  const heightAt = (at: Coordinate, zoom: number): number | null => {
    const { px, py } = pixel(at, zoom);
    const x0 = Math.floor(px - 0.5);
    const y0 = Math.floor(py - 0.5);
    const tx = px - 0.5 - x0;
    const ty = py - 0.5 - y0;
    const a = heightAtPixel(zoom, x0, y0);
    const b = heightAtPixel(zoom, x0 + 1, y0);
    const c = heightAtPixel(zoom, x0, y0 + 1);
    const d = heightAtPixel(zoom, x0 + 1, y0 + 1);
    if (a === null || b === null || c === null || d === null) return null;
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  };

  /** Fetch every tile the horizon around `at` needs (with one pixel of margin); `false` when one does not exist. */
  const prepare = async (at: Coordinate, reach: number): Promise<boolean> => {
    const tiles: Array<[number, number, number]> = [];
    for (const [zoom, radius] of [[NEAR_ZOOM, NEAR_REACH_M + 200], [FAR_ZOOM, reach + 200]] as const) {
      const dLat = radius / 111_320;
      const dLon = radius / (111_320 * Math.cos((at.lat * Math.PI) / 180));
      const low = pixel({ lat: at.lat - dLat, lon: at.lon - dLon }, zoom);
      const high = pixel({ lat: at.lat + dLat, lon: at.lon + dLon }, zoom);
      for (let x = Math.floor((low.px - 2) / 256); x <= Math.floor((high.px + 2) / 256); x += 1) {
        for (let y = Math.floor((high.py - 2) / 256); y <= Math.floor((low.py + 2) / 256); y += 1) tiles.push([zoom, x, y]);
      }
    }
    for (let start = 0; start < tiles.length; start += 8) {
      await Promise.all(tiles.slice(start, start + 8).map(([zoom, x, y]) => load(zoom, x, y)));
    }
    // Every tile the horizon reads must be there: a hole would read as open sky.
    return tiles.every(([zoom, x, y]) => decoded.get(key(zoom, x, y)) !== null && decoded.has(key(zoom, x, y)));
  };

  const sampler: HeightSampler = (at, distance) => heightAt(at, distance <= NEAR_REACH_M ? NEAR_ZOOM : FAR_ZOOM);
  return { prepare, sampler };
}

export interface HorizonFile {
  readonly version: 1;
  readonly builtAt: string;
  readonly source: string;
  readonly places: Record<string, ViewpointHorizon & { readonly eye: number }>;
}

function angleBetween(first: number, second: number): number {
  return Math.abs(((first - second) % 360 + 540) % 360 - 180);
}

/**
 * The answer key: for each viewpoint whose mapper gave a direction, does the
 * terrain rule (tag hidden) call that direction a view, and how often does it
 * wrongly call the opposite and side directions one?
 */
export function checkAgainstTags(places: Record<string, ViewpointHorizon>): { readonly agree: number; readonly tagged: number; readonly wrong: number; readonly away: number } {
  let agree = 0;
  let tagged = 0;
  let wrong = 0;
  let away = 0;
  for (const view of Object.values(places)) {
    const marks = [...(view.dir ?? []), ...(view.arc ?? []).map(([from, to]) => (from + ((to - from + 360) % 360) / 2) % 360)];
    if (marks.length === 0) continue;
    const terrainOnly: ViewpointHorizon = { h: view.h, n: view.n, f: view.f };
    const tagOnly: ViewpointHorizon = { ...terrainOnly, ...(view.dir ? { dir: view.dir } : {}), ...(view.arc ? { arc: view.arc } : {}) };
    for (const mark of marks) {
      tagged += 1;
      if (facesAzimuth(terrainOnly, mark).faces) agree += 1;
    }
    for (const turn of [90, 180, 270]) {
      const other = (marks[0]! + turn) % 360;
      // A direction the mapper's own tag covers is not "away".
      if (facesAzimuth(tagOnly, other).faces || marks.some((mark) => angleBetween(mark, other) <= 60)) continue;
      away += 1;
      if (facesAzimuth(terrainOnly, other).faces) wrong += 1;
    }
  }
  return { agree, tagged, wrong, away };
}

function printCheck(places: Record<string, ViewpointHorizon>): void {
  const { agree, tagged, wrong, away } = checkAgainstTags(places);
  const share = (part: number, whole: number) => (whole === 0 ? "n/a" : `${Math.round((100 * part) / whole)}%`);
  process.stderr.write(`terrain rule vs mappers' directions: agrees ${agree}/${tagged} (${share(agree, tagged)}), `
    + `wrongly calls ${wrong}/${away} other directions a view (${share(wrong, away)})\n`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (process.argv.includes("--check")) {
    printCheck((JSON.parse(readFileSync(args.out, "utf8")) as HorizonFile).places);
    return;
  }
  if (args.tiles !== null) mkdirSync(args.tiles, { recursive: true });
  const index = JSON.parse(readFileSync(args.places, "utf8")) as { places?: IndexPlace[] };
  const viewpoints = (index.places ?? []).filter((place) => place.c.includes("viewpoint"));
  // Neighbours share tiles: walk them in map order so the in-memory cache stays warm.
  viewpoints.sort((first, second) => Math.floor(first.at[0] * 5) - Math.floor(second.at[0] * 5) || first.at[1] - second.at[1]);
  const tags = await overpassTags(viewpoints, args.tags);
  const terrain = createTerrain(args.tiles);
  const places: Record<string, ViewpointHorizon & { readonly eye: number }> = {};
  let missing = 0;
  let notViews = 0;
  for (const [position, place] of viewpoints.entries()) {
    const placeTags = tags.get(place.id);
    if (!isAView(placeTags)) {
      notViews += 1;
      continue;
    }
    const at = { lon: place.at[0], lat: place.at[1] };
    const complete = await terrain.prepare(at, HORIZON_REACH_M);
    const measured = complete ? measureHorizon(terrain.sampler, at) : null;
    if (measured === null) {
      missing += 1;
      continue;
    }
    const mapped = parseDirection(placeTags?.["direction"]);
    places[place.id] = { ...measured, ...mapped, ...(isOpenTower(placeTags) ? { tower: true } : {}) };
    if ((position + 1) % 25 === 0) process.stderr.write(`${position + 1}/${viewpoints.length}\n`);
  }
  const file: HorizonFile = {
    version: 1,
    builtAt: new Date().toISOString(),
    source: "AWS Terrain Tiles (Terrarium) z12/z11; OSM direction and tower tags via Overpass",
    places,
  };
  writeFileSync(args.out, JSON.stringify(file));
  process.stderr.write(`wrote ${Object.keys(places).length} horizons (${missing} without terrain, ${notViews} towers that are not a view) to ${args.out}\n`);
  printCheck(places);
}

if (process.argv[1]?.endsWith("build-viewpoint-horizons.ts")) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
