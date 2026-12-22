import type { RouteCardVm } from "@/application/planner/planner-view-model";
import { METERS_PER_MILE, formatDistance, formatDuration } from "@/application/planner/measurements";
import type { RideSetWords } from "@/application/planner/ride-set";
import type { Coordinate } from "@/domain/ride/types";
import { rideShape } from "@/ui/next/ride-shape";
import { useMemo } from "react";

function clockLength(seconds: number): { readonly value: string; readonly unit: string } {
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? { value: String(minutes), unit: "min" }
    : { value: `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`, unit: "h" };
}

/** Unpaved miles as the card says them. No measurement is "surface unknown", never "all paved". */
function dirtOf(card: RouteCardVm): { readonly value: string | null; readonly unit: string } {
  const miles = card.measurements?.unpavedMi ?? null;
  if (miles === null) return { value: null, unit: "surface unknown" };
  if (miles >= 0.1) return { value: miles >= 10 ? String(Math.round(miles)) : String(miles), unit: "mi gravel" };
  return { value: null, unit: (card.unknownSurfaceMi ?? 1) >= 0.5 ? "paved where known" : "all paved" };
}

export function RideOutline({ line, card }: { readonly line: readonly Coordinate[]; readonly card: RouteCardVm }) {
  const pieces = useMemo(() => rideShape(line, card.surfaceRuns), [line, card.surfaceRuns]);
  return (
    <svg className="og-next__shape" viewBox="0 0 100 100" aria-hidden="true">
      {pieces.map((piece, index) => <path key={index} data-surface={piece.kind} d={piece.path} />)}
    </svg>
  );
}

/** One ride in the set: name, why it is here, its shape, and three numbers. */
export function RideCard({ card, line, words, warning, chosen, onChoose }: {
  readonly card: RouteCardVm;
  readonly line: readonly Coordinate[];
  readonly words: RideSetWords;
  readonly warning: string | null;
  readonly chosen: boolean;
  readonly onChoose: () => void;
}) {
  const time = clockLength(card.durationSeconds ?? 0);
  const miles = (card.distanceMeters ?? 0) / METERS_PER_MILE;
  const dirt = dirtOf(card);
  const label = [words.name, formatDuration(card.durationSeconds ?? Number.NaN), formatDistance(card.distanceMeters ?? Number.NaN),
    dirt.value === null ? dirt.unit : `${dirt.value} miles of gravel or dirt`, warning ?? words.reason].filter(Boolean).join(", ");
  return (
    <button type="button" className="og-next__card" data-testid="next-ride-card" data-route-id={card.routeId}
      aria-pressed={chosen} aria-label={label} onClick={onChoose}>
      <span className="og-next__card-text">
        <strong>{words.name}</strong>
        <span data-tone={warning === null ? undefined : "warn"}>{warning ?? words.reason}</span>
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
