import type { Coordinate } from "@/domain/ride/types";
import type { InfoFeature, MapLayersSource } from "@/application/map-layers/types";
import { haversine } from "@/domain/geometry/analysis";
import { knownRoadEvidence, topCurvyRoad } from "@/application/roads/known-roads";
import { townOfFix } from "@/application/planner/planner-view-model";

/** Never publish an address, a business or GPS coordinates as the poster title. */
export function cachedTown(start: Coordinate, names: Readonly<Record<string, string>>): string | null {
  let nearest = 250;
  let town: string | null = null;
  for (const [key, label] of Object.entries(names)) {
    const [lat, lon] = key.split(",").map(Number);
    if (lat === undefined || lon === undefined) continue;
    const distance = haversine(start, { lat, lon });
    const candidate = townOfFix(label);
    if (distance < nearest && /^[^,\d]+, [A-Z]{2}$/.test(candidate)) {
      town = candidate;
      nearest = distance;
    }
  }
  return town;
}

/** Reuse only roads already drawn during the ride. The trace never leaves this device. */
export function recapRoads() {
  const roads = new Map<string, InfoFeature>();
  return {
    observe(source: MapLayersSource): MapLayersSource {
      return { ...source, async load(bounds, layers, signal) {
        const result = await source.load(bounds, layers, signal);
        for (const item of result.features) {
          if (item.layerId !== "great-roads" || item.name === "Twisty road" || !item.weight) continue;
          roads.set(item.id, item);
          if (roads.size > 1500) roads.delete(roads.keys().next().value!);
        }
        return result;
      } };
    },
    best(trace: readonly Coordinate[]) {
      if (!roads.size || trace.length < 2) return null;
      const facts = knownRoadEvidence(trace, {
        gravelCorridorsNear: () => [],
        curvyRoadsNear: () => [...roads.values()].flatMap(item => item.geometry.type !== "LineString" ? [] : [{
          id: item.id, name: item.name, rating: item.weight!,
          line: item.geometry.coordinates.map(([lon, lat]) => ({ lon, lat })),
        }]),
      });
      return topCurvyRoad(facts["namedRoads"]?.value);
    },
  };
}
