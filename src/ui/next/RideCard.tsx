import { useMemo } from "react";
import type { Coordinate } from "@/domain/ride/types";
import { rideShape } from "@/ui/next/ride-shape";
import type { KeptVerdict } from "@/application/planner/keep-stretch";
import { shortFit, type HomeFit } from "@/application/planner/home-by";
import type { RouteCardVm } from "@/application/planner/planner-view-model";
import { formatDistance, formatDuration } from "@/application/planner/measurements";
import type { RideSetWords, RoadTaste } from "@/application/planner/ride-set";
import { milesWords, surfaceVerdict, unknownMilesWords } from "@/application/planner/surface-facts";
import { KEPT_SHORT } from "@/ui/next/KeepStretch";
import { clockLength, measuredSurface, storedSurface } from "@/ui/next/ride-numbers";

/** What is under the wheels, in words. A Library ride keeps the figure its own page showed. */
export function surfaceLine(card: RouteCardVm): string {
  const dirt = card.publishedSurface === undefined ? measuredSurface(card.surfaceMeters) : storedSurface(card.publishedSurface);
  return dirt.value === null ? dirt.unit : `${dirt.value} ${dirt.unit}`;
}

/** What the rides are compared by: what the rider asked for. `value` is absent when there is no number to give. */
export interface AskedFact {
  readonly value: string | null;
  readonly unit: string;
  /** For telling the best one; `null` when this ride did not measure it. */
  readonly amount: number | null;
}

/** The one thing the rider asked for, as this ride has it: bends, or miles off pavement. A way to a place is asked for by its miles. */
export function askedFact(card: RouteCardVm, taste: RoadTaste, loop: boolean): AskedFact {
  if (!loop) return { value: milesWords(card.distanceMeters ?? 0), unit: "mi", amount: null };
  if (taste === "curvy") {
    const bends = card.measurements?.curvyMi ?? null;
    return bends === null ? { value: null, unit: "bends unknown", amount: null } : { value: String(bends), unit: "mi bends", amount: bends };
  }
  if (card.publishedSurface !== undefined) {
    const { value, unit } = storedSurface(card.publishedSurface);
    return value === null ? { value: null, unit: /unknown/.test(unit) ? "unmeasured" : "paved", amount: null } : { value, unit: "mi unpaved", amount: null };
  }
  const surface = card.surfaceMeters;
  switch (surfaceVerdict(surface)) {
    case "unmeasured": return { value: null, unit: "unmeasured", amount: null };
    case "loose": return { value: milesWords(surface!.gravel + surface!.dirt), unit: "mi unpaved", amount: surface!.gravel + surface!.dirt };
    // How many miles nobody measured stands on the line under it.
    case "paved-where-known":
    case "paved-by-road-type": return { value: null, unit: "paved", amount: 0 };
    case "paved": return { value: null, unit: "all paved", amount: 0 };
  }
}

/** The ride with clearly the most of what was asked for, or `null` when they are alike or one was not measured. */
export function bestOf(facts: readonly AskedFact[]): number | null {
  if (facts.length < 2 || facts.some(({ amount }) => amount === null)) return null;
  const most = Math.max(...facts.map(({ amount }) => amount!));
  const best = facts.filter(({ amount }) => amount === most);
  // Two rides that print the same number are not better than each other.
  return best.length === 1 && facts.filter(({ value }) => value === best[0]!.value).length === 1 ? facts.indexOf(best[0]!) : null;
}

/** A, B, C: the same letter on the card and on its line. */
export const rideLetter = (index: number): string => String.fromCharCode(65 + index);

/** Under this share of the strip a stretch could not be seen, and an unseen unknown reads as pavement. */
const LEAST_SEEN = 0.025;

/** The ride from start to finish as one strip. A stretch nobody measured stays hatched, never pavement. */
export function RoadStrip({ card }: { readonly card: RouteCardVm }) {
  const runs = card.surfaceRuns?.length ? card.surfaceRuns : [{ kind: "unknown" as const, from: 0, to: 1 }];
  const seen = runs.map((run) => {
    const short = run.kind === "paved" ? 0 : Math.max(0, LEAST_SEEN - (run.to - run.from)) / 2;
    const from = Math.min(Math.max(0, run.from - short), 1 - LEAST_SEEN);
    return { kind: run.kind, from, to: short === 0 ? run.to : Math.max(run.to + short, from + LEAST_SEEN) };
  });
  // Pavement first, so nothing is drawn over what is not.
  const order = [...seen.filter(({ kind }) => kind === "paved"), ...seen.filter(({ kind }) => kind !== "paved")];
  return (
    <svg className="og-next__strip" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true">
      {order.map((run, index) => <path key={`${index}${run.kind}`} data-surface={run.kind} d={`M${run.from * 100} 2H${Math.min(1, run.to) * 100}`} />)}
    </svg>
  );
}

/** One ride in the row: which line it is, how long, and how much of what was asked for. The rides stand side by side to be compared. */
export function RideCard({ card, outline, letter, fact, best, alike, fit, kept, words, warning, chosen, onChoose }: {
  readonly card: RouteCardVm;
  readonly outline: readonly Coordinate[] | undefined;
  /** Absent when there is only the one ride. */
  readonly letter: string | null;
  readonly fact: AskedFact;
  /** It has the most of what was asked for. */
  readonly best: boolean;
  /** Every ride here is pavement, so saying it on each card tells the rider nothing. */
  readonly alike: boolean;
  /** How it stands against the time to be back; `null` when there is none, or it is not known. */
  readonly fit: HomeFit | null;
  /** How it stands to the road the rider keeps; `null` when every ride here keeps it, or there is none. */
  readonly kept: KeptVerdict["verdict"] | null;
  readonly words: RideSetWords;
  readonly warning: string | null;
  readonly chosen: boolean;
  readonly onChoose: () => void;
}) {
  const path = useMemo(() => outline && rideShape(outline, undefined)[0]?.path, [outline]);
  const time = clockLength(card.durationSeconds ?? 0);
  const surface = surfaceLine(card);
  const unknown = unknownMilesWords(card.surfaceMeters);
  const asked = fact.value === null ? fact.unit : `${fact.value} ${fact.unit}`;
  const length = formatDistance(card.distanceMeters ?? Number.NaN);
  const spare = fit === null ? null : `${formatDuration(Math.abs(fit.spareMinutes) * 60)} ${fit.verdict === "late" ? "late" : fit.verdict === "tight" ? "to spare, less than you wanted" : "to spare"}`;
  const label = [letter === null ? null : `Ride ${letter}`, words.name, words.via, formatDuration(card.durationSeconds ?? Number.NaN), length,
    // What the rides are compared by is said too, unless the surface or the length already says it.
    /bends/.test(fact.unit) ? asked : null, surface, spare, kept === null ? null : { kept: "keeps your road", partly: "keeps part of your road", lost: "leaves out your road", unknown: "your road was not checked" }[kept], warning ?? words.reason].filter(Boolean).join(", ");
  return (
    <button type="button" className="og-next__card" data-testid="next-ride-card" data-route-id={card.routeId}
      aria-pressed={chosen} aria-label={label} onClick={onChoose}>
      <span className="og-next__nums">
        <span>{letter === null ? null : <i>{letter}</i>}<b>{card.durationSeconds === undefined ? card.durationLabel : time.value}</b> {time.unit}</span>
        {letter === null || card.distanceMeters === undefined ? null : <span className="og-next__compare-miles" data-repeat={fact.unit === "mi" || undefined}>{milesWords(card.distanceMeters)} mi</span>}
        {spare === null ? null : <span data-tone={fit!.verdict === "fits" ? "fits" : "warn"}>{shortFit(fit!)}</span>}
        {alike ? null : <span data-best={best || undefined}>{fact.value === null ? fact.unit : <>{fact.value} {fact.unit.startsWith("mi ") ? <><span className="og-next__mi">mi </span>{fact.unit.slice(3)}</> : fact.unit}</>}</span>}
        {letter === null || words.trait === "" ? null : <span className="og-next__trait">{words.trait}</span>}
        {unknown === null || /bends/.test(fact.unit) ? null : <small>{unknown} <span className="og-next__mi">mi </span>unknown</small>}
        {kept === null ? null : <small data-kept={kept} data-testid="next-card-kept">{KEPT_SHORT[kept]}</small>}
      </span>
      {path ? <svg className="og-next__shape" viewBox="0 0 100 100" aria-hidden="true"><path d={path} /></svg> : null}
      <RoadStrip card={card} />
    </button>
  );
}
