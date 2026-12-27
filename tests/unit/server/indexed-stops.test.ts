import { describe, expect, it } from "vitest";

import type { IndexedPlace, PlaceIndex } from "@/server/geocoding/place-index";
import { indexedStopsBeside, indexedStopsInView } from "@/server/places/indexed-stops";

const place = (name: string, what: string) => ({ id: name, name, what, brand: "", town: "Pequea", region: "PA", street: "", weight: 0.4, coordinate: { lat: 39.9, lon: -76.3 } }) as unknown as IndexedPlace;

describe("views from our own place file", () => {
  // The file calls all of these a view; the first two are a firm in an office park and a climber's rock number.
  const places = [place("Pure Meridian", "Observatory"), place("ZP35", "Cliff"), place("Urey Overlook", "Overlook"), place("Otter Creek Falls", "Waterfall")];
  const index = { stopsBeside: () => places, stopsWithin: () => places } as unknown as PlaceIndex;
  const good = ["Urey Overlook", "Otter Creek Falls"];

  it("offers a rider only places with something to see", () => {
    expect(indexedStopsBeside(index, [[-76.3, 39.9]], "viewpoints")?.map((stop) => stop.name)).toEqual(good);
    expect(indexedStopsInView(index, { west: -77, south: 39, east: -76, north: 40 }, "viewpoints")?.map((stop) => stop.name)).toEqual(good);
  });

  it("filters nothing else", () => {
    expect(indexedStopsBeside(index, [[-76.3, 39.9]], "food")).toHaveLength(4);
  });
});
