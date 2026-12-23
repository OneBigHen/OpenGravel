import { liveCatalogEntries } from "@/server/community-routes/live-catalog";
import { openingResponse } from "@/server/route-library/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(): Response {
  return openingResponse(liveCatalogEntries());
}
