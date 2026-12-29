/**
 * Our own road tiles, one at a time, from `OGV_ROADS_ROOT/<version>.pmtiles`
 * (docs/own-map.md step 3).
 *
 * The version is in the address, so a tile can be kept for a year. When we
 * cannot answer (no file, a tile we did not build, a read that failed) the phone
 * is sent to OpenFreeMap's copy of the same tile, and that answer is never kept
 * under our name.
 */

import { join } from "node:path";

import { isOpenFreeMapVersion, isRoadTileVersion, openFreeMapTile, tileInside } from "@/application/map/road-tiles";
import { keptArchive } from "@/server/offline/basemap-tiles";
import { createRateLimiter, type RateLimiter } from "@/server/rate-limit";

export interface RoadTileDeps {
  readonly limiter: RateLimiter;
  readonly root: string;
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
    const { archive, header } = await keptArchive(join(deps.root, `${params.version}.pmtiles`));
    const box = { west: header.minLon, south: header.minLat, east: header.maxLon, north: header.maxLat };
    if (z >= header.minZoom && z <= header.maxZoom && tileInside(box, z, x, y)) {
      const tile = await archive.getZxy(z, x, y);
      if (tile !== undefined && tile.data.byteLength > 0) {
        return new Response(tile.data, { headers: { "content-type": "application/x-protobuf", "cache-control": "public, max-age=31536000, immutable" } });
      }
    }
  } catch {
    // Theirs stands in, below.
  }

  const theirs = new URL(request.url).searchParams.get("else");
  if (theirs === null || !isOpenFreeMapVersion(theirs)) return new Response("No such tile", { status: 404, headers: { "cache-control": "no-store" } });
  return new Response(null, { status: 307, headers: { location: openFreeMapTile(theirs, z, x, y), "cache-control": "no-store" } });
}
