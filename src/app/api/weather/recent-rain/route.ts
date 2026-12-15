import { createApiGuard, guarded } from "@/server/api-guard";
import { handleRecentRainRequest } from "@/server/weather/recent-rain";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// One upstream call per planned route at most; cached per cell for half an hour.
const guard = createApiGuard({ perMinute: 30, maxConcurrent: 4 });

export async function POST(request: Request): Promise<Response> {
  return guarded(guard, request, () => handleRecentRainRequest(request));
}
