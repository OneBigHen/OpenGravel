/**
 * `/api/map-style/day|night`: OpenGravel's basemap looks as MapLibre style
 * documents, for the native ride screen and CarPlay (ride-style.ts). Sources,
 * sprites and glyphs still point at OpenFreeMap; only paint changes here.
 */

import { RIDE_STYLE_BASE, isRideStyleLook, toRideStyle } from "@/infrastructure/map/ride-style";

const DAY_SECONDS = 86_400;

export async function GET(_request: Request, context: { params: Promise<{ look: string }> }): Promise<Response> {
  const { look } = await context.params;
  if (!isRideStyleLook(look)) return Response.json({ error: "unknown look" }, { status: 404 });
  let base: Response;
  try {
    base = await fetch(RIDE_STYLE_BASE[look], { next: { revalidate: DAY_SECONDS }, signal: AbortSignal.timeout(8_000) });
  } catch {
    return Response.json({ error: "base style unreachable" }, { status: 502 });
  }
  if (!base.ok) return Response.json({ error: "base style unavailable" }, { status: 502 });
  let style: unknown;
  try {
    const body: unknown = await base.json();
    if (typeof body !== "object" || body === null || !Array.isArray((body as { layers?: unknown }).layers)) throw new Error("not a style");
    style = toRideStyle(look, body as Record<string, unknown>);
  } catch {
    return Response.json({ error: "base style unreadable" }, { status: 502 });
  }
  return Response.json(style, {
    headers: { "cache-control": `public, max-age=3600, stale-while-revalidate=${DAY_SECONDS}` },
  });
}
