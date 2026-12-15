"use client";

/**
 * "Best time to ride: tomorrow 10 am – 1 pm · dry · feels 52°F at 45 mph ·
 * light wind · no low sun in your eyes", with one tap to leave then.
 *
 * The line sits in the conditions card. It comes out of the fold only when the
 * planned departure is wet or clearly worse than the best window, so a good
 * plan is not nagged. Unknown or dark answers say nothing; a forecast with rain
 * in every daylight hour says that, quietly.
 */

import {
  candidateNear,
  departureInWindow,
  rideWindowWhen,
  rideWindowWhy,
  worthMovingFor,
} from "@/application/weather/ride-window";

import type { RideWindowState } from "./useRideWindow";

export interface BestTimeReading {
  readonly kind: "best" | "now" | "wet";
  readonly title: string;
  readonly detail: string;
  readonly prominent: boolean;
  /** The best hour to leave, when it is not the planned one. */
  readonly leave: { readonly atMs: number; readonly label: string } | null;
}

/** The card's words for this answer and the planned departure, or `null` to stay quiet. */
export function bestTimeReading(
  state: RideWindowState,
  departureMs: number,
  nowMs: number,
  timeZone: string | null,
): BestTimeReading | null {
  if (state.status !== "ready" || !Number.isFinite(departureMs)) return null;
  const { answer, speedMph } = state;
  if (answer.status === "none") {
    return answer.reason === "wet"
      ? { kind: "wet", title: "No dry time to ride in the next 3 days", detail: "Rain is likely somewhere on this ride every daylight hour.", prominent: false, leave: null }
      : null;
  }
  const { best, other } = answer;
  const why = rideWindowWhy(best.best, speedMph);
  if (departureInWindow(best, departureMs)) {
    return { kind: "now", title: "Leaving at the best time", detail: `${why} · best of the next 3 days`, prominent: false, leave: null };
  }
  const also = other === null ? "" : ` · next best ${rideWindowWhen(other, nowMs, timeZone)}`;
  const leaveAt = best.best.departureMs;
  return {
    kind: "best",
    title: `Best time to ride: ${rideWindowWhen(best, nowMs, timeZone)}`,
    detail: `${why}${also}`,
    prominent: worthMovingFor(candidateNear(answer.candidates, departureMs), best.best),
    leave: { atMs: leaveAt, label: `Leave ${rideWindowWhen({ fromMs: leaveAt, toMs: leaveAt }, nowMs, timeZone)}` },
  };
}

function ClockGlyph() {
  return (
    <svg className="og-rider-line__glyph" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
      <circle cx="9" cy="9" r="6.5" />
      <path d="M9 5.2V9l2.6 1.6" />
    </svg>
  );
}

export function BestTimeLine({ reading, onLeave }: { readonly reading: BestTimeReading; readonly onLeave?: ((at: string) => void) | undefined }) {
  const leave = reading.leave;
  return (
    <div className="og-rider-line" data-testid="best-time" data-kind={reading.kind} data-prominent={reading.prominent || undefined}>
      <ClockGlyph />
      <span>
        <strong>{reading.title}</strong> <span className="og-rider-line__detail">{reading.detail}</span>
        {leave === null || onLeave === undefined ? null : (
          <button type="button" className="og-secondary og-rider-line__action" data-testid="best-time-leave" onClick={() => onLeave(new Date(leave.atMs).toISOString())}>
            {leave.label}
          </button>
        )}
      </span>
    </div>
  );
}
