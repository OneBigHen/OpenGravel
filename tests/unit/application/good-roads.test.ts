import { describe, expect, it } from "vitest";

import { boundsAround, goodRoadsNear, type InfoFeature, type LngLat } from "@/application/map-layers";

const HERE: LngLat = [-75.1, 40.2];
const MILE = 1 / 69;

function road(name: string, milesNorth: number, { weight = 900, miles = 3 }: { readonly weight?: number; readonly miles?: number } = {}): InfoFeature {
  const lat = HERE[1] + milesNorth * MILE;
  return { id: `${name}:${milesNorth}`, layerId: "great-roads", name, detail: null, weight, geometry: { type: "LineString", coordinates: [[HERE[0], lat], [HERE[0], lat + miles * MILE]] } };
}

const names = (features: readonly InfoFeature[], skip: readonly string[] = [], count = 4): readonly string[] =>
  goodRoadsNear(features, HERE, 18 * 1609.344, count, skip).map(({ name }) => name);

describe("good roads near you", () => {
  it("puts nearer, bendier and longer roads first", () => {
    expect(names([road("Far", 16), road("Near", 4)])).toEqual(["Near", "Far"]);
    expect(names([road("Mild", 5, { weight: 620 }), road("Bendy", 5, { weight: 1_250 })])).toEqual(["Bendy", "Mild"]);
    expect(names([road("Short", 5, { miles: 1.5 }), road("Long", 5, { miles: 5 })])).toEqual(["Long", "Short"]);
    // A better road is worth going a little further for.
    expect(names([road("Meh", 4, { weight: 610, miles: 1.5 }), road("Great", 9, { weight: 1_250, miles: 4 })])).toEqual(["Great", "Meh"]);
  });

  it("leaves out what the ride has no time to reach, what has no name, what is over in a minute, and what is already in the ride", () => {
    expect(names([road("Too far", 25), road("Twisty road", 3), road("In the ride", 3), road("Club House Drive", 3, { miles: 1.2 }), road("Good", 6)], ["In the ride"])).toEqual(["Good"]);
  });

  it("offers a road once, however many pieces the map has it in", () => {
    expect(names([road("Buck Mountain Road", 7), road("Buck Mountain Road", 8), road("Other", 9)], [], 2)).toEqual(["Buck Mountain Road", "Other"]);
  });

  it("looks as far each way as it is asked to", () => {
    const box = boundsAround(HERE, 111_320);
    expect(box.north - HERE[1]).toBeCloseTo(1);
    expect(box.east - HERE[0]).toBeGreaterThan(1.29);
  });
});
