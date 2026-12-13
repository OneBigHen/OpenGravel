/**
 * Curve callouts on the ride ("Tight right · 350 ft").
 *
 * A turn-by-turn list only names intersections. A rider needs the other half:
 * the bend on the same road that tightens after a crest. The route's own line
 * already holds that shape, so the bends are measured from it: resample every
 * 10 m, read how fast the heading turns, and keep only the bends worth a
 * warning (tight or hairpin). Gentle sweepers are the fun part and are never
 * announced: a voice that calls every curve is noise the rider tunes out.
 *
 * A bend that sits on a turn instruction is the turn itself (the card already
 * says "Turn right"), so callers drop bends within {@link MANEUVER_OVERLAP_METERS}
 * of a maneuver.
 */

import type { Coordinate } from "@/domain/ride/types";
import type { UnitSystem } from "@/application/ride-metrics/rider-settings";

export type BendSeverity = "tight" | "hairpin";

export interface Bend {
  /** Where the heading starts turning, metres from the line's start. */
  readonly startMeters: number;
  readonly endMeters: number;
  readonly direction: "left" | "right";
  /** Total heading change through the bend, degrees (always positive). */
  readonly turnDegrees: number;
  /** The tightest radius inside the bend, over a 30 m window. */
  readonly radiusMeters: number;
  readonly severity: BendSeverity;
}

const STEP_METERS = 10;
/** Turning faster than this (≈ 115 m radius) is part of a bend. */
const BEND_RATE_DEG_PER_STEP = 5;
/** A bend must turn at least this much in total to be called out. */
const MIN_TURN_DEGREES = 50;
const TIGHT_RADIUS_METERS = 70;
const HAIRPIN_RADIUS_METERS = 35;
const HAIRPIN_TURN_DEGREES = 120;
/** Bends this close to a turn instruction are that turn. */
export const MANEUVER_OVERLAP_METERS = 60;
/** The card shows a bend this far ahead. */
export const CURVE_SHOW_AHEAD_METERS = 500;
/** The voice speaks a bend inside this distance, once. */
export const CURVE_SPEAK_AHEAD_METERS = 250;

const EARTH_RADIUS_METERS = 6_371_008.8;

function rad(value: number): number {
  return (value * Math.PI) / 180;
}

function distance(a: Coordinate, b: Coordinate): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

function bearing(a: Coordinate, b: Coordinate): number {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return (Math.atan2(y, x) * 180) / Math.PI;
}

function wrap(degrees: number): number {
  return ((degrees + 540) % 360) - 180;
}

/** Points every {@link STEP_METERS} along the line. */
function resample(line: readonly Coordinate[]): Coordinate[] {
  const out: Coordinate[] = [];
  const first = line[0];
  if (first === undefined) return out;
  out.push(first);
  let carried = 0;
  for (let index = 1; index < line.length; index += 1) {
    const a = line[index - 1]!;
    const b = line[index]!;
    const length = distance(a, b);
    if (length === 0) continue;
    let at = STEP_METERS - carried;
    while (at <= length) {
      const t = at / length;
      out.push({ lon: a.lon + (b.lon - a.lon) * t, lat: a.lat + (b.lat - a.lat) * t });
      at += STEP_METERS;
    }
    carried = length - (at - STEP_METERS);
  }
  return out;
}

/** Every tight or hairpin bend on the line, in order. */
export function routeBends(line: readonly Coordinate[]): Bend[] {
  const points = resample(line);
  if (points.length < 4) return [];
  const headings: number[] = [];
  for (let index = 1; index < points.length; index += 1) headings.push(bearing(points[index - 1]!, points[index]!));
  // turn[i]: heading change between step i and i+1, at metre (i + 1) * STEP.
  const turn: number[] = [];
  for (let index = 1; index < headings.length; index += 1) turn.push(wrap(headings[index]! - headings[index - 1]!));

  const bends: Bend[] = [];
  let index = 0;
  while (index < turn.length) {
    const sign = Math.sign(turn[index]!);
    if (Math.abs(turn[index]!) < BEND_RATE_DEG_PER_STEP || sign === 0) { index += 1; continue; }
    let end = index;
    let total = 0;
    let gap = 0;
    // One quiet step inside a bend (a vertex on a straight-ish piece) does not end it.
    for (let probe = index; probe < turn.length; probe += 1) {
      const value = turn[probe]!;
      if (Math.sign(value) === sign && Math.abs(value) >= BEND_RATE_DEG_PER_STEP) {
        end = probe; gap = 0;
      } else if (Math.sign(value) === -sign && Math.abs(value) >= BEND_RATE_DEG_PER_STEP) {
        break;
      } else if (++gap > 1) {
        break;
      }
    }
    for (let probe = index; probe <= end; probe += 1) total += turn[probe]!;
    let tightest = Number.POSITIVE_INFINITY;
    for (let probe = index; probe <= end; probe += 1) {
      let window = 0;
      for (let k = probe; k < Math.min(turn.length, probe + 3); k += 1) window += turn[k]!;
      const swing = Math.abs(rad(window));
      if (swing > 0) tightest = Math.min(tightest, (3 * STEP_METERS) / swing);
    }
    const turnDegrees = Math.abs(total);
    if (turnDegrees >= MIN_TURN_DEGREES && tightest < TIGHT_RADIUS_METERS) {
      bends.push({
        startMeters: (index + 1) * STEP_METERS,
        endMeters: (end + 1) * STEP_METERS,
        direction: total > 0 ? "right" : "left",
        turnDegrees,
        radiusMeters: tightest,
        severity: tightest < HAIRPIN_RADIUS_METERS && turnDegrees >= HAIRPIN_TURN_DEGREES ? "hairpin" : "tight",
      });
    }
    index = end + 1;
  }
  return bends;
}

/** The line's first stretch: a U-turn out of a driveway is not a hairpin. */
const START_QUIET_METERS = 100;
/** Bends the voice speaks: hairpins and the tightest corners. The card shows every tight one. */
export const SPOKEN_RADIUS_METERS = 50;

/** The bends that are not a turn instruction (the card already names those). */
export function bendsBetweenTurns(bends: readonly Bend[], maneuverMeters: readonly number[]): Bend[] {
  return bends.filter((bend) => bend.startMeters >= START_QUIET_METERS && !maneuverMeters.some((at) =>
    at >= bend.startMeters - MANEUVER_OVERLAP_METERS && at <= bend.endMeters + MANEUVER_OVERLAP_METERS));
}

export interface BendAhead {
  readonly bend: Bend;
  readonly inMeters: number;
}

/** The next bend starting within `withinMeters`, or `null`. A bend being ridden is behind the rider. */
export function bendAhead(bends: readonly Bend[], alongMeters: number, withinMeters = CURVE_SHOW_AHEAD_METERS): BendAhead | null {
  if (!Number.isFinite(alongMeters)) return null;
  const next = bends.find((bend) => bend.startMeters >= alongMeters);
  if (next === undefined) return null;
  const inMeters = next.startMeters - alongMeters;
  return inMeters <= withinMeters ? { bend: next, inMeters } : null;
}

/** "Tight right", "Hairpin left". */
export function bendWords(bend: Bend): string {
  return `${bend.severity === "hairpin" ? "Hairpin" : "Tight"} ${bend.direction}`;
}

function spokenDistance(meters: number, units: UnitSystem): string {
  if (units === "metric") return `${Math.max(50, Math.round(meters / 50) * 50)} meters`;
  return `${Math.max(50, Math.round((meters * 3.28084) / 50) * 50)} feet`;
}

/** "Tight right in 300 feet." */
export function spokenBend(ahead: BendAhead, units: UnitSystem): string {
  return ahead.inMeters < 40 ? `${bendWords(ahead.bend)} now.` : `${bendWords(ahead.bend)} in ${spokenDistance(ahead.inMeters, units)}.`;
}

type CurveSpeech = {
  readonly speakText?: (text: string, stillAhead?: (progress: number) => boolean) => unknown;
};

/**
 * Speaks each bend once when it comes inside {@link CURVE_SPEAK_AHEAD_METERS}.
 * `progress` is the matcher's 0–1 route progress; the bends are measured on
 * the same line, so progress × length is the rider's metre.
 */
export function createCurveVoice(line: readonly Coordinate[], maneuverMeters: readonly number[], units: () => UnitSystem) {
  const bends = bendsBetweenTurns(routeBends(line), maneuverMeters)
    .filter((bend) => bend.severity === "hairpin" || bend.radiusMeters < SPOKEN_RADIUS_METERS);
  const turns = [...maneuverMeters].sort((a, b) => a - b);
  let length = 0;
  for (let index = 1; index < line.length; index += 1) length += distance(line[index - 1]!, line[index]!);
  const announced = new Set<number>();
  /** True when it offered a sentence (so a surface line waits for the next fix instead of evicting it). */
  return async (progress: number, speech: CurveSpeech): Promise<boolean> => {
    if (speech.speakText === undefined || bends.length === 0 || !Number.isFinite(progress)) return false;
    const along = progress * length;
    const ahead = bendAhead(bends, along, CURVE_SPEAK_AHEAD_METERS);
    if (ahead === null || announced.has(ahead.bend.startMeters)) return false;
    // A turn comes first: the bend after it is announced once the turn is done.
    if (turns.some((at) => at > along && at < ahead.bend.startMeters - MANEUVER_OVERLAP_METERS)) return false;
    announced.add(ahead.bend.startMeters);
    try {
      // Dropped (and re-offered with a fresh distance) when it waited so long
      // behind a turn cue that the distance it names is no longer true.
      const spoken = await speech.speakText(spokenBend(ahead, units()), (current) => {
        const left = ahead.bend.startMeters - current * length;
        return left >= 0 && ahead.inMeters - left <= STALE_SPOKEN_METERS;
      });
      if (spoken === false) announced.delete(ahead.bend.startMeters);
    } catch {
      // Speech failure must not stop the next GPS fix.
    }
    return true;
  };
}

/** How far the rider may travel while a bend sentence waits before its distance is stale. */
const STALE_SPOKEN_METERS = 60;

/** Keep what was spoken for this ride and route when its GPS engine restarts. */
export function createCurveVoiceCache(units: () => UnitSystem) {
  let current: { readonly key: string; readonly announce: ReturnType<typeof createCurveVoice> } | undefined;
  return (key: string, line: readonly Coordinate[], maneuverMeters: readonly number[]) => {
    // The line is part of the identity: a reroute that reuses a candidate id is a new road.
    const first = line[0], last = line.at(-1);
    key = `${key}|${line.length}|${first?.lon},${first?.lat}|${last?.lon},${last?.lat}`;
    if (current?.key !== key) current = { key, announce: createCurveVoice(line, maneuverMeters, units) };
    return current.announce;
  };
}
