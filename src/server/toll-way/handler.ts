import type { Coordinate } from "@/domain/ride/types";
import { graphHopperUrlFromEnv } from "@/infrastructure/routing/graphhopper/config";
import { tollWay } from "@/infrastructure/routing/graphhopper/toll-way";

/** A trip with more stops than this is a tour, and nobody is weighing one bridge. */
const MAX_POINTS = 12;

function pointsOf(body: unknown): readonly Coordinate[] | null {
  const raw = typeof body === "object" && body !== null ? (body as { readonly points?: unknown }).points : null;
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > MAX_POINTS) return null;
  const points = (raw as readonly unknown[]).flatMap((pair): Coordinate[] => {
    const [lon, lat] = Array.isArray(pair) ? pair as readonly unknown[] : [];
    return typeof lon === "number" && typeof lat === "number" && Math.abs(lon) <= 180 && Math.abs(lat) <= 90 ? [{ lon, lat }] : [];
  });
  return points.length === raw.length ? points : null;
}

/** `POST /api/toll-way`: `{ points: [[lon, lat], …] }`, answered with a `TollWay`, or `null` when tolls change little or nobody could say. */
export async function handleTollWay(request: Request, fetcher: typeof fetch = fetch): Promise<Response> {
  const points = pointsOf(await request.json().catch(() => null));
  if (points === null) return Response.json({ error: { message: `points must be 2 to ${MAX_POINTS} [lon, lat] pairs.` } }, { status: 400 });
  const answer = await tollWay(graphHopperUrlFromEnv(), points, request.signal, fetcher).catch(() => null);
  return Response.json(answer, { headers: { "cache-control": "private, no-store" } });
}
