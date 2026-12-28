import { createApiGuard, guarded } from "@/server/api-guard";
import { handleStopsAheadRequest } from "@/server/ride-stops-ahead/handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A riding phone asks at most every 40 seconds. */
const guard = createApiGuard({ perMinute: 12, maxConcurrent: 8 });

export async function POST(request: Request): Promise<Response> {
  return guarded(guard, request, () => handleStopsAheadRequest(request));
}
