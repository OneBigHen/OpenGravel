import { createApiGuard, guarded } from "@/server/api-guard";
import { handlePassportPlaces } from "@/server/passport/handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const guard = createApiGuard({ perMinute: 20, maxConcurrent: 4 });

export async function GET(request: Request): Promise<Response> {
  return guarded(guard, request, async () => {
    const result = await handlePassportPlaces();
    // An unavailable answer is not worth keeping: the index may be back in a minute.
    return Response.json(result.body, {
      status: result.status,
      headers: { "cache-control": result.body.status === "ok" ? "private, max-age=3600" : "no-store" },
    });
  });
}
