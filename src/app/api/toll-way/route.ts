import { createApiGuard, guarded } from "@/server/api-guard";
import { handleTollWay } from "@/server/toll-way/handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Asked once for each new trip to a place. */
const guard = createApiGuard({ perMinute: 30, maxConcurrent: 4 });

export async function POST(request: Request): Promise<Response> {
  return guarded(guard, request, () => handleTollWay(request));
}
