"use client";

import type { RideIntent } from "@/domain/ride/types";

/**
 * The roads the rider asked for often need more time than the usual limit
 * gives them. When such a ride was found, one line says what it has and what it
 * costs, and one tap takes it; once taken, one tap goes back.
 */
export function LongerLine({ intent, offer, onChange }: {
  readonly intent: RideIntent;
  /** The planner's own words for the longer ride it found, or null. */
  readonly offer: string | null;
  readonly onChange: (longer: boolean) => void;
}) {
  const longer = intent.rideBudget === "scenic";
  if (intent.shape !== "destination" || (!longer && offer === null)) return null;
  return (
    <div className="og-next__toll" data-testid="next-longer">
      <span>{longer ? "You gave this ride extra time for its roads." : offer}</span>
      <button type="button" onClick={() => onChange(!longer)}>{longer ? "Shorter" : "Take it"}</button>
    </div>
  );
}
