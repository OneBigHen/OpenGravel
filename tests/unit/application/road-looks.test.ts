import { describe, expect, it } from "vitest";
import { pointAtMeters, ROAD_LOOK_MIN_GAP_METERS, roadLookSpares, roadLookSpots } from "@/application/planner/road-looks";
import type { Coordinate } from "@/domain/ride/types";

const M_PER_DEG_LAT = 111_195;
/** A straight line north from (40, -75), `meters` long, one point every 10 m. */
function straight(meters: number, from: Coordinate = { lat: 40, lon: -75 }): Coordinate[] {
  return Array.from({ length: Math.round(meters / 10) + 1 }, (_, index) => ({ lat: from.lat + (index * 10) / M_PER_DEG_LAT, lon: from.lon }));
}
/** North 3 km, a smooth 180° hairpin of `radius` m, then south 3 km. */
function hairpinRoute(radius = 25): Coordinate[] {
  const up = straight(3_000);
  const top = up[up.length - 1]!;
  const r = radius / M_PER_DEG_LAT;
  const lonScale = 1 / Math.cos((40 * Math.PI) / 180);
  const arc = Array.from({ length: 9 }, (_, index) => {
    const a = Math.PI - (index / 8) * Math.PI;
    return { lat: top.lat + Math.sin(a) * r, lon: top.lon + (r + Math.cos(a) * r) * lonScale };
  });
  const end = arc[arc.length - 1]!;
  const down = straight(3_000, { lat: end.lat, lon: end.lon }).map((point) => ({ lat: 2 * end.lat - point.lat, lon: point.lon }));
  return [...up, ...arc.slice(1), ...down.slice(1)];
}
/** North 3 km then a right-angle crossroads turn east for 3 km. */
function crossroadsRoute(): Coordinate[] {
  const up = straight(3_000);
  const corner = up[up.length - 1]!;
  const lonScale = 1 / Math.cos((40 * Math.PI) / 180);
  const east = Array.from({ length: 301 }, (_, index) => ({ lat: corner.lat, lon: corner.lon + ((index * 10) / M_PER_DEG_LAT) * lonScale }));
  return [...up, ...east.slice(1)];
}

describe("pointAtMeters", () => {
  it("interpolates along the line and refuses past its end", () => {
    const line = straight(100);
    expect(pointAtMeters(line, 55)!.lat).toBeCloseTo(40 + 55 / M_PER_DEG_LAT, 7);
    expect(pointAtMeters(line, 500)).toBeNull();
    expect(pointAtMeters([], 0)).toBeNull();
  });
});

describe("roadLookSpots", () => {
  it("picks the longest gravel stretch's middle, the hairpin and halfway, in ride order", () => {
    const line = hairpinRoute();
    const distance = 6_040;
    const spots = roadLookSpots({ line, distanceMeters: distance, turnIndexes: [], surfaceRuns: [
      { kind: "paved", from: 0, to: 0.1 },
      { kind: "gravel", from: 0.1, to: 0.2 },
      { kind: "dirt", from: 0.2, to: 0.23 },
      { kind: "paved", from: 0.23, to: 1 },
    ] });
    expect(spots.map((spot) => spot.kind)).toEqual(["gravel", "bend"]);
    expect(spots[0]!.label).toBe("Gravel · 0.6 mi in");
    expect(spots[1]!.label).toMatch(/^Hairpin · 1\.9 mi in$/);
    // Halfway is the hairpin itself here: never two photos of one spot.
    expect(spots.some((spot) => spot.kind === "halfway")).toBe(false);
  });

  it("keeps a tight 15 m switchback", () => {
    const spots = roadLookSpots({ line: hairpinRoute(15), distanceMeters: 6_000, turnIndexes: [] });
    expect(spots.map((spot) => spot.label)).toEqual([expect.stringMatching(/^Hairpin · 1\.9 mi in$/)]);
  });

  it("measures along the drawn line, not the engine's distance", () => {
    const line = straight(10_000);
    const spots = roadLookSpots({ line, distanceMeters: 10_400 });
    expect(spots[0]!.alongMeters).toBeCloseTo(5_000, -1);
  });

  it("never calls a crossroads turn a bend", () => {
    const spots = roadLookSpots({ line: crossroadsRoute(), distanceMeters: 6_000, turnIndexes: [] });
    expect(spots.map((spot) => spot.kind)).toEqual(["halfway"]);
  });

  it("never shows a bend where the engine gives a turn, or when it gave no turns", () => {
    // Live QA 12-13: a city loop turned round through two right turns a block
    // apart, which the line alone reads as a hairpin.
    const line = hairpinRoute(15);
    const top = 300; // the vertex where the line reaches the turn
    expect(roadLookSpots({ line, distanceMeters: 6_000, turnIndexes: [top, top + 4] }).map((spot) => spot.kind)).not.toContain("bend");
    expect(roadLookSpots({ line, distanceMeters: 6_000 }).map((spot) => spot.kind)).not.toContain("bend");
  });

  it("ignores a gravel driveway and answers nothing for an unmeasured ride", () => {
    const line = straight(10_000);
    const spots = roadLookSpots({ line, distanceMeters: 10_000, surfaceRuns: [{ kind: "gravel", from: 0.5, to: 0.52 }] });
    expect(spots.map((spot) => spot.kind)).toEqual(["halfway"]);
    expect(roadLookSpots({ line, distanceMeters: undefined })).toEqual([]);
  });

  it("looks at the longest stretch whose surface nobody recorded", () => {
    const spots = roadLookSpots({ line: straight(10_000), distanceMeters: 10_000, surfaceRuns: [
      { kind: "paved", from: 0, to: 0.1 }, { kind: "unknown", from: 0.1, to: 0.3 }, { kind: "paved", from: 0.3, to: 1 }] });
    expect(spots.map((spot) => spot.label)).toEqual(["Surface unknown · 1.2 mi in", "Halfway · 3.1 mi in"]);
  });

  it("offers spare spots apart from the telling ones, and none on a ride too short for them", () => {
    const line = straight(10_000);
    const spots = roadLookSpots({ line, distanceMeters: 10_000 });
    const all = [...spots, ...roadLookSpares(line, spots)].map((spot) => spot.alongMeters).sort((a, b) => a - b);
    expect(all).toHaveLength(7);
    expect(all.slice(1).every((at, index) => at - all[index]! >= ROAD_LOOK_MIN_GAP_METERS)).toBe(true);
    const short = straight(1_500);
    expect(roadLookSpares(short, roadLookSpots({ line: short, distanceMeters: 1_500 }))).toEqual([]);
  });
});
