import { handleRoadTile } from "@/server/maps/road-tiles";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ version: string; z: string; x: string; y: string }> }): Promise<Response> {
  return handleRoadTile(request, await context.params);
}
