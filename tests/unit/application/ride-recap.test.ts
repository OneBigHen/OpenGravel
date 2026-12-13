import { cachedTown, recapRoads } from "@/application/ride-metrics/recap-evidence";
import { expect, it } from "vitest";
import { buildStoredRideCard } from "@/application/ride-metrics/ride-card";

it("reopens the recorded day, moving average, measured dirt share and climb", () => {
  const card = buildStoredRideCard({
    savedAt: "2026-12-14T12:00:00Z", line: [], title: "Recorded ride",
    summary: { distanceMeters: 20000, movingSeconds: 3300, elapsedSeconds: 4800, pointCount: 3 },
    recap: {
      town: "Jim Thorpe, PA", startedAt: "2026-12-13T12:00:00Z", endedAt: "2026-12-13T13:20:00Z",
      distanceMeters: 16093.44, movingMs: 1800000, climbMeters: 304.8, averageSpeedMps: 8.9408,
      surface: { dirtMeters: 4000, pavedMeters: 6000, dirtShare: 0.4, unknownMeters: 6093.44 },
      road: { name: "Pine Rd", riddenMeters: 3000, rating: 800 },
    },
  });
  expect(card.title).toBe("Jim Thorpe, PA");
  expect(card.date).toBe("Dec 13");
  expect(card.numbers.distance).toEqual({ value: "10", unit: "mi" });
  expect(card.numbers.moving).toEqual({ value: "30", unit: "min" });
  expect(card.average).toEqual({ value: "20", unit: "mph" });
  expect(card.numbers.climb).toEqual({ value: "1,000", unit: "ft" });
  expect(card.surface.dirtShare).toBe(0.4);
  expect(card.road?.name).toBe("Pine Rd");
});

it("uses only a nearby town, with no street or business in the title", () => {
  const start = { lat: 40.5, lon: -75 };
  expect(cachedTown(start, { "40.5001,-75": "Cafe, Jim Thorpe, PA" })).toBe("Jim Thorpe, PA");
  expect(cachedTown(start, { "40.5,-75": "101 Main Street", "40,-75": "Elsewhere, PA" })).toBeNull();
});

it("counts only rated roads the recorded trace actually follows", async () => {
  const cache = recapRoads();
  const trace = [{ lat: 40.5, lon: -75 }, { lat: 40.51, lon: -75 }];
  expect(cache.best(trace)).toBeNull();
  const source = cache.observe({
    trafficTileUrl: null, load: async () => ({ unavailable: [], features: [
      { id: "1", name: "Ridge Road", layerId: "great-roads", weight: 810, detail: null,
        geometry: { type: "LineString", coordinates: [[-75, 40.5], [-75, 40.51]] } },
      { id: "2", name: "Crossing Road", layerId: "great-roads", weight: 1000, detail: null,
        geometry: { type: "LineString", coordinates: [[-75.1, 40.505], [-74.9, 40.505]] } },
    ] }),
  });
  await source.load({ west: -76, east: -74, south: 40, north: 41 }, ["great-roads"]);
  expect(cache.best(trace)?.name).toBe("Ridge Road");
  expect(cache.best(trace)?.riddenMeters).toBeCloseTo(1112, 0);
});

it("keeps elapsed time separate from moving time for older recordings", () => {
  const card = buildStoredRideCard({
    savedAt: "2026-12-14T12:00:00Z", line: [], title: "Recorded ride",
    summary: { distanceMeters: 20000, elapsedSeconds: 4800, movingSeconds: 3300, pointCount: 3 },
  });
  expect(card.elapsedSeconds).toBe(4800);
  expect(card.movingMs).toBe(3300000);
});

const recap = {
  town: "Jim Thorpe, PA", startedAt: "2026-12-13T12:00:00Z", endedAt: "2026-12-13T13:20:00Z",
  distanceMeters: 16093.44, movingMs: 1800000, climbMeters: 304.8, averageSpeedMps: 8.9408,
  surface: { dirtMeters: 4000, pavedMeters: 6000, dirtShare: 0.4, unknownMeters: 6093.44 }, road: null,
};
const stored = { savedAt: "2026-12-14T12:00:00Z", line: [], summary: { distanceMeters: 20000, movingSeconds: 3300, elapsedSeconds: 4800, pointCount: 3 } };

it("keeps the name the rider gave the ride; the town only replaces the default", () => {
  expect(buildStoredRideCard({ ...stored, title: "Sunday gravel", recap }).title).toBe("Sunday gravel");
  expect(buildStoredRideCard({ ...stored, title: "", recap }).title).toBe("Jim Thorpe, PA");
});

it("treats a malformed stored recap as no recap instead of breaking My rides", () => {
  const broken = { ...recap, surface: null, climbMeters: Number.NaN } as unknown as typeof recap;
  const card = buildStoredRideCard({ ...stored, title: "Recorded ride", recap: broken });
  expect(card.numbers.distance.unit).toBe("mi");
  expect(card.surface.dirtShare).toBeNull();
});
