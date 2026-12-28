import { describe, expect, it } from "vitest";

import { MAP_LAYERS, RASTER_OVERLAY_IDS, rasterOverlays } from "@/application/map-layers";

describe("picture layers", () => {
  it("draws only what is on, each with a known layer and a credit", () => {
    expect(rasterOverlays([], 0)).toEqual([]);
    expect(rasterOverlays(["lightning", "fuel", "usgs-topo"], 0).map(({ layerId }) => layerId)).toEqual(["usgs-topo", "lightning"]);
    for (const { layerId, attribution, tiles } of rasterOverlays(RASTER_OVERLAY_IDS, 0)) {
      expect(MAP_LAYERS.find(({ id }) => id === layerId)?.kind).toBe("raster");
      expect(attribution).not.toBe("");
      expect(tiles).toMatch(/^https:.*(\{z\}|\{bbox-epsg-3857\})/);
    }
  });

  it("asks for new lightning every ten minutes and leaves the rest alone", () => {
    const at = (minutes: number) => rasterOverlays(["snow-depth", "lightning"], minutes * 60_000).map(({ tiles }) => tiles);
    expect(at(1)).toEqual(at(9));
    expect(at(11)[1]).not.toBe(at(9)[1]);
    expect(at(11)[0]).toBe(at(9)[0]);
  });
});
