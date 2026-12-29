import { placeIndexFromEnv } from "@/server/geocoding/place-index";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Where our own place file knows the businesses. The map asks this once, and draws the hosted map's names where the answer is nowhere. */
export function GET(): Response {
  const area = placeIndexFromEnv()?.area;
  // Having no file is an answer, not a failure: nowhere.
  if (area === undefined) return Response.json({ bounds: null }, { headers: { "cache-control": "no-store" } });
  return Response.json({ bounds: [area.west, area.south, area.east, area.north] }, { headers: { "cache-control": "public, max-age=3600" } });
}
