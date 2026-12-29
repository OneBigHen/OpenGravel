/**
 * Our own road tiles, one at a time, from `OGV_ROADS_ROOT/<version>.pmtiles`
 * (docs/own-map.md step 3). The root is a folder on this server, or the web
 * address of one: then the file stays where it is and is read a piece at a time.
 *
 * The version is in the address, so a tile can be kept for a year. When we
 * cannot answer (no file, a tile we did not build, a read that failed) the phone
 * is sent to OpenFreeMap's copy of the same tile, and that answer is never kept
 * under our name.
 */

import { join } from "node:path";

import { FetchSource, PMTiles, type Header } from "pmtiles";

import { isOpenFreeMapVersion, isRoadTileVersion, openFreeMapTile, tileInside } from "@/application/map/road-tiles";
import { keptArchive } from "@/server/offline/basemap-tiles";
import { createRateLimiter, type RateLimiter } from "@/server/rate-limit";

export interface RoadTileDeps {
  readonly limiter: RateLimiter;
  readonly root: string;
  /** How long to wait for a root on the web before OpenFreeMap answers instead. */
  readonly waitMs?: number;
}

const WAIT_MS = 3_000;
/** After a failed read the web root is left alone this long, so a dead box costs one wait, not one per tile. */
const REST_MS = 30_000;

const onTheWeb = new Map<string, PMTiles>();
const resting = new Map<string, number>();

function webArchive(url: string, waitMs: number): PMTiles {
  let archive = onTheWeb.get(url);
  if (archive === undefined) {
    const remote = new FetchSource(url);
    // Every read gets its own deadline: the header read takes no signal of its own.
    archive = new PMTiles({ getKey: () => url, getBytes: (offset, length, _signal, etag) => remote.getBytes(offset, length, AbortSignal.timeout(waitMs), etag) });
    onTheWeb.set(url, archive);
  }
  return archive;
}

interface Build {
  readonly archive: PMTiles;
  readonly header: Header;
}

async function build(root: string, version: string, waitMs: number): Promise<Build> {
  if (!/^https?:\/\//.test(root)) return keptArchive(join(root, `${version}.pmtiles`));
  const url = `${root.replace(/\/+$/, "")}/${version}.pmtiles`;
  if ((resting.get(url) ?? 0) > Date.now()) throw new Error("resting");
  const archive = webArchive(url, waitMs);
  return { archive, header: await archive.getHeader() };
}

/** Forget a web build that could not be read, and leave it alone for a while. */
function rest(root: string, version: string): void {
  if (!/^https?:\/\//.test(root)) return;
  const url = `${root.replace(/\/+$/, "")}/${version}.pmtiles`;
  if ((resting.get(url) ?? 0) > Date.now()) return;
  onTheWeb.delete(url);
  resting.set(url, Date.now() + REST_MS);
}

// A phone's view is a dozen tiles; a long fast ride asks for a few hundred a minute.
const roadLimiter = createRateLimiter({ windowMs: 60_000, max: 3_000 });

export function roadsRoot(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.OGV_ROADS_ROOT || join(process.cwd(), "data", "roads");
}

export async function handleRoadTile(
  request: Request,
  params: { readonly version: string; readonly z: string; readonly x: string; readonly y: string },
  deps: RoadTileDeps = { limiter: roadLimiter, root: roadsRoot() },
): Promise<Response> {
  const [z, x, y] = [params.z, params.x, params.y].map((value) => (/^\d{1,7}$/.test(value) ? Number(value) : Number.NaN)) as [number, number, number];
  if (!isRoadTileVersion(params.version) || !(z <= 22 && x < 2 ** z && y < 2 ** z)) return new Response("Not a tile", { status: 400 });
  const retry = deps.limiter.check(request);
  if (retry !== null) return new Response("Too many map tile requests", { status: 429, headers: { "retry-after": String(retry), "cache-control": "no-store" } });

  try {
    const { archive, header } = await build(deps.root, params.version, deps.waitMs ?? WAIT_MS);
    const box = { west: header.minLon, south: header.minLat, east: header.maxLon, north: header.maxLat };
    if (z >= header.minZoom && z <= header.maxZoom && tileInside(box, z, x, y)) {
      const tile = await archive.getZxy(z, x, y);
      if (tile !== undefined && tile.data.byteLength > 0) {
        return new Response(tile.data, { headers: { "content-type": "application/x-protobuf", "cache-control": "public, max-age=31536000, immutable" } });
      }
      // Ground our build covers with nothing on it (the road detail layer is mostly empty country): an empty tile, not a failure.
      if (new URL(request.url).searchParams.get("else") === null) return new Response(null, { status: 204, headers: { "cache-control": "public, max-age=86400" } });
    }
  } catch {
    // Theirs stands in, below.
    rest(deps.root, params.version);
  }

  const theirs = new URL(request.url).searchParams.get("else");
  if (theirs === null || !isOpenFreeMapVersion(theirs)) return new Response("No such tile", { status: 404, headers: { "cache-control": "no-store" } });
  return new Response(null, { status: 307, headers: { location: openFreeMapTile(theirs, z, x, y), "cache-control": "no-store" } });
}
