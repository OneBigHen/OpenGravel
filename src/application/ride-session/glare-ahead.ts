/**
 * "Low sun in your eyes in about a minute, for 4 minutes": the spoken warning
 * on the ride, about a minute before the low sun sits in front of the rider.
 *
 * The planner's card says where the glare will be for the planned departure;
 * on the ride the clock is the real one, so this measures again from where the
 * rider is now: the next stretch of the route line, at the route's own pace,
 * against the sun's real position (the same NOAA geometry and rules as the
 * card). Each stretch is spoken once.
 *
 * Honest limits, on purpose:
 *
 * - **Geometry, not weather.** The sun is low and in front whether or not a
 *   cloud covers it, so the words say where the sun is, never that it will be
 *   blinding.
 * - **Glances stay quiet.** A stretch under a minute is not spoken; the card's
 *   own rule already drops anything under 45 seconds.
 * - **Turns come first.** The caller offers this after a bend and before a
 *   surface line, through the same sentence queue.
 */

import type { Coordinate } from "@/domain/ride/types";
import { haversine } from "@/domain/geometry/analysis";
import { sunGlareAlong } from "@/application/weather/sun-glare";

/** Speak when the glare starts within this many seconds. */
export const GLARE_SPEAK_AHEAD_SECONDS = 90;
/** How far ahead of the rider the sun is measured. */
export const GLARE_LOOK_AHEAD_METERS = 15_000;
/** A stretch shorter than this is a glance, not a warning. */
export const GLARE_MIN_SPOKEN_SECONDS = 60;
/** Measure again after the rider moves this far, or {@link GLARE_RECHECK_MS} passes. */
const GLARE_RECHECK_METERS = 300;
const GLARE_RECHECK_MS = 30_000;
/** Two stretches that start this close on the route are the same one. */
const SAME_STRETCH_METERS = 400;

type GlareSpeech = {
  readonly speakText?: (text: string, stillAhead?: (progress: number) => boolean) => unknown;
};

/** "Low sun in your eyes in about a minute, for 4 minutes." */
export function spokenGlare(startsInSeconds: number, lastsSeconds: number): string {
  const minutes = Math.max(1, Math.round(lastsSeconds / 60));
  if (startsInSeconds <= 20) return minutes === 1 ? "Low sun in your eyes for the next minute." : `Low sun in your eyes for the next ${minutes} minutes.`;
  return `Low sun in your eyes in about a minute, for ${minutes === 1 ? "a minute" : `${minutes} minutes`}.`;
}

/** The part of `line` from `fromMeters` to `toMeters` along it. */
function cut(line: readonly Coordinate[], cumulative: readonly number[], fromMeters: number, toMeters: number): Coordinate[] {
  const at = (meters: number): Coordinate => {
    let index = 1;
    while (index < cumulative.length - 1 && cumulative[index]! < meters) index += 1;
    const a = line[index - 1]!;
    const b = line[index]!;
    const span = cumulative[index]! - cumulative[index - 1]!;
    const share = span <= 0 ? 0 : Math.min(1, Math.max(0, (meters - cumulative[index - 1]!) / span));
    return { lon: a.lon + (b.lon - a.lon) * share, lat: a.lat + (b.lat - a.lat) * share };
  };
  const inside = line.filter((_, index) => cumulative[index]! > fromMeters && cumulative[index]! < toMeters);
  return [at(fromMeters), ...inside, at(toMeters)];
}

/**
 * Speaks each low-sun stretch once, about a minute before the rider reaches it.
 * `progress` is the matcher's 0–1 route progress; `durationSeconds` is the
 * route's planned time, which sets the pace; `now` is the real clock.
 * Resolves true when it offered a sentence (so a surface line waits).
 */
export function createGlareVoice(line: readonly Coordinate[], durationSeconds: number, now: () => number) {
  const cumulative: number[] = [0];
  for (let index = 1; index < line.length; index += 1) cumulative.push(cumulative[index - 1]! + haversine(line[index - 1]!, line[index]!));
  const total = cumulative.at(-1) ?? 0;
  const pace = durationSeconds > 0 && total > 0 ? total / durationSeconds : 0;
  const announced: number[] = [];
  let checked: { readonly along: number; readonly at: number; readonly next: { readonly fromMeters: number; readonly startMs: number; readonly endMs: number } | null } | null = null;

  return async (progress: number, speech: GlareSpeech): Promise<boolean> => {
    if (speech.speakText === undefined || pace <= 0 || line.length < 2 || !Number.isFinite(progress)) return false;
    const along = Math.min(1, Math.max(0, progress)) * total;
    const clock = now();
    if (checked === null || Math.abs(along - checked.along) >= GLARE_RECHECK_METERS || clock - checked.at >= GLARE_RECHECK_MS) {
      const end = Math.min(total, along + GLARE_LOOK_AHEAD_METERS);
      const glare = end - along < 50 ? null : sunGlareAlong({ line: cut(line, cumulative, along, end), departureMs: clock, durationSeconds: (end - along) / pace });
      const first = glare?.ahead[0];
      checked = { along, at: clock, next: first === undefined ? null : { fromMeters: along + first.fromMeters, startMs: first.startMs, endMs: first.endMs } };
    }
    const next = checked.next;
    if (next === null) return false;
    // Re-timed from the rider's place now, at the route's pace.
    const startsIn = Math.max(0, (next.fromMeters - along) / pace);
    // Already inside it (a ride that starts in the glare): what is left of it.
    const lasts = (next.endMs - next.startMs) / 1000 - Math.max(0, (along - next.fromMeters) / pace);
    if (startsIn > GLARE_SPEAK_AHEAD_SECONDS || lasts < GLARE_MIN_SPOKEN_SECONDS) return false;
    if (announced.some((start) => Math.abs(start - next.fromMeters) < SAME_STRETCH_METERS)) return false;
    announced.push(next.fromMeters);
    try {
      // Dropped when the rider is already well into the stretch by the time its turn in the queue comes.
      const spoken = await speech.speakText?.(spokenGlare(startsIn, lasts), (current) => current * total < next.fromMeters + 200);
      if (spoken === false) announced.splice(announced.indexOf(next.fromMeters), 1);
    } catch {
      // Speech failure must not stop the next GPS fix.
    }
    return true;
  };
}

/** Keep what was spoken for this ride and route when its GPS engine restarts. */
export function createGlareVoiceCache(now: () => number = Date.now) {
  let current: { readonly key: string; readonly announce: ReturnType<typeof createGlareVoice> } | undefined;
  return (key: string, line: readonly Coordinate[], durationSeconds: number) => {
    // The line is part of the identity: a reroute that reuses a candidate id is a new road.
    const first = line[0], last = line.at(-1);
    key = `${key}|${line.length}|${first?.lon},${first?.lat}|${last?.lon},${last?.lat}|${Math.round(durationSeconds)}`;
    if (current?.key !== key) current = { key, announce: createGlareVoice(line, durationSeconds, now) };
    return current.announce;
  };
}
