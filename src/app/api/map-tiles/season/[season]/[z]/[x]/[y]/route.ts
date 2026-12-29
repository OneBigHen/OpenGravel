import { isMapSeason } from "@/application/map/seasons";
import { createDailyCap, createRateLimiter } from "@/server/rate-limit";
import { createSeasonTiles, isSeasonTile } from "@/server/map-layers/season-tiles";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// A phone's view is about eight tiles. The daily cap keeps us a polite guest of a free service.
const limiter = createRateLimiter({ windowMs: 60_000, max: 300 });
const dailyCap = createDailyCap(20_000);
const seasonTile = createSeasonTiles(fetch, Date.now, () => dailyCap.take() === null);

/** Nothing to draw here: the aerial photo underneath shows through. */
const nothing = (maxAge: number): Response => new Response(null, { status: 204, headers: { "cache-control": maxAge === 0 ? "no-store" : `public, max-age=${maxAge}` } });

export async function GET(request: Request, context: { params: Promise<{ season: string; z: string; x: string; y: string }> }): Promise<Response> {
  const { season, z, x, y } = await context.params;
  if (!isMapSeason(season) || !isSeasonTile(Number(z), Number(x), Number(y))) return new Response("Not a tile", { status: 400 });
  if (limiter.check(request) !== null) return nothing(0);
  try {
    const picture = await seasonTile(season, Number(z), Number(x), Number(y));
    return picture === null ? nothing(3_600) : new Response(picture, { headers: { "content-type": "image/webp", "cache-control": "public, max-age=86400, stale-while-revalidate=604800" } });
  } catch {
    return nothing(0);
  }
}
