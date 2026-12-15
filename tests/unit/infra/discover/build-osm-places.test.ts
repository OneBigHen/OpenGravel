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

describe("the places index build", () => {
  it("writes the categorized places, rides left out", async () => {
    const { mkdtempSync, readFileSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { build } = await import("../../../../infra/discover/build-osm-places.mjs");
    const dir = mkdtempSync(join(tmpdir(), "og-places-"));
    const feature = (id: number, properties: Record<string, string>) =>
      `\x1e${JSON.stringify({ type: "Feature", geometry: { type: "Point", coordinates: [-75.5, 40.6] }, properties: { "@type": "node", "@id": id, ...properties } })}`;
    writeFileSync(join(dir, "in.geojsonseq"), [
      feature(1, { tourism: "attraction", name: "Crystal Cave", wikidata: "Q5190587" }),
      feature(2, { tourism: "attraction", attraction: "roller_coaster", name: "Talon", wikidata: "Q2390682" }),
      feature(3, { tourism: "viewpoint", name: "Hawk Mountain North Lookout" }),
    ].join("\n"));
    await build(join(dir, "out.json"), [join(dir, "in.geojsonseq")]);
    const written = JSON.parse(readFileSync(join(dir, "out.json"), "utf8")) as { places: { id: string; name: string }[] };
    expect(written.places.map((place) => place.name).sort()).toEqual(["Crystal Cave", "Hawk Mountain North Lookout"]);
  });
});
