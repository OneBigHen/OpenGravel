import type { RouteCardVm } from "./planner-view-model";

/** The same candidate used for the time delta, not a rounded 0-minute tie. */
export function visibleTimeReference(cards: readonly RouteCardVm[]): RouteCardVm | null {
  if (cards.length < 2 || cards.some((card) => card.provisional)) return null;
  return cards.find((card) => card.comparisonReference === true) ?? null;
}

/** `+0.6 mi curves` / `−0.3 mi curves`: signed like the `+1 min` it sits beside. */
function difference(
  value: number | null | undefined,
  reference: number | null | undefined,
  noun: string,
): string | null {
  if (value == null || reference == null || !Number.isFinite(value) || !Number.isFinite(reference)) return null;
  // Compare at the displayed resolution. Never render a fractional tie as an advantage.
  const tenths = Math.round(value * 10) - Math.round(reference * 10);
  if (tenths === 0) return null;
  return `${tenths > 0 ? "+" : "\u2212"}${Math.abs(tenths) / 10} mi ${noun}`;
}

/** No positive or negative surface claim when either route has unclassified miles. */
function fullSurface(card: RouteCardVm): boolean {
  return card.unknownSurfaceMi === 0 && card.surfaceStrip?.unknown === 0;
}

export function rideTradeoffFacts(choice: RouteCardVm, reference: RouteCardVm | null): readonly string[] {
  const unknownSurface = choice.unknownSurfaceMi === null || choice.surfaceStrip === undefined
    ? "Surface unknown"
    : choice.unknownSurfaceMi > 0 || choice.surfaceStrip.unknown > 0
      ? "Surface partly unknown"
      : null;
  if (reference?.routeId === choice.routeId) {
    return unknownSurface === null ? ["Time baseline"] : ["Time baseline", unknownSurface];
  }
  const curves = reference === null ? null
    : difference(choice.measurements?.curvyMi, reference.measurements?.curvyMi, "curves");
  const unpaved = reference === null || !fullSurface(choice) || !fullSurface(reference) ? null
    : difference(choice.measurements?.unpavedMi, reference.measurements?.unpavedMi, "unpaved");
  return [curves, unpaved, unknownSurface].filter((fact): fact is string => fact !== null);
}
