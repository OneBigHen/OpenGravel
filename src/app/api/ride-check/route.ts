import { createApiGuard, guarded } from "@/server/api-guard";
import { handleRideCheck } from "@/server/ride-check/handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Asked once when a ready-made ride is opened. */
const guard = createApiGuard({ perMinute: 30, maxConcurrent: 4 });

export async function POST(request: Request): Promise<Response> {
  return guarded(guard, request, () => handleRideCheck(request));
}
