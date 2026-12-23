import { BASIC_ROUTING_BADGE, type RouteCardVm } from "@/application/planner/planner-view-model";
import { METERS_PER_MILE, formatDistance, formatDuration } from "@/application/planner/measurements";
import type { RideSetWords } from "@/application/planner/ride-set";
import type { Coordinate } from "@/domain/ride/types";
import { clockLength, measuredSurface, storedSurface } from "@/ui/next/ride-numbers";
import { rideShape } from "@/ui/next/ride-shape";
import { useMemo } from "react";

export function RideOutline({ line, card }: { readonly line: readonly Coordinate[]; readonly card: RouteCardVm }) {
  const pieces = useMemo(() => rideShape(line, card.surfaceRuns), [line, card.surfaceRuns]);
  return (
    <svg className="og-next__shape" viewBox="0 0 100 100" aria-hidden="true">
      {pieces.map((piece, index) => <path key={index} data-surface={piece.kind} d={piece.path} />)}
    </svg>
  );
}

/** One ride in the set: name, why it is here, its shape, and three numbers. */
export function RideCard({ card, line, words, leaves, warning, chosen, onChoose }: {
  readonly card: RouteCardVm;
  readonly line: readonly Coordinate[];
  readonly words: RideSetWords;
  /** "Leaves tomorrow 9 AM", when it is not now and nothing else on the screen says so. */
  readonly leaves: string | null;
  readonly warning: string | null;
  readonly chosen: boolean;
  readonly onChoose: () => void;
}) {
  // A basic route says how it was made before anything else about it.
  const about = [card.badges.includes(BASIC_ROUTING_BADGE) ? BASIC_ROUTING_BADGE : null, leaves, warning ?? (leaves === null ? words.reason : null)].filter(Boolean).join(" · ");
  const time = clockLength(card.durationSeconds ?? 0);
  const miles = (card.distanceMeters ?? 0) / METERS_PER_MILE;
  // A Library ride keeps the figure its own page showed; nothing measured it again on the way here.
  const dirt = card.publishedSurface === undefined
    ? measuredSurface(card.measurements?.unpavedMi ?? null, card.unknownSurfaceMi) : storedSurface(card.publishedSurface);
  const label = [words.name, formatDuration(card.durationSeconds ?? Number.NaN), formatDistance(card.distanceMeters ?? Number.NaN),
    dirt.value === null ? dirt.unit : `${dirt.value} ${dirt.unit}`, about].filter(Boolean).join(", ");
  return (
    <button type="button" className="og-next__card" data-testid="next-ride-card" data-route-id={card.routeId}
      aria-pressed={chosen} aria-label={label} onClick={onChoose}>
      <span className="og-next__card-text">
        <strong>{words.name}</strong>
        <span data-tone={warning === null ? undefined : "warn"}>{about}</span>
      </span>
      <RideOutline line={line} card={card} />
      <span className="og-next__nums">
        <span><b>{card.durationSeconds === undefined ? card.durationLabel : time.value}</b> {time.unit}</span>
        <span><b>{miles >= 10 ? Math.round(miles) : miles.toFixed(1)}</b> mi</span>
        <span>{dirt.value === null ? null : <b>{dirt.value}</b>} {dirt.unit}</span>
      </span>
    </button>
  );
}
