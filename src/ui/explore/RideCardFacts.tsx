import { RideFactLine } from "@/ui/ride/RideFactLine";
import type { CatalogEntry } from "@/application/explore/catalog";
import { storedSurface } from "@/ui/next/ride-numbers";

/** What a Library row says under the name: gravel first, since it decides the bike, then curves. The numbers on the right say how far and how long. */
function rowFacts(entry: CatalogEntry, away: string | null): readonly string[] {
  const surface = entry.surfaceSummary === undefined || entry.surfaceSummary.trim() === "" ? null : storedSurface(entry.surfaceSummary);
  const loose = surface?.value ?? null;
  return [
    away,
    surface === null ? null : loose === null ? entry.surfaceSummary!.split(" · ").join(", ") : `${loose} ${surface.unit}`,
    entry.curvatureSummary?.trim().replace(/ of curves$/, " curves") || null,
  ].filter((text) => text !== null);
}

export function RideCardFacts({ entry, className, factClassName, away = null }: {
  readonly entry: CatalogEntry;
  readonly className: string;
  readonly factClassName?: string;
  /** How far from the rider it starts, said first. */
  readonly away?: string | null;
}) {
  const facts = rowFacts(entry, away).map((text) => ({ text, ...(factClassName === undefined ? {} : { className: factClassName }) }));
  return <RideFactLine className={className} testId="ride-card-facts" facts={facts} />;
}
