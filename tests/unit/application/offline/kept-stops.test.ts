import { describe, expect, it, vi } from "vitest";

import type { AlongStopsResult } from "@/application/map-layers/along";
import type { MapLayerId } from "@/application/map-layers";
import { stopsToKeep, withKeptStops } from "@/application/offline/kept-stops";

const LINE = [{ lon: -77.5, lat: 41.5 }, { lon: -77.4, lat: 41.6 }];
const answer = (layerId: MapLayerId, name: string): AlongStopsResult => ({ available: true, stops: [{ alongMeters: 10, offMeters: 5, feature: { id: name, layerId, name, detail: null, weight: null, geometry: { type: "Point", coordinates: [-77.45, 41.55] } } }] });

describe("stops kept with a ride", () => {
  it("asks for gas, food and coffee, and one that fails costs only itself", async () => {
    const along = vi.fn(async (_line: unknown, layerId: MapLayerId): Promise<AlongStopsResult> => {
      if (layerId === "food") throw new Error("busy");
      return layerId === "coffee" ? { available: false, stops: [] } : answer(layerId, "Haneyville Gas");
    });
    const kept = await stopsToKeep({ along }, LINE, new AbortController().signal);
    expect(along.mock.calls.map(([, layerId]) => layerId)).toEqual(["fuel", "food", "coffee"]);
    expect(kept).toMatchObject([{ kind: "fuel", name: "Haneyville Gas", coordinate: { lon: -77.45, lat: 41.55 } }]);
  });

  it("stand in only for a kind today's ride found nothing of", async () => {
    const keep = async (layerId: MapLayerId, name: string) => stopsToKeep({ along: async (_line, asked) => (asked === layerId ? answer(layerId, name) : { available: false, stops: [] }) }, LINE, new AbortController().signal);
    const [oldGas, oldFood, newGas] = [await keep("fuel", "Old Gas"), await keep("food", "Old Diner"), await keep("fuel", "New Gas")];
    expect(withKeptStops(newGas, [...oldGas, ...oldFood]).map(({ name }) => name)).toEqual(["New Gas", "Old Diner"]);
    expect(withKeptStops([], oldGas)).toEqual(oldGas);
    expect(withKeptStops(newGas, undefined)).toBe(newGas);
  });
});
