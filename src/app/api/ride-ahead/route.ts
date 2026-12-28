import { createApiGuard, guarded } from "@/server/api-guard";
import { handleRideAhead } from "@/server/ride-ahead/handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Asked every few minutes while riding. */
const guard = createApiGuard({ perMinute: 20, maxConcurrent: 6 });

export async function POST(request: Request): Promise<Response> {
  return guarded(guard, request, () => handleRideAhead(request));
}
