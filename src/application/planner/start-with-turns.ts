/**
 * Gives a ride that came as a bare line (a GPX, a ready-made ride) its turns.
 *
 * They are asked for while the rider looks at the ride and joined to it at Start.
 * Start never fails for them: no signal, a slow router or a line it cannot follow
 * leaves the ride exactly as it was, following its line.
 */

import type { GeometryStore } from "@/application/geometry/geometry-store";
import type { LineTurns } from "@/application/planner/line-turns";
import type { PlanningSessionSnapshot } from "@/application/planner/planning-session";
import type { RidePackService } from "@/application/offline/ride-pack";
import type { RideHandoffRequest } from "@/application/ride-session/ride-focus-handoff";
import type { GeometryRef } from "@/domain/ride/ids";
import type { Coordinate } from "@/domain/ride/types";
import type { RouteInstruction } from "@/domain/route/types";

/** After a miss, looking at the same ride asks again no sooner than this. */
const ASK_AGAIN_MS = 60_000;
/** A long ride takes the router up to about 13 s; Start waits this much of it. */
export const START_WAIT_MS = 6_000;

export type FetchLineTurns = (line: readonly Coordinate[]) => Promise<LineTurns | null>;

export interface StartWithTurns {
  /** Asks ahead when the ride on screen has a line and no turns. */
  readonly look: (snapshot: PlanningSessionSnapshot) => void;
  /** The same Start request, with turns when they are known in time. */
  readonly join: (request: RideHandoffRequest) => Promise<RideHandoffRequest>;
}

export function createStartWithTurns(options: {
  readonly geometry: Pick<GeometryStore, "get" | "put">;
  readonly fetchTurns: FetchLineTurns;
  /** Rides kept for no signal: they hold their turns, and are given any found later. */
  readonly kept?: Pick<RidePackService, "keptPackForLine" | "keepTurns">;
  readonly now?: () => string;
  readonly waitMs?: number;
}): StartWithTurns {
  const asked = new Map<GeometryRef, Promise<LineTurns | null>>();
  const missedAt = new Map<GeometryRef, number>();

  function ask(ref: GeometryRef): Promise<LineTurns | null> {
    const known = asked.get(ref);
    if (known !== undefined) return known;
    const answer = (async (): Promise<LineTurns | null> => {
      const payload = (await options.geometry.get(ref))?.payload;
      if (payload?.kind !== "line") return null;
      const line = payload.coordinates;
      const turns = await options.fetchTurns(line).catch(() => null);
      if (turns !== null) void options.kept?.keepTurns(line, turns).catch(() => undefined);
      return turns;
    })().catch(() => null);
    asked.set(ref, answer);
    // A miss may only be no signal: Start, or a later look, asks again.
    void answer.then((turns) => {
      if (turns !== null) return;
      asked.delete(ref);
      missedAt.set(ref, Date.now());
    });
    return answer;
  }

  /** What the phone holds for this line, when the router did not answer. */
  async function keptTurns(ref: GeometryRef): Promise<LineTurns | null> {
    const payload = (await options.geometry.get(ref))?.payload;
    if (options.kept === undefined || payload?.kind !== "line") return null;
    return (await options.kept.keptPackForLine(payload.coordinates))?.turns ?? null;
  }

  return {
    look(snapshot) {
      const bundle = snapshot.committedBundle;
      const chosen = bundle?.candidates.find((candidate) => candidate.id === bundle.selectedRouteId);
      if (chosen === undefined || chosen.instructions !== undefined || chosen.hike !== undefined) return;
      if (Date.now() - (missedAt.get(chosen.geometryRef) ?? -Infinity) < ASK_AGAIN_MS) return;
      void ask(chosen.geometryRef);
    },
    async join(request) {
      if (request.instructions !== undefined || request.routeGeometryRef === null) return request;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), options.waitMs ?? START_WAIT_MS); });
      try {
        const turns = await Promise.race([ask(request.routeGeometryRef), late]) ?? await keptTurns(request.routeGeometryRef);
        if (turns === null) return request;
        // The line gained a point at each turn, so it is kept as its own line.
        const stored = await options.geometry.put(
          { kind: "line", coordinates: turns.line },
          { kind: "route", now: (options.now ?? ((): string => new Date().toISOString()))() },
        );
        return { ...request, routeGeometryRef: stored.geometryRef, instructions: turns.instructions };
      } catch {
        return request;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

function coordinates(value: unknown): readonly Coordinate[] | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const line = (value as readonly unknown[]).map((pair) => (Array.isArray(pair) ? { lon: Number(pair[0]), lat: Number(pair[1]) } : null));
  return line.every((point) => point !== null && Number.isFinite(point.lon) && Number.isFinite(point.lat)) ? (line as Coordinate[]) : null;
}

/** `/api/line-turns`; anything but a full answer is `null`. */
export async function fetchLineTurns(line: readonly Coordinate[], fetcher: typeof fetch = fetch): Promise<LineTurns | null> {
  const response = await fetcher("/api/line-turns", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ line: line.map(({ lon, lat }) => [lon, lat]) }),
  });
  if (!response.ok) return null;
  const body = (await response.json()) as { readonly instructions?: unknown; readonly line?: unknown };
  const points = coordinates(body.line);
  if (points === null || !Array.isArray(body.instructions) || body.instructions.length === 0) return null;
  return { line: points, instructions: body.instructions as readonly RouteInstruction[] };
}
