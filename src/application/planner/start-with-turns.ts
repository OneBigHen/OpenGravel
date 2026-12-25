/**
 * Gives a ride that came as a bare line (a GPX, a ready-made ride) its turns.
 *
 * They are asked for while the rider looks at the ride and joined to it at Start.
 * Start never fails for them: no signal, a slow router or a line it cannot follow
 * leaves the ride exactly as it was, following its line.
 */

import type { GeometryStore } from "@/application/geometry/geometry-store";
import type { LineFacts } from "@/application/planner/line-turns";
import type { PlanningSessionSnapshot } from "@/application/planner/planning-session";
import type { RidePackRecord, RidePackService } from "@/application/offline/ride-pack";
import type { RideHandoffRequest } from "@/application/ride-session/ride-focus-handoff";
import type { GeometryRef } from "@/domain/ride/ids";
import type { Coordinate } from "@/domain/ride/types";
import type { RouteEvidence, RouteInstruction } from "@/domain/route/types";

/** After a miss, looking at the same ride asks again no sooner than this. */
const ASK_AGAIN_MS = 60_000;
/** A long ride takes the router up to about 13 s; Start waits this much of it. */
export const START_WAIT_MS = 6_000;

/** `null` when nobody answered; a line without turns or facts still answers. */
export type FetchLineFacts = (line: readonly Coordinate[]) => Promise<LineFacts | null>;

export interface StartWithTurns {
  /** Asks ahead when the ride on screen has a line and no turns. */
  readonly look: (snapshot: PlanningSessionSnapshot) => void;
  /** Surface and road facts of the ride on screen, from the same question. */
  readonly measure: (geometryRef: GeometryRef) => Promise<RouteEvidence | null>;
  /** The same Start request, with turns when they are known in time. */
  readonly join: (request: RideHandoffRequest) => Promise<RideHandoffRequest>;
}

export function createStartWithTurns(options: {
  readonly geometry: Pick<GeometryStore, "get" | "put">;
  readonly fetchFacts: FetchLineFacts;
  /** Rides kept for no signal: they hold their turns and surface, and are given any found later. */
  readonly kept?: Pick<RidePackService, "keptPackForLine" | "keepFacts">;
  readonly now?: () => string;
  readonly waitMs?: number;
}): StartWithTurns {
  const asked = new Map<GeometryRef, Promise<LineFacts | null>>();
  const missedAt = new Map<GeometryRef, number>();

  function ask(ref: GeometryRef): Promise<LineFacts | null> {
    const known = asked.get(ref);
    if (known !== undefined) return known;
    const answer = (async (): Promise<LineFacts | null> => {
      const payload = (await options.geometry.get(ref))?.payload;
      if (payload?.kind !== "line") return null;
      const line = payload.coordinates;
      const facts = await options.fetchFacts(line).catch(() => null);
      if (facts !== null) void options.kept?.keepFacts(line, facts).catch(() => undefined);
      return facts;
    })().catch(() => null);
    asked.set(ref, answer);
    // A miss may only be no signal: Start, or a later look, asks again.
    void answer.then((facts) => {
      if (facts !== null) return;
      asked.delete(ref);
      missedAt.set(ref, Date.now());
    });
    return answer;
  }

  /** What the phone holds for this line, when the router did not answer. */
  async function keptPack(ref: GeometryRef): Promise<RidePackRecord | null> {
    const payload = (await options.geometry.get(ref))?.payload;
    if (options.kept === undefined || payload?.kind !== "line") return null;
    return options.kept.keptPackForLine(payload.coordinates);
  }

  /** The router's answer, or `null` when it takes longer than Start would wait. */
  async function soon(answer: Promise<LineFacts | null>): Promise<LineFacts | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), options.waitMs ?? START_WAIT_MS); });
    try {
      return await Promise.race([answer, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    look(snapshot) {
      const bundle = snapshot.committedBundle;
      const chosen = bundle?.candidates.find((candidate) => candidate.id === bundle.selectedRouteId);
      if (chosen === undefined || chosen.instructions !== undefined || chosen.hike !== undefined) return;
      if (Date.now() - (missedAt.get(chosen.geometryRef) ?? -Infinity) < ASK_AGAIN_MS) return;
      void ask(chosen.geometryRef);
    },
    // One bar of signal can hang for a minute: what is on the phone is shown first.
    async measure(ref) {
      const answer = ask(ref);
      return (await soon(answer))?.evidence ?? (await keptPack(ref).catch(() => null))?.evidence ?? (await answer)?.evidence ?? null;
    },
    async join(request) {
      if (request.instructions !== undefined || request.routeGeometryRef === null) return request;
      try {
        const turns = (await soon(ask(request.routeGeometryRef)))?.turns ?? (await keptPack(request.routeGeometryRef))?.turns;
        if (turns === undefined) return request;
        // The line gained a point at each turn, so it is kept as its own line.
        const stored = await options.geometry.put(
          { kind: "line", coordinates: turns.line },
          { kind: "route", now: (options.now ?? ((): string => new Date().toISOString()))() },
        );
        return { ...request, routeGeometryRef: stored.geometryRef, instructions: turns.instructions };
      } catch {
        return request;
      }
    },
  };
}

export function roadCoordinates(value: unknown): readonly Coordinate[] | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const line = (value as readonly unknown[]).map((pair) => (Array.isArray(pair) ? { lon: Number(pair[0]), lat: Number(pair[1]) } : null));
  return line.every((point) => point !== null && Number.isFinite(point.lon) && Number.isFinite(point.lat)) ? (line as Coordinate[]) : null;
}

/** `/api/line-turns`; no answer is `null`, and turns that are not whole are none. */
export async function fetchLineFacts(line: readonly Coordinate[], fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<LineFacts | null> {
  const response = await fetcher("/api/line-turns", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ line: line.map(({ lon, lat }) => [lon, lat]) }),
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) return null;
  const body = (await response.json()) as { readonly instructions?: unknown; readonly line?: unknown; readonly evidence?: unknown };
  const points = roadCoordinates(body.line);
  return {
    turns: points === null || !Array.isArray(body.instructions) || body.instructions.length === 0
      ? null : { line: points, instructions: body.instructions as readonly RouteInstruction[] },
    evidence: typeof body.evidence === "object" && body.evidence !== null && !Array.isArray(body.evidence) ? (body.evidence as RouteEvidence) : null,
  };
}

const REMEMBERED_LINES = 4;

/**
 * One question per line for the whole page. A page that opens slowly can build
 * the planner twice, and each one asked about the same ride. A miss is not
 * remembered: it may only be no signal.
 */
export function askOncePerLine(fetchFacts: FetchLineFacts): FetchLineFacts {
  const answers = new Map<string, Promise<LineFacts | null>>();
  return (line) => {
    const key = JSON.stringify(line.map(({ lon, lat }) => [lon, lat]));
    const known = answers.get(key);
    if (known !== undefined) return known;
    const answer = fetchFacts(line);
    const forget = (): void => { if (answers.get(key) === answer) answers.delete(key); };
    answers.set(key, answer);
    for (const oldest of [...answers.keys()].slice(0, -REMEMBERED_LINES)) answers.delete(oldest);
    answer.then((facts) => { if (facts === null) forget(); }, forget);
    return answer;
  };
}
