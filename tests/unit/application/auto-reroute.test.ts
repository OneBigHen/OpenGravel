import { describe, expect, it } from "vitest";

import { autoRerouteAllowed } from "@/application/ride-session/auto-reroute";

/** A road due north; 0.001 degrees of longitude here is about 85 m. */
const line = [{ lon: -75, lat: 40 }, { lon: -75, lat: 40.05 }];
const at = (eastMeters: number, northMeters = 1_000) => ({ lon: -75 + eastMeters / 85_270, lat: 40 + northMeters / 111_320 });
const allowed = (plannedFrom: ReturnType<typeof at> | null, position: ReturnType<typeof at>, accuracyMeters: number | null = 8): boolean =>
  autoRerouteAllowed({ plannedFrom, position, accuracyMeters, line });

describe("when the app may re-plan by itself", () => {
  it("plans at once for a rider who left the line", () => {
    expect(allowed(null, at(80))).toBe(true);
  });

  it("does not plan again from the same spot, or from GPS drift around it", () => {
    expect(allowed(at(150), at(150))).toBe(false);
    expect(allowed(at(150), at(175))).toBe(false);
    expect(allowed(at(150), at(195), 25)).toBe(false);
  });

  it("leaves a rider alone who is riding to the line", () => {
    expect(allowed(at(150), at(60))).toBe(false);
  });

  it("plans again for a rider going away from the line or along another road", () => {
    expect(allowed(at(150), at(240))).toBe(true);
    expect(allowed(at(150), at(150, 1_200))).toBe(true);
  });

  it("does not stay quiet when there is no line to measure", () => {
    expect(autoRerouteAllowed({ plannedFrom: at(150), position: at(300), accuracyMeters: 8, line: [] })).toBe(true);
  });
});
