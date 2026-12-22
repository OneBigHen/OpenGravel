import { describe, expect, it } from "vitest";

import { autoRerouteVerdict } from "@/application/ride-session/auto-reroute";

/** A road due north; 0.001 degrees of longitude here is about 85 m. */
const line = [{ lon: -75, lat: 40 }, { lon: -75, lat: 40.05 }];
const at = (eastMeters: number, northMeters = 1_000) => ({ lon: -75 + eastMeters / 85_270, lat: 40 + northMeters / 111_320 });
const verdict = (plannedFrom: ReturnType<typeof at> | null, position: ReturnType<typeof at>, accuracyMeters: number | null = 8): string =>
  autoRerouteVerdict({ plannedFrom, position, accuracyMeters, line });

describe("when the app may re-plan by itself", () => {
  it("plans at once for a rider who left the line", () => {
    expect(verdict(null, at(80))).toBe("plan");
  });

  it("does not plan again from the same spot, or from GPS drift around it", () => {
    expect(verdict(at(150), at(150))).toBe("hold");
    expect(verdict(at(150), at(175))).toBe("hold");
    expect(verdict(at(150), at(195), 25)).toBe("hold");
  });

  it("leaves a rider alone who is riding to the line", () => {
    expect(verdict(at(150), at(60))).toBe("closer");
  });

  it("plans again for a rider going away from the line or along another road", () => {
    expect(verdict(at(150), at(240))).toBe("plan");
    expect(verdict(at(150), at(150, 1_200))).toBe("plan");
  });

  it("still plans for a rider who got closer and then followed a road beside the line", () => {
    const path = [at(150), at(100), at(100, 1_060), at(100, 1_120), at(100, 1_180)];
    let spot = path[0]!;
    const verdicts = path.slice(1).map((position) => {
      const now = verdict(spot, position);
      if (now === "closer") spot = position;
      return now;
    });
    expect(verdicts).toEqual(["closer", "hold", "hold", "plan"]);
  });

  it("plans for a rider who got closer and then turned away", () => {
    expect(verdict(at(100), at(150))).toBe("plan");
  });

  it("does not stay quiet when there is no line to measure", () => {
    expect(autoRerouteVerdict({ plannedFrom: at(150), position: at(300), accuracyMeters: 8, line: [] })).toBe("plan");
  });
});
