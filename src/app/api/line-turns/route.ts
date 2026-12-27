/** `/api/line-turns`: the turns and road facts along a line that came without any (`src/server/line-turns`). */

import { createApiGuard, guarded } from "@/server/api-guard";
import { elsewhereFromEnv, lineFacts, parseLine } from "@/server/line-turns/line-turns";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Matching a long ride keeps the router busy for seconds, so few at a time.
const guard = createApiGuard({ perMinute: 12, maxConcurrent: 3 });
const HEADERS = { "cache-control": "private, no-store" };

export async function POST(request: Request): Promise<Response> {
  return guarded(guard, request, async () => {
    const line = parseLine(await request.json().catch(() => null));
    if (line === null) {
      return Response.json({ error: { code: "validation", message: "This line can't be read." } }, { status: 400, headers: HEADERS });
    }
    const facts = await lineFacts(line, { signal: request.signal, elsewhere: elsewhereFromEnv() });
    if (facts === null) {
      return Response.json({ error: { code: "provider-unavailable", message: "The router did not answer." } }, { status: 503, headers: HEADERS });
    }
    // No turns is an answer, not a failure: the ride follows its line without them.
    const { turns, evidence, road } = facts;
    return Response.json({
      evidence,
      ...(road === undefined ? {} : { road: road.map(({ lon, lat }) => [lon, lat]) }),
      ...(turns === null ? { instructions: null } : { instructions: turns.instructions, line: turns.line.map(({ lon, lat }) => [lon, lat]) }),
    }, { headers: HEADERS });
  });
}
