/**
 * What the road authorities say about a ready-made line, asked once and
 * remembered between the ride's own page and the planner's Start: Start never
 * leads onto a road reported shut or off-limits unless the rider said so.
 */

import type { LineCheck } from "@/application/route-intelligence/line-check";
import { stoppingNotices } from "@/application/route-intelligence/line-check";
import type { Coordinate, RideIntent } from "@/domain/ride/types";

import { createClientRouteCandidateProvider } from "./client-planning-service";
import { findWayAround, type WayAround } from "./ride-around";

/** `check: null`: this server checks no roads, which is not a failure. */
export type RoadsAnswer = { readonly answered: true; readonly check: LineCheck | null } | { readonly answered: false };

/** Road news older than this is asked again. */
const FRESH_MS = 10 * 60_000;
const REMEMBERED = 12;
/** Five decimals is about a metre: finer than any road record. */
const POINT_SCALE = 100_000;

interface Known {
  readonly at: number;
  readonly answer: Promise<RoadsAnswer>;
  around?: Promise<WayAround | null>;
  accepted?: boolean;
}

const known = new Map<string, Known>();

const pairsOf = (line: readonly Coordinate[]): readonly (readonly [number, number])[] =>
  line.map(({ lon, lat }) => [Math.round(lon * POINT_SCALE) / POINT_SCALE, Math.round(lat * POINT_SCALE) / POINT_SCALE]);

/** Anything else (an older or half-written answer) reads as nobody answering. */
const isLineCheck = (value: unknown): value is LineCheck =>
  typeof value === "object" && value !== null && Array.isArray((value as Partial<LineCheck>).notices);

async function fetchRoads(body: string): Promise<RoadsAnswer> {
  try {
    const response = await fetch("/api/ride-check", { method: "POST", headers: { "content-type": "application/json" }, body });
    if (!response.ok) return { answered: false };
    const check: unknown = await response.json();
    return check === null ? { answered: true, check: null } : isLineCheck(check) ? { answered: true, check } : { answered: false };
  } catch {
    return { answered: false };
  }
}

function entryFor(line: readonly Coordinate[]): Known {
  const key = JSON.stringify({ line: pairsOf(line) });
  const before = known.get(key);
  if (before !== undefined && Date.now() - before.at < FRESH_MS) return before;
  const entry: Known = { at: Date.now(), answer: fetchRoads(key) };
  known.set(key, entry);
  for (const oldest of [...known.keys()].slice(0, -REMEMBERED)) known.delete(oldest);
  // No answer may only be no signal: the next look asks again.
  void entry.answer.then(({ answered }) => { if (!answered && known.get(key) === entry && entry.accepted !== true) known.delete(key); });
  return entry;
}

export function askRoads(line: readonly Coordinate[]): Promise<RoadsAnswer> {
  return entryFor(line).answer;
}

/** When the roads under this line were asked about; `null` when nobody has answered. */
export function roadsAskedAt(line: readonly Coordinate[]): number | null {
  return known.get(JSON.stringify({ line: pairsOf(line) }))?.at ?? null;
}

/** The rider read what may stop this line and chose to ride it as it is. */
export function acceptRoads(line: readonly Coordinate[]): void {
  entryFor(line).accepted = true;
}

export function roadsAccepted(line: readonly Coordinate[]): boolean {
  return entryFor(line).accepted === true;
}

/** Anything here has to be read by the rider before the ride starts. */
export function stops(answer: RoadsAnswer): boolean {
  return !answer.answered || (answer.check !== null && stoppingNotices(answer.check).length > 0);
}

/** A checked way around what stops this line, looked for once. */
export function lookForWayAround(line: readonly Coordinate[], check: LineCheck, intent: RideIntent): Promise<WayAround | null> {
  const entry = entryFor(line);
  entry.around ??= findWayAround({ line, blocks: check.blocks ?? [], intent, signal: AbortSignal.timeout(30_000) }, {
    provider: createClientRouteCandidateProvider(),
    check: async (whole) => { const answer = await askRoads(whole); return answer.answered ? answer.check : null; },
  }).catch(() => null);
  return entry.around;
}

/** For tests. */
export function forgetRoads(): void {
  known.clear();
}
