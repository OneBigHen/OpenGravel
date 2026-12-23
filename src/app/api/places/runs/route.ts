import { createTomTomPlaceSearch } from "@/infrastructure/geocoding";
import { createApiGuard, guarded } from "@/server/api-guard";
import { placeIndexFromEnv } from "@/server/geocoding/place-index";
import { handleFoodRunRequest } from "@/server/places/food-runs";
import { defaultPlacesSource } from "@/server/places/handler";
import { loadTownLights } from "@/server/places/dark-sky";
import { loadOverlookSpots } from "@/server/places/sunset-overlooks";
import { forecastSource } from "@/server/weather/route-weather";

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
    const kind = url.searchParams.get("kind");
    const result = await handleFoodRunRequest(url, {
      index: () => placeIndexFromEnv(),
      tomtom: tomtom(),
      places: await defaultPlacesSource(),
      overlooks: () => loadOverlookSpots(),
      townLights: () => loadTownLights(),
      forecast: forecastSource(),
    }, request.signal);
    // A sunset or sunrise answer turns over with the sun: no browser cache for it.
    const cache = kind === "sunset" || kind === "sunrise" || kind === "dark-sky" ? "no-store" : "private, max-age=300";
    return Response.json(result.body, { status: result.status, headers: { "cache-control": cache } });
  });
}
