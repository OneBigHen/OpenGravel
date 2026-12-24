import { describe, expect, it } from "vitest";

import { longestUnpaved, stretchExtent } from "@/application/planner/stretch-extent";

/** Eleven points straight east, about 853 m apart at this latitude. */
const line = Array.from({ length: 11 }, (_, index) => ({ lat: 40, lon: -75 + index / 100 }));

describe("a stretch of a ride", () => {
  it("does not join two gravel roads over the asphalt between them", () => {
    const runs = [{ kind: "gravel", from: 0, to: 0.4 }, { kind: "paved", from: 0.4, to: 0.41 }, { kind: "dirt", from: 0.41, to: 0.6 }, { kind: "gravel", from: 0.6, to: 0.9 }];
    expect(longestUnpaved(runs, 1_000)).toEqual({ fromMeters: 410, toMeters: 900 });
  });

  it("is found on the drawn line by its share of the ride, when the two lengths differ", () => {
    // The router called this ride 20 km; the drawn line is 8.5 km. Its last fifth is its last fifth.
    const extent = stretchExtent(line, 16_000, 20_000, 20_000);
    // With the point just before it, so the whole stretch is in the picture.
    expect(extent?.minLon).toBeGreaterThan(-74.935);
    expect(extent?.maxLon).toBeCloseTo(-74.9, 5);
    expect(stretchExtent(line, 16_000, 20_000)).not.toEqual(extent);
  });
});
