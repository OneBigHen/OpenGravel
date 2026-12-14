import { describe, expect, it } from "vitest";
import { keepsShownRide } from "@/application/planner/upgrade-guard";
import type { RouteCandidate } from "@/domain/route/types";
import type { ProviderRouteRequest } from "@/application/planner/route-provider";

const route = (curvyMeters: number, gravel = 0, dirt = 0): RouteCandidate => ({
  eligibility: { eligible: true, failures: [] },
  evidence: {
    curvature: { value: { curvyMeters, totalMeters: 80_000 }, status: "estimated", confidence: 0.7, coverage: 1, provenance: [] },
    surfaceMix: { value: { pavedMeters: 80_000 - gravel - dirt, gravelMeters: gravel, dirtMeters: dirt, unknownMeters: 0 }, status: "estimated", confidence: 0.7, coverage: 1, provenance: [] },
  },
} as unknown as RouteCandidate);

const options = (overrides: Partial<ProviderRouteRequest["options"]>): ProviderRouteRequest["options"] =>
  ({ includeAlternatives: true, surfacePreference: "mixed", roadCharacter: "balanced", ...overrides }) as ProviderRouteRequest["options"];

describe("keepsShownRide", () => {
  it("keeps a Curvy ride when the swap loses real bends", () => {
    expect(keepsShownRide(options({ roadCharacter: "curvy" }), route(12_000), route(6_000))).toBe(true);
    expect(keepsShownRide(options({ roadCharacter: "backroads" }), route(12_000), route(6_000))).toBe(true);
  });
  it("lets small differences and gains through", () => {
    expect(keepsShownRide(options({ roadCharacter: "curvy" }), route(12_000), route(11_000))).toBe(false);
    expect(keepsShownRide(options({ roadCharacter: "curvy" }), route(3_000), route(2_400))).toBe(false);
    expect(keepsShownRide(options({ roadCharacter: "curvy" }), route(8_000), route(14_000))).toBe(false);
  });
  it("guards dirt for a Dirt OK rider and nothing for Balanced", () => {
    expect(keepsShownRide(options({ surfacePreference: "dirt-preferred" }), route(5_000, 9_000), route(9_000, 1_000))).toBe(true);
    expect(keepsShownRide(options({}), route(12_000), route(2_000))).toBe(false);
  });
  it("never holds a route it cannot measure", () => {
    const bare = { eligibility: { eligible: true, failures: [] }, evidence: {} } as unknown as RouteCandidate;
    expect(keepsShownRide(options({ roadCharacter: "curvy" }), bare, route(1_000))).toBe(false);
  });
});
