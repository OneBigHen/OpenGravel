import { describe, expect, it } from "vitest";

import { routeLabelAnchors } from "@/application/map/route-labels";
import type { MapScene } from "@/application/map/types";
import type { Coordinate } from "@/domain/ride/types";
import { routeFeatureCollection } from "@/infrastructure/map/maplibre/geojson";

const EMPTY_SCENE: MapScene = {
  mode: "plan",
  routes: [],
  selectedRouteId: null,
  points: [],
  preview: null,
  avoidAreas: [],
  roadSpans: [],
  sketch: null,
  avoidHandles: [],
  previewArea: null,
  selectedObject: null,
};

function line(points: readonly (readonly [number, number])[]): readonly Coordinate[] {
  return points.map(([lon, lat]) => ({ lon, lat }));
}

describe("route label anchors", () => {
  it("puts each label where its line is farthest from the other choices", () => {
    // Two routes share both ends and part; the second bulges east in its middle.
    const west = line([[0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0, 6], [0, 7], [0, 8], [0, 9], [0, 10]]);
    const east = line([[0, 0], [0, 1], [0, 2], [0.5, 3], [1, 4], [2, 5], [1, 6], [0.5, 7], [0, 8], [0, 9], [0, 10]]);
    const [westAt, eastAt] = routeLabelAnchors([west, east]);
    expect(eastAt).toEqual({ lon: 2, lat: 5 });
    // The west line's farthest point from the bulge stays within the middle of the ride.
    expect(westAt?.lat).toBeGreaterThanOrEqual(1.5);
    expect(westAt?.lat).toBeLessThanOrEqual(8.5);
  });

  it("uses the midpoint for a lone line and skips an empty one", () => {
    const only = line([[0, 0], [0, 1], [0, 2]]);
    expect(routeLabelAnchors([only])).toEqual([{ lon: 0, lat: 1 }]);
    expect(routeLabelAnchors([only, []])[1]).toBeNull();
  });

  it("keeps a name off a marked finish (DV-09)", () => {
    // Two parallel choices; the finish sits at the west line's far end.
    const west = line([[0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0, 6], [0, 7], [0, 8], [0, 9], [0, 10]]);
    const east = line([[1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7], [1, 8], [1, 9], [1, 10]]);
    const [westAt] = routeLabelAnchors([west, east], [{ lon: 0, lat: 8.6 }]);
    expect(westAt?.lat).toBeLessThanOrEqual(6);
  });

  it("keeps the names of two rides that hug each other apart", () => {
    // Side by side the whole way, bulging at the same place.
    const bulge = (shift: number) => line(Array.from({ length: 41 }, (_, i) => [Math.sin((i * Math.PI) / 40) * 0.1 + shift, 40 + i * 0.01] as [number, number]));
    const [a, b] = routeLabelAnchors([bulge(0), bulge(0.004)]);
    expect(Math.abs(a!.lat - b!.lat)).toBeGreaterThan(0.03);
  });
});

describe("ready-made rides on the empty map", () => {
  const label = { text: "Gold Mine Road\n35 mi twisty", at: { lon: 0, lat: 0 } };
  const ride = (id: string, state: "overview" | "selected") => ({ id, role: null, geometry: line([[0, 0], [0, 1]]), state, tint: 0, label });
  const points = (over: object) => routeFeatureCollection({ ...EMPTY_SCENE, ...over } as MapScene).features.filter(({ geometry }) => geometry.type === "Point").map(({ properties }) => properties);

  it("carries each name with its turn, nearest first, so the map drops the far ones", () => {
    expect(points({ showcase: true, routes: [ride("near", "overview"), ride("far", "overview")] })).toMatchObject([
      { label: label.text, showcase: true, rank: 0 }, { showcase: true, rank: 1 },
    ]);
  });

  it("leaves the labels of a planned ride alone", () => {
    for (const properties of points({ routes: [ride("a", "selected"), ride("b", "overview")] })) expect(properties).not.toHaveProperty("rank");
  });
});
