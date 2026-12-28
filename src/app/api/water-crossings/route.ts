import { createApiGuard, guarded } from "@/server/api-guard";
import { handleWaterCrossings } from "@/server/water/handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Asked once when a ride's details are opened. */
const guard = createApiGuard({ perMinute: 30, maxConcurrent: 4 });

export async function POST(request: Request): Promise<Response> {
  return guarded(guard, request, () => handleWaterCrossings(request));
}
