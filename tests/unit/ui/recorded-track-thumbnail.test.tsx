import { describe, expect, it } from "vitest";

import { projectRecordedTrack } from "@/ui/rides/RecordedTrackThumbnail";

describe("recorded track thumbnail projection", () => {
  it("keeps the line within its viewbox and handles a flat axis", () => {
    expect(projectRecordedTrack([])).toEqual([]);
    expect(projectRecordedTrack([{ lon: 1, lat: 1 }])).toEqual([]);
    expect(projectRecordedTrack([
      { lon: 1, lat: 5 },
      { lon: 2, lat: 5 },
      { lon: 3, lat: 5 },
    ])).toEqual(["6.0,40.0", "40.0,40.0", "74.0,40.0"]);
  });

  it("projects the simplified preview line while retaining its endpoints", () => {
    const line = Array.from({ length: 64 }, (_, index) => ({ lon: index / 64, lat: index / 128 }));
    const points = projectRecordedTrack(line);
    expect(points).toHaveLength(64);
    expect(points[0]).toBe("6.0,57.0");
    expect(points.at(-1)).toBe("74.0,23.0");
  });

  it("draws a ride in its true shape, not stretched to the box", () => {
    // Twice as many degrees tall as wide, at 40° N: about 2.6 times as tall on the ground.
    const [a, b] = projectRecordedTrack([{ lon: -76, lat: 40 }, { lon: -75.9, lat: 40.2 }])
      .map((point) => point.split(",").map(Number));
    const across = (b?.[0] ?? 0) - (a?.[0] ?? 0);
    const up = (a?.[1] ?? 0) - (b?.[1] ?? 0);
    expect(up).toBeCloseTo(68, 0);
    expect(up / across).toBeCloseTo(2.6, 1);
  });
});
