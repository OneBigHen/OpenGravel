import { INDEX_FORMAT } from "@/application/route-library/index-codec";
import { indexResponse } from "@/server/route-library/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { readonly params: Promise<{ readonly version: string }> }): Promise<Response> {
  const { version } = await context.params;
  return indexResponse(version, new URL(request.url).searchParams.get("format") === INDEX_FORMAT);
}
