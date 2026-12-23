import { RideFactLine } from "@/ui/ride/RideFactLine";
import type { CatalogEntry } from "@/application/explore/catalog";
import { formatDistance } from "@/application/planner/measurements";
import { storedSurface } from "@/ui/next/ride-numbers";
import { routeFacts } from "@/ui/explore/route-facts";

/**
 * The numbers on a ride card, from one place.
 *
 * The top "this weekend" cards and the full list used to read different fields
 * (one said "1.6 mi dirt", its list card "2.1 mi of curves, Mostly paved, 1.6 mi
 * dirt"), so one ride seemed to have two sets of facts. Both now render this
 * line: how far, how long, how it turns, what it rides on. A fact the catalog
 * does not know is left out, and a ride that knows none gets no line at all.
 */
export interface CardFact {
  readonly text: string;
  readonly isTime: boolean;
  readonly note?: string;
}

export function cardFacts(entry: CatalogEntry): readonly CardFact[] {
  const facts = routeFacts({
    distanceKm: entry.distanceKm,
    estimatedTimeMinutes: entry.estimatedTimeMinutes,
    surfaceLabel: null,
    curvatureSummary: undefined,
    formatDistance,
  });
  const distance = facts.find((fact) => fact.key === "distance");
  const time = facts.find((fact) => fact.key === "time");
  // The surface evidence arrives as "Mostly paved · 2.1 mi gravel"; on a card the
  // middot is the line's own separator, so that fact keeps its halves as a comma.
  return [
    ...(distance === undefined ? [] : [{ text: distance.text, isTime: false }]),
    ...(time === undefined ? [] : [{ text: time.text, isTime: true, ...(time.note === undefined ? {} : { note: time.note }) }]),
    ...(entry.curvatureSummary === undefined || entry.curvatureSummary.trim() === "" ? [] : [{ text: entry.curvatureSummary, isTime: false }]),
    ...(entry.surfaceSummary === undefined || entry.surfaceSummary.trim() === ""
      ? []
      : [{ text: entry.surfaceSummary.split(" · ").join(", "), isTime: false }]),
  ];
}

/** A row in the redesign's Library: gravel first, since it decides the bike, then curves. The numbers on the right say how far and how long. */
function rowFacts(entry: CatalogEntry, away: string | null): readonly CardFact[] {
  const surface = entry.surfaceSummary === undefined || entry.surfaceSummary.trim() === "" ? null : storedSurface(entry.surfaceSummary);
  const loose = surface?.value ?? null;
  return [
    away,
    surface === null ? null : loose === null ? entry.surfaceSummary!.split(" · ").join(", ") : `${loose} ${surface.unit}`,
    entry.curvatureSummary?.trim().replace(/ of curves$/, " curves") || null,
  ].filter((text) => text !== null).map((text) => ({ text, isTime: false }));
}

export function RideCardFacts({ entry, className, factClassName, durationClassName, row = false, away = null }: {
  readonly entry: CatalogEntry;
  readonly className: string;
  readonly factClassName?: string;
  readonly durationClassName?: string;
  /** The redesign's Library, whose rows say miles and time on their own. */
  readonly row?: boolean;
  /** For a row: how far from the rider it starts, said first. */
  readonly away?: string | null;
}) {
  const facts = (row ? rowFacts(entry, away) : cardFacts(entry)).map((fact) => {
    const itemClass = fact.isTime ? durationClassName : factClassName;
    return { text: fact.text, ...(fact.note === undefined ? {} : { note: fact.note }), ...(itemClass === undefined ? {} : { className: itemClass }) };
  });
  return <RideFactLine className={className} testId="ride-card-facts" facts={facts} />;
}
