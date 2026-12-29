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
 * - **Only under a sky known to be open.** The sun is low and in front whether
 *   or not a cloud covers it, and a warning under an overcast sky is plain
 *   wrong (owner, 2026-12-28). `sunShows` asks the coming hour's forecast; with
 *   no answer the voice stays quiet rather than guess.
 * - **Glances stay quiet.** A stretch under a minute is not spoken; the card's
 *   own rule already drops anything under 45 seconds.
 * - **Once per stretch.** A stretch is remembered by its span on the route, so
 *   riding through it (each check measures from the rider's place) is not news.
 * - **Turns come first.** The caller offers this after a bend and before a
 *   surface line, through the same sentence queue.
 */

import type { Coordinate } from "@/domain/ride/types";
import { haversine } from "@/domain/geometry/analysis";
import { sunGlareAlong } from "@/application/weather/sun-glare";

/** Speak when the glare starts within this many seconds. */
export const GLARE_SPEAK_AHEAD_SECONDS = 90;
/** How far ahead of the rider the sun is measured (half an hour at highway pace). */
export const GLARE_LOOK_AHEAD_METERS = 40_000;
/** A stretch shorter than this is a glance, not a warning. */
export const GLARE_MIN_SPOKEN_SECONDS = 60;
/** Measure again after the rider moves this far, or {@link GLARE_RECHECK_MS} passes. */
const GLARE_RECHECK_METERS = 300;
const GLARE_RECHECK_MS = 30_000;
/** A stretch starting within this of one already spoken (or inside it) is the same one. */
const SAME_STRETCH_METERS = 400;

type GlareSpeech = {
  readonly speakText?: (text: string, stillAhead?: (progress: number) => boolean) => unknown;
};

/**
 * "Low sun in your eyes in about a minute, for 4 minutes." `atLeast` when the
 * stretch runs past the measured distance.
 */
export function spokenGlare(startsInSeconds: number, lastsSeconds: number, atLeast = false): string {
  const minutes = Math.max(1, Math.round(lastsSeconds / 60));
  const span = atLeast ? `at least ${minutes} minute${minutes === 1 ? "" : "s"}` : minutes === 1 ? "a minute" : `${minutes} minutes`;
  if (startsInSeconds <= 20) return atLeast || minutes > 1 ? `Low sun in your eyes for ${atLeast ? span : `the next ${span}`}.` : "Low sun in your eyes for the next minute.";
  return `Low sun in your eyes in about a minute, for ${span}.`;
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
export function createGlareVoice(line: readonly Coordinate[], durationSeconds: number, now: () => number, sunShows: (atMs: number, nowMs: number) => boolean) {
  const cumulative: number[] = [0];
  for (let index = 1; index < line.length; index += 1) cumulative.push(cumulative[index - 1]! + haversine(line[index - 1]!, line[index]!));
  const total = cumulative.at(-1) ?? 0;
  const pace = durationSeconds > 0 && total > 0 ? total / durationSeconds : 0;
  /** The spans already spoken, in metres along the route. */
  const announced: { readonly from: number; readonly to: number }[] = [];
  let checked: {
    readonly along: number;
    readonly at: number;
    readonly next: { readonly fromMeters: number; readonly toMeters: number; readonly startMs: number; readonly endMs: number; readonly clipped: boolean } | null;
  } | null = null;

  return async (progress: number, speech: GlareSpeech): Promise<boolean> => {
    if (speech.speakText === undefined || pace <= 0 || line.length < 2 || !Number.isFinite(progress)) return false;
    const along = Math.min(1, Math.max(0, progress)) * total;
    const clock = now();
    if (checked === null || Math.abs(along - checked.along) >= GLARE_RECHECK_METERS || clock - checked.at >= GLARE_RECHECK_MS) {
      const end = Math.min(total, along + GLARE_LOOK_AHEAD_METERS);
      const glare = end - along < 50 ? null : sunGlareAlong({ line: cut(line, cumulative, along, end), departureMs: clock, durationSeconds: (end - along) / pace });
      const first = glare?.ahead[0];
      checked = {
        along,
        at: clock,
        next: first === undefined ? null : {
          fromMeters: along + first.fromMeters,
          toMeters: along + first.toMeters,
          startMs: first.startMs,
          endMs: first.endMs,
          // Runs to the end of what was measured, short of the route's end: it lasts longer.
          clipped: along + first.toMeters >= end - 1 && end < total,
        },
      };
    }
    const next = checked.next;
    if (next === null) return false;
    // Re-timed from the rider's place now, at the route's pace.
    const startsIn = Math.max(0, (next.fromMeters - along) / pace);
    // Already inside it (a ride that starts in the glare): what is left of it.
    const lasts = (next.endMs - next.startMs) / 1000 - Math.max(0, (along - next.fromMeters) / pace);
    if (startsIn > GLARE_SPEAK_AHEAD_SECONDS || lasts < GLARE_MIN_SPOKEN_SECONDS) return false;
    // The same stretch, re-measured from further along (or with the sun a little lower), is not news.
    if (announced.some((span) => next.fromMeters >= span.from - SAME_STRETCH_METERS && next.fromMeters <= span.to + SAME_STRETCH_METERS)) return false;
    // Asked again on the next fix: the clouds may part before the rider is there.
    if (!sunShows(clock + startsIn * 1000, clock)) return false;
    const span = { from: next.fromMeters, to: next.toMeters };
    announced.push(span);
    try {
      // Dropped when the rider is already well into the stretch by the time its turn in the queue comes.
      const spoken = await speech.speakText?.(spokenGlare(startsIn, lasts, next.clipped), (current) => current * total < Math.max(next.fromMeters, along) + 200);
      if (spoken === false) {
        announced.splice(announced.indexOf(span), 1);
        return false;
      }
    } catch {
      // Speech failure must not stop the next GPS fix.
      return false;
    }
    return true;
  };
}

/** Keep what was spoken for this ride and route when its GPS engine restarts. */
export function createGlareVoiceCache(now: () => number = Date.now) {
  let current: { readonly key: string; readonly announce: ReturnType<typeof createGlareVoice> } | undefined;
  return (key: string, line: readonly Coordinate[], durationSeconds: number, sunShows: (atMs: number, nowMs: number) => boolean) => {
    // The line is part of the identity: a reroute that reuses a candidate id is a new road.
    const first = line[0], last = line.at(-1);
    key = `${key}|${line.length}|${first?.lon},${first?.lat}|${last?.lon},${last?.lat}|${Math.round(durationSeconds)}`;
    if (current?.key !== key) current = { key, announce: createGlareVoice(line, durationSeconds, now, sunShows) };
    return current.announce;
  };
}
