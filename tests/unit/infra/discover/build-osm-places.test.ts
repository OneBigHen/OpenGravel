import { describe, expect, it } from "vitest";

import { categorize } from "../../../../infra/discover/build-osm-places.mjs";

describe("the places index: roadside oddities", () => {
  it("keeps a notable attraction on the road and drops a ride inside an amusement park", () => {
    expect(categorize({ tourism: "attraction", name: "Crystal Cave", wikidata: "Q5190587" })).toEqual(["quirky", "roadside"]);
    // Dorney Park's coasters and Dutch Wonderland's were Passport "roadside oddities".
    expect(categorize({ tourism: "attraction", attraction: "roller_coaster", name: "Talon", wikidata: "Q2390682" })).toBeNull();
    expect(categorize({ tourism: "attraction", attraction: "log_flume", name: "Coal Cracker", wikipedia: "en:Coal Cracker" })).toBeNull();
    expect(categorize({ tourism: "attraction", attraction: "river_rafting_ride", name: "Thunder Canyon", wikipedia: "en:Thunder Canyon" })).toBeNull();
    // An unremarkable attraction was never in.
    expect(categorize({ tourism: "attraction", name: "Mini golf" })).toBeNull();
  });
});
