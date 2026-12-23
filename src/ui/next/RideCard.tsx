import type { RouteCardVm } from "@/application/planner/planner-view-model";
import { METERS_PER_MILE, formatDistance, formatDuration } from "@/application/planner/measurements";
import type { RideSetWords } from "@/application/planner/ride-set";
import { clockLength, measuredSurface, storedSurface } from "@/ui/next/ride-numbers";

/** The map's own mark beside its words: dots are loose road. */
function SurfaceKey({ kind, words }: { readonly kind: "gravel" | null; readonly words: string }) {
  return <span className="og-next__key">{kind === null ? null : <svg viewBox="0 0 34 8" aria-hidden="true"><path d="M4 4h27" /></svg>}{words}</span>;
}

/** One ride in the set: name, two numbers, what is under the wheels and why it is here. */
export function RideCard({ card, words, warning, chosen, onChoose }: {
  readonly card: RouteCardVm;
  readonly words: RideSetWords;
  readonly warning: string | null;
  readonly chosen: boolean;
  readonly onChoose: () => void;
}) {
  const time = clockLength(card.durationSeconds ?? 0);
  const miles = (card.distanceMeters ?? 0) / METERS_PER_MILE;
  // A Library ride keeps the figure its own page showed; nothing measured it again on the way here.
  const dirt = card.publishedSurface === undefined
    ? measuredSurface(card.measurements?.unpavedMi ?? null, card.unknownSurfaceMi) : storedSurface(card.publishedSurface);
  const label = [words.name, formatDuration(card.durationSeconds ?? Number.NaN), formatDistance(card.distanceMeters ?? Number.NaN),
    dirt.value === null ? dirt.unit : `${dirt.value} ${dirt.unit}`, warning ?? words.reason].filter(Boolean).join(", ");
  return (
    <button type="button" className="og-next__card" data-testid="next-ride-card" data-route-id={card.routeId}
      aria-pressed={chosen} aria-label={label} onClick={onChoose}>
      <strong>{words.name}</strong>
      <span className="og-next__nums">
        <span><b>{card.durationSeconds === undefined ? card.durationLabel : time.value}</b> {time.unit}</span>
        <span><b>{miles >= 10 ? Math.round(miles) : miles.toFixed(1)}</b> mi</span>
      </span>
      <span className="og-next__facts">
        <SurfaceKey kind={dirt.value === null ? null : "gravel"} words={dirt.value === null ? dirt.unit : `${dirt.value} ${dirt.unit}`} />
        <span data-tone={warning === null ? undefined : "warn"}>{warning ?? words.reason}</span>
      </span>
    </button>
  );
}
