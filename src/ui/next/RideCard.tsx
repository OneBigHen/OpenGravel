import type { RouteCardVm } from "@/application/planner/planner-view-model";
import { METERS_PER_MILE, formatDistance, formatDuration } from "@/application/planner/measurements";
import type { RideSetWords } from "@/application/planner/ride-set";
import { clockLength, measuredSurface, storedSurface } from "@/ui/next/ride-numbers";

/** What is under the wheels, in words. A Library ride keeps the figure its own page showed. */
export function surfaceLine(card: RouteCardVm): string {
  const dirt = card.publishedSurface === undefined
    ? measuredSurface(card.measurements?.unpavedMi ?? null, card.unknownSurfaceMi) : storedSurface(card.publishedSurface);
  return dirt.value === null ? dirt.unit : `${dirt.value} ${dirt.unit}`;
}

/** The ride from start to finish as one strip. A stretch nobody measured stays a gap, never pavement. */
function RoadStrip({ card }: { readonly card: RouteCardVm }) {
  const runs = card.surfaceRuns?.length ? card.surfaceRuns : [{ kind: "unknown" as const, from: 0, to: 1 }];
  return (
    <svg className="og-next__strip" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true">
      {runs.map((run) => <path key={`${run.kind}${run.from}`} data-surface={run.kind} d={`M${run.from * 100} 2H${run.to * 100}`} />)}
    </svg>
  );
}

/** One ride in the row: how long, how far, and where its gravel is. The rides stand side by side to be compared. */
export function RideCard({ card, words, warning, chosen, onChoose }: {
  readonly card: RouteCardVm;
  readonly words: RideSetWords;
  readonly warning: string | null;
  readonly chosen: boolean;
  readonly onChoose: () => void;
}) {
  const time = clockLength(card.durationSeconds ?? 0);
  const miles = (card.distanceMeters ?? 0) / METERS_PER_MILE;
  const label = [words.name, words.via, formatDuration(card.durationSeconds ?? Number.NaN), formatDistance(card.distanceMeters ?? Number.NaN),
    surfaceLine(card), warning ?? words.reason].filter(Boolean).join(", ");
  return (
    <button type="button" className="og-next__card" data-testid="next-ride-card" data-route-id={card.routeId}
      aria-pressed={chosen} aria-label={label} onClick={onChoose}>
      <span className="og-next__nums">
        <span><b>{card.durationSeconds === undefined ? card.durationLabel : time.value}</b> {time.unit}</span>
        <span>{miles >= 10 ? Math.round(miles) : miles.toFixed(1)} mi</span>
      </span>
      <RoadStrip card={card} />
    </button>
  );
}
