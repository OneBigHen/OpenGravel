import { createApiGuard, guarded } from "@/server/api-guard";
import { handleRideWindowRequest } from "@/server/weather/ride-window";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Same forecast cells as `/api/weather/route` (usually already cached), scored
// for every hour of three days: a planned ride asks once.
const guard = createApiGuard({ perMinute: 20, maxConcurrent: 3 });

export async function POST(request: Request): Promise<Response> {
  return guarded(guard, request, () => handleRideWindowRequest(request));
}
