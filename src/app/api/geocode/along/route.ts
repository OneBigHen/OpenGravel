import { createApiGuard, guarded } from "@/server/api-guard";
import { handleGeocodeAlong } from "@/server/geocoding/along-search";
import { geocodeDependencies } from "../geocoder";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Asked at every pause in typing, and answered from our own file. */
const guard = createApiGuard({ perMinute: 90, maxConcurrent: 4 });

export async function POST(request: Request): Promise<Response> {
  return guarded(guard, request, () => handleGeocodeAlong(request, geocodeDependencies));
}
