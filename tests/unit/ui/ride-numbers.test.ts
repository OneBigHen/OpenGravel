import { describe, expect, it } from "vitest";

import type { RouteCardVm } from "@/application/planner/planner-view-model";
import { storedRideTruth } from "@/application/planner/ride-truth";
import type { ProviderRoadSummary } from "@/application/planner/route-provider";
import { surfaceFacts } from "@/application/planner/surface-facts";
import { engineRoadEvidence, surfaceMixLabel, type SurfaceMeters } from "@/application/roads/engine-road-evidence";
import { askedFact, bestOf } from "@/ui/next/RideCard";
import { noGravel } from "@/ui/next/useMoreGravel";
import { clockLength, measuredSurface, storedSurface, surfaceChange } from "@/ui/next/ride-numbers";

const MILE = 1609.344;
/** A ride by its miles of each surface; 20 mi of pavement unless said. */
const ride = (miles: { readonly paved?: number; readonly gravel?: number; readonly dirt?: number; readonly unknown?: number }): SurfaceMeters => ({
  paved: (miles.paved ?? 20) * MILE, inferred: 0, gravel: (miles.gravel ?? 0) * MILE, dirt: (miles.dirt ?? 0) * MILE, unknown: (miles.unknown ?? 0) * MILE,
});
const mix = ({ paved, unknown }: { readonly paved: number; readonly unknown: number }) => engineRoadEvidence({
  surfaceByRoadClassMeters: { "asphalt|secondary": paved, "missing|track": unknown }, curvatureMeters: {}, totalMeters: paved + unknown,
} as unknown as ProviderRoadSummary, "mixed")["surfaceMix"];
const card = (surface: SurfaceMeters | undefined, curvyMi: number | null = null): RouteCardVm => ({
  ...(surface === undefined ? {} : { surfaceMeters: surface }), distanceMeters: 48 * MILE, measurements: { curvyMi, unpavedMi: null, busyShare: null },
} as unknown as RouteCardVm);

describe("what the rides are compared by", () => {
  it("is what was asked for, never a word of praise for what nobody measured", () => {
    const said = (surface: SurfaceMeters | undefined) => { const { value, unit } = askedFact(card(surface), "mixed", true); return value === null ? unit : `${value} ${unit}`; };
    expect(said(ride({ gravel: 4.2, dirt: 2.1 }))).toBe("6.3 mi unpaved");
    // The unknown miles stand on their own line of the card.
    expect(said(ride({ unknown: 0.4 }))).toBe("paved");
    expect(said(ride({}))).toBe("all paved");
    expect(said(undefined)).toBe("unmeasured");
    expect(askedFact(card(ride({}), 8.9), "curvy", true)).toEqual({ value: "8.9", unit: "mi bends", amount: 8.9 });
    expect(askedFact(card(ride({})), "curvy", true).unit).toBe("bends unknown");
    expect(askedFact(card(ride({})), "dirt", false)).toEqual({ value: "48", unit: "mi", amount: null });
  });
  it("marks one best ride, and none when two say the same or one was not measured", () => {
    const facts = (...miles: readonly number[]) => miles.map((gravel) => askedFact(card(ride({ gravel })), "dirt", true));
    expect(bestOf(facts(1, 6.3, 2))).toBe(1);
    expect(bestOf(facts(6.31, 6.29))).toBeNull();
    expect(bestOf([...facts(6.3), askedFact(card(undefined), "dirt", true)])).toBeNull();
    expect(bestOf(facts(6.3))).toBeNull();
  });
  it("owns up to a set without gravel, and only when every ride was measured", () => {
    expect(noGravel([card(ride({})), card(ride({ unknown: 1 }))], "mixed", true)).toBe("No mapped gravel in these rides.");
    // A card that says "<0.1 mi unpaved" is never told it has none.
    expect(noGravel([card(ride({})), card(ride({ unknown: 1, gravel: 0.05 }))], "mixed", true)).toBe("Hardly any gravel in these rides.");
    expect(noGravel([card(ride({})), card(undefined)], "mixed", true)).toBeNull();
    expect(noGravel([card(ride({ gravel: 1 })), card(ride({}))], "mixed", true)).toBeNull();
    expect(noGravel([card(ride({}))], "curvy", true)).toBeNull();
  });
});

describe("the numbers on a ride's card", () => {
  it("never drops the miles nobody measured", () => {
    // QA 2026-12-22: Hermy's to the Gas Stop said "15 mi unpaved" and left out its 25 unknown miles.
    expect(storedSurface("Mixed · 15 mi unpaved · 25 mi unknown")).toEqual({ value: "15", unit: "mi unpaved, 25\u00a0unknown" });
    expect(storedSurface("Paved · 3.2 mi unknown")).toEqual({ value: null, unit: "paved, 3.2 mi unknown" });
    expect(measuredSurface(ride({ gravel: 1.2, unknown: 6.4 }))).toEqual({ value: "1.2", unit: "mi gravel, 6.4\u00a0unknown" });
    expect(measuredSurface(ride({ unknown: 6 }))).toEqual({ value: null, unit: "paved where known, 6\u00a0mi\u00a0unknown" });
  });
  it.each([[1, "<0.1"], [79, "<0.1"], [81, "0.1"], [0.4 * MILE, "0.4"], [0.5 * MILE, "0.5"]])("a stretch of %d unknown metres stays on the card, the strip's words and the saved ride", (meters, said) => {
    const surface = ride({ unknown: meters / MILE });
    expect(measuredSurface(surface).unit).toBe(`paved where known, ${said}\u00a0mi\u00a0unknown`);
    expect(measuredSurface(ride({ dirt: 2, unknown: meters / MILE }))).toEqual({ value: "2", unit: `mi unpaved, ${said}\u00a0unknown` });
    expect(surfaceFacts({ ...surface, inferred: 0 }, 21 * MILE).line).toMatch(/^paved where known · /);
    const saved = surfaceMixLabel(mix({ paved: 20 * MILE, unknown: meters }));
    expect(saved).toBe(`Paved · ${said} mi unknown`);
    expect(storedRideTruth({ surfaceSummary: saved! })[0]).toEqual({ tone: "warn", text: `paved where known · ${said} mi surface unknown` });
  });
  it("says unknown when nobody measured anything", () => {
    for (const none of [null, "", " "]) expect(storedSurface(none)).toEqual({ value: null, unit: "surface unknown" });
    expect(measuredSurface(null)).toEqual({ value: null, unit: "surface unknown" });
    expect(measuredSurface(ride({ paved: 0, unknown: 20 }))).toEqual({ value: null, unit: "surface unknown" });
  });
  it("keeps the plain cases short", () => {
    expect(storedSurface("Mostly paved · 1 mi gravel")).toEqual({ value: "1", unit: "mi gravel" });
    expect(storedSurface("Paved")).toEqual({ value: null, unit: "paved" });
    expect(measuredSurface(ride({ gravel: 24.4 }))).toEqual({ value: "24", unit: "mi gravel" });
    // Gravel and dirt together are neither: they are what is not paved.
    expect(measuredSurface(ride({ gravel: 1, dirt: 1.5 }))).toEqual({ value: "2.5", unit: "mi unpaved (1 gravel)" });
    expect(measuredSurface(ride({ gravel: 15, dirt: 0.2 }))).toEqual({ value: "15", unit: "mi unpaved (mostly gravel)" });
    expect(measuredSurface(ride({}))).toEqual({ value: null, unit: "all paved" });
    // Pavement read from the kind of road is not pavement somebody saw.
    expect(measuredSurface({ ...ride({}), inferred: 3 * MILE })).toEqual({ value: null, unit: "paved" });
    expect([clockLength(8100), clockLength(2700)]).toEqual([{ value: "2:15", unit: "h" }, { value: "45", unit: "min" }]);
  });
});

describe("what is under the same ride another way", () => {
  it("is said only when it changes, unknown miles too", () => {
    expect(surfaceChange(ride({ gravel: 6 }), ride({ gravel: 6.2 }))).toBeNull();
    expect(surfaceChange(null, null)).toBeNull();
    expect(surfaceChange(ride({ gravel: 2 }), ride({ gravel: 6 }))).toBe("2 mi gravel. As it stands 6 mi gravel");
    expect(surfaceChange(ride({ gravel: 6, unknown: 5 }), ride({ gravel: 6 }))).toContain("unknown");
    expect(surfaceChange(null, ride({ gravel: 6 }))).toBe("Surface unknown. As it stands 6 mi gravel");
  });
});
