import { createApiGuard, guarded } from "@/server/api-guard";
import { placeIndexFromEnv } from "@/server/geocoding/place-index";
import { loadTownLights } from "@/server/places/dark-sky";
import { createWhatsHere } from "@/server/whats-here/handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// One spot is nine questions: a dozen spots a minute, politely, to free services.
const guard = createApiGuard({ perMinute: 110, maxConcurrent: 40 });
const whatsHere = createWhatsHere({ fetch: (...args) => fetch(...args), now: Date.now, index: () => placeIndexFromEnv(), townLights: () => loadTownLights() });

export async function GET(request: Request): Promise<Response> {
  return guarded(guard, request, async () => {
    const { status, body, keepMs } = await whatsHere(new URL(request.url));
    return Response.json(body, { status, headers: { "cache-control": keepMs === 0 ? "no-store" : `private, max-age=${Math.min(3_600, Math.floor(keepMs / 1000))}` } });
  });
}
