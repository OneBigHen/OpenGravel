import type { RoadAuthorityCoordinator } from "@/application/route-intelligence/coordinator";
import { lineCheckOf } from "@/application/route-intelligence/line-check";
import { boundingBoxOf, padBox } from "@/domain/geometry/line-index";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import { roadAuthorityFromEnv } from "@/server/planning/road-authority";

const MAX_POINTS = 20_000;
const MAX_BYTES = 1_000_000;
/** Longer than any ride, short enough that a made-up line cannot fill the memory. */
const MAX_METERS = 10_000_000;
/** Reaches a road beside the line without asking for the next county. */
const PAD_METERS = 250;
/** Nobody is waiting to ride on this answer, so a cold feed gets its own time. */
const DEADLINE_MS = 12_000;

export interface RideCheckDependencies {
  readonly coordinator?: RoadAuthorityCoordinator | null;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

function refuse(status: number, message: string): Response {
  return Response.json({ error: { message } }, { status, headers: { "cache-control": "no-store" } });
}

function pointOf(value: unknown): Coordinate | null {
  if (!Array.isArray(value)) return null;
  const [lon, lat] = value as readonly unknown[];
  return typeof lon === "number" && typeof lat === "number" && Math.abs(lon) <= 180 && Math.abs(lat) <= 90 ? { lon, lat } : null;
}

/** `POST /api/ride-check`: `{ line: [[lon, lat], …] }`, answered with a `LineCheck`, or `null` where no road is checked. */
export async function handleRideCheck(request: Request, dependencies: RideCheckDependencies = {}): Promise<Response> {
  const text = await request.text().catch(() => "");
  if (text.length > MAX_BYTES) return refuse(413, "The ride's line is too long to check.");
  let line: readonly (Coordinate | null)[];
  try {
    const raw = (JSON.parse(text) as { readonly line?: unknown } | null)?.line;
    line = Array.isArray(raw) && raw.length >= 2 && raw.length <= MAX_POINTS ? raw.map(pointOf) : [];
  } catch {
    line = [];
  }
  if (line.length < 2 || line.some((point) => point === null)) return refuse(400, `line must be 2 to ${MAX_POINTS} [lon, lat] points.`);

  const route = line as readonly Coordinate[];
  let meters = 0;
  for (let index = 1; index < route.length; index += 1) meters += haversine(route[index - 1]!, route[index]!);
  if (meters > MAX_METERS) return refuse(413, "The ride's line is too long to check.");

  const coordinator = dependencies.coordinator === undefined ? roadAuthorityFromEnv(dependencies.env ?? process.env) : dependencies.coordinator;
  // Nothing failed: this server checks no roads, and the page says "not checked".
  if (coordinator === null) return Response.json(null, { headers: { "cache-control": "no-store" } });
  const assessment = await coordinator.assess(padBox(boundingBoxOf(route), PAD_METERS), request.signal, { deadlineMs: DEADLINE_MS });
  return Response.json(lineCheckOf(assessment.evaluate(route), route), { headers: { "cache-control": "private, no-store" } });
}
