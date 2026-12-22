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

/** A measured ride. Miles nobody measured are always said beside the ones somebody did. */
export function measuredSurface(unpavedMi: number | null, unknownMi: number | null | undefined): SurfaceWords {
  if (unpavedMi === null) return { value: null, unit: "surface unknown" };
  const words = (miles: number): string => (miles >= 10 ? String(Math.round(miles)) : String(miles));
  const missing = unknownMi ?? null;
  if (unpavedMi >= 0.1) return { value: words(unpavedMi), unit: withUnknown("mi gravel", missing !== null && missing >= 0.5 ? words(missing) : null) };
  return { value: null, unit: (missing ?? 1) >= 0.5 ? "paved where known" : "all paved" };
}

/** A ride's stored words, "Mixed · 15 mi unpaved · 25 mi unknown", as the same number and unit. */
export function storedSurface(summary: string | null): SurfaceWords {
  if (summary === null || summary.trim() === "") return { value: null, unit: "surface unknown" };
  const loose = summary.match(/([\d.,]+)\s*mi\s+(gravel|dirt|unpaved)\b/i);
  if (loose === null) return { value: null, unit: summary.split(" · ").join(", ").toLowerCase() };
  return { value: loose[1]!, unit: withUnknown(`mi ${loose[2]!.toLowerCase()}`, summary.match(/([\d.,]+)\s*mi\s+(?:surface\s+)?unknown\b/i)?.[1] ?? null) };
}
