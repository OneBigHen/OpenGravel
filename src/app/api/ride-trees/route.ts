import { createApiGuard, guarded } from "@/server/api-guard";
import { handleRideTrees } from "@/server/trees/handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A ride asks for about twenty squares at the start and a few a minute after that. */
const guard = createApiGuard({ perMinute: 120, maxConcurrent: 40 });

export async function GET(request: Request): Promise<Response> {
  return guarded(guard, request, () => handleRideTrees(request));
}
