"use client";

/**
 * The good road coming up in Free Ride, read in one glance: which way, its
 * name, how soon, how it rides. One button; riding on is the other answer.
 */

import { opportunityDirection, opportunityReasons } from "@/application/free-ride/opportunity";
import type { LiveSuggestionCandidate } from "@/application/free-ride/live-suggestions";
import { formatDistance, formatDuration } from "@/application/planner/measurements";
import { formatManeuverDistance } from "@/application/ride-session/ride-focus-view-model";

/** The road's own start is worth saying once the first turn is not already it. */
const STARTS_LATER_METERS = 400;

export function RoadAheadCard({ suggestion, distanceMeters, onTake }: {
  readonly suggestion: LiveSuggestionCandidate;
  /** To the turn, counting down as they ride. */
  readonly distanceMeters: number;
  readonly onTake: () => void;
}) {
  const { road, headingDeltaDegrees } = suggestion;
  const direction = opportunityDirection(headingDeltaDegrees);
  const turnIn = formatManeuverDistance(distanceMeters);
  const ridden = Math.max(0, suggestion.distanceToDecisionMeters - distanceMeters);
  const startsIn = road === undefined ? null : road.awayMeters - ridden;
  const details = [
    ...opportunityReasons(suggestion),
    ...(road === undefined && suggestion.durationSeconds !== undefined ? [formatDuration(Math.max(60, suggestion.durationSeconds))] : []),
    ...(startsIn !== null && startsIn - distanceMeters > STARTS_LATER_METERS ? [`starts in ${formatDistance(startsIn)}`] : []),
  ];
  return (
    <div className="og-ride__road-ahead" data-testid="free-ride-suggestion" role="status">
      <svg viewBox="0 0 24 24" aria-hidden="true" style={{ transform: `rotate(${direction === "ahead" ? 0 : Math.max(-90, Math.min(90, headingDeltaDegrees))}deg)` }}>
        <path d="M12 20V5M5.5 11.5 12 5l6.5 6.5" />
      </svg>
      <p>
        <span className="og-ride__road-ahead-turn" data-testid="free-ride-suggestion-distance">{direction} {turnIn === "now" ? turnIn : `in ${turnIn}`}</span>
        <strong data-testid="free-ride-suggestion-label">{suggestion.label}</strong>
        {details.length === 0 ? null : <span data-testid="free-ride-suggestion-why">{details.join(" · ")}</span>}
      </p>
      <button type="button" className="og-ride__action og-ride__action--primary" data-testid="free-ride-accept-suggestion" onClick={onTake}>Take</button>
    </div>
  );
}
