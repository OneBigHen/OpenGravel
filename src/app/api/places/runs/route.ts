import { createTomTomPlaceSearch } from "@/infrastructure/geocoding";
import { createApiGuard, guarded } from "@/server/api-guard";
import { handleFoodRunRequest } from "@/server/places/food-runs";
import { defaultPlacesSource } from "@/server/places/handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Each POI run is eight provider searches: keep the per-IP pace gentle.
const guard = createApiGuard({ perMinute: 12, maxConcurrent: 2 });

function tomtom() {
  const key = (process.env["TOMTOM_API_KEY"] ?? process.env["TOMTOM_TRAFFIC_API_KEY"] ?? "").trim();
  return key === "" ? undefined : createTomTomPlaceSearch({ apiKey: key });
}

export async function GET(request: Request): Promise<Response> {
  return guarded(guard, request, async () => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return Response.json({ error: { code: "validation", message: "Malformed query." } }, { status: 400 });
    }
    const result = await handleFoodRunRequest(url, { tomtom: tomtom(), places: await defaultPlacesSource() }, request.signal);
    return Response.json(result.body, { status: result.status, headers: { "cache-control": "private, max-age=300" } });
  });
}
