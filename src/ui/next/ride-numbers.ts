import { milesWords, surfaceVerdict, unknownMilesWords } from "@/application/planner/surface-facts";
import type { SurfaceMeters } from "@/application/roads/engine-road-evidence";

/** `2:15` and `h`, or `45` and `min`: a length of time as one big number and its unit. */
export function clockLength(seconds: number): { readonly value: string; readonly unit: string } {
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? { value: String(minutes), unit: "min" }
    : { value: `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`, unit: "h" };
}

export interface SurfaceWords {
  /** The one big number: miles off pavement. */
  readonly value: string | null;
  readonly unit: string;
}

const withUnknown = (unit: string, unknown: string | null): string => (unknown === null ? unit : `${unit}, ${unknown}\u00a0unknown`);

/** Gravel is only said of gravel. The rest is "unpaved": the map often says no more than that, and it can be anything from dirt to rock. */
function looseWord({ gravel, dirt }: SurfaceMeters): string {
  if (!(dirt > 0)) return "gravel";
  const known = milesWords(gravel);
  if (known === "0" || known === "<0.1") return "unpaved";
  return known === milesWords(gravel + dirt) ? "unpaved (mostly gravel)" : `unpaved (${known} gravel)`;
}

/** A measured ride. Miles nobody measured are always said beside the ones somebody did, however few. */
export function measuredSurface(surface: SurfaceMeters | null | undefined): SurfaceWords {
  const unknown = unknownMilesWords(surface);
  switch (surfaceVerdict(surface)) {
    case "unmeasured": return { value: null, unit: "surface unknown" };
    case "loose": return { value: milesWords(surface!.gravel + surface!.dirt), unit: withUnknown(`mi ${looseWord(surface!)}`, unknown) };
    case "paved-where-known": return { value: null, unit: `paved where known, ${unknown}\u00a0mi\u00a0unknown` };
    case "paved-by-road-type": return { value: null, unit: "paved" };
    case "paved": return { value: null, unit: "all paved" };
  }
}

/** A ride's stored words, "Mixed · 15 mi unpaved · 25 mi unknown", as the same number and unit. */
export function storedSurface(summary: string | null): SurfaceWords {
  if (summary === null || summary.trim() === "") return { value: null, unit: "surface unknown" };
  const loose = summary.match(/(<?[\d.,]+)\s*mi\s+(gravel|dirt|unpaved)\b/i);
  if (loose === null) return { value: null, unit: summary.split(" · ").join(", ").toLowerCase() };
  return { value: loose[1]!, unit: withUnknown(`mi ${loose[2]!.toLowerCase()}`, summary.match(/(<?[\d.,]+)\s*mi\s+(?:surface\s+)?unknown\b/i)?.[1] ?? null) };
}
