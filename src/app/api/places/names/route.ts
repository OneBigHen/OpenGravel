import { placeIndexFromEnv } from "@/server/geocoding/place-index";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Where our own place file knows the businesses. The map asks this once, and draws the hosted map's names where the answer is no. */
export function GET(): Response {
  const area = placeIndexFromEnv()?.area;
  if (area === undefined) return Response.json({ error: { code: "unavailable", message: "No place file." } }, { status: 503, headers: { "cache-control": "no-store" } });
  return Response.json({ bounds: [area.west, area.south, area.east, area.north] }, { headers: { "cache-control": "public, max-age=3600" } });
}
