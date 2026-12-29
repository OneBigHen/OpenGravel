import { placeIndexFromEnv } from "@/server/geocoding/place-index";
import { createTileCache } from "@/server/places/name-tile-cache";
import { nameTile, tileAddress } from "@/server/places/name-tiles";
import { createRateLimiter } from "@/server/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// A map view asks for a handful of tiles and a rider pans a lot; the answers are kept.
const limiter = createRateLimiter({ windowMs: 60_000, max: 600 });
const kept = createTileCache(800);

export async function GET(request: Request, context: { params: Promise<{ z: string; x: string; y: string }> }): Promise<Response> {
  const { z, x, y } = await context.params;
  const address = tileAddress(z, x, y);
  if (address === null) return new Response(null, { status: 404 });
  if (limiter.check(request) !== null) return new Response(null, { status: 429, headers: { "retry-after": "30" } });
  const index = placeIndexFromEnv();
  const tile = index === null ? null : kept(index, `${address.z}/${address.x}/${address.y}`, () => nameTile(index, address));
  if (tile === null) return new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
  // Businesses change by the month, not by the ride.
  return new Response(tile, { headers: { "content-type": "application/vnd.mapbox-vector-tile", "cache-control": "public, max-age=86400, stale-while-revalidate=604800" } });
}
