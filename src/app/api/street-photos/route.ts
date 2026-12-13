import { createApiGuard, guarded } from "@/server/api-guard";
import { handleStreetPhotosRequest } from "@/server/street-photos/mapillary";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const guard = createApiGuard({ perMinute: 60, maxConcurrent: 6 });

export async function GET(request: Request): Promise<Response> {
  return guarded(guard, request, () => handleStreetPhotosRequest(request));
}
