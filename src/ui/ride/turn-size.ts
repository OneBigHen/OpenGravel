/**
 * How big the turn card is (the redesigned ride screen). Far from a turn the
 * card is one line, so the rider sees road; close to it the card is large.
 * "Close" is 500 m or 25 seconds away, whichever comes first at the rider's
 * speed. Once large it stays large until the next turn is clearly far off, so a
 * wobbling fix never makes the card jump.
 */
export type TurnSize = "small" | "large";

const NEAR_METERS = 500;
const NEAR_SECONDS = 25;
const STAY_LARGE = 1.3;

const AT_METERS = 220;
const AT_SECONDS = 9;
/** The last stretch before a turn, where the road through it matters more than any shop beside it. In a town every turn is near: a wider reach would hide the town. */
export function atTurn(distanceMeters: number, speedMps: number | null, now: boolean): boolean {
  return Number.isFinite(distanceMeters) && distanceMeters <= Math.max(AT_METERS, (speedMps ?? 0) * AT_SECONDS) * (now ? STAY_LARGE : 1);
}

export function turnSize(distanceMeters: number, speedMps: number | null, now: TurnSize): TurnSize {
  // A distance nobody measured is not "far".
  if (!Number.isFinite(distanceMeters)) return "large";
  const near = Math.max(NEAR_METERS, (speedMps ?? 0) * NEAR_SECONDS);
  return distanceMeters <= near * (now === "large" ? STAY_LARGE : 1) ? "large" : "small";
}
