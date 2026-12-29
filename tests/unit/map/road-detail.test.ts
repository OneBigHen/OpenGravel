import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";

import { ROAD_DETAIL_LAYER_IDS, ROAD_DETAIL_SOURCE_ID, roadDetailImage, roadDetailLayerSpecs, roadDetailSourceSpec } from "@/infrastructure/map/maplibre/road-detail";

const style = (layers: readonly unknown[]) => ({ version: 8, sources: { [ROAD_DETAIL_SOURCE_ID]: roadDetailSourceSpec("https://tiles.example.test/{z}/{x}/{y}") }, layers }) as unknown as Parameters<typeof validateStyleMin>[0];
const layer = (id: string) => roadDetailLayerSpecs("map", "day").find((spec) => spec["id"] === id) as Record<string, unknown>;

/** Enough of a 2D canvas to draw on; it remembers how big it was asked to be. */
function paper() {
  const asked: [number, number][] = [];
  let strokes = 0;
  const context = new Proxy({} as Record<string, unknown>, {
    get: (held, key: string) => key === "getImageData" ? (_x: number, _y: number, width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
      : key === "stroke" ? () => { strokes += 1; }
      : held[key] ?? (() => undefined),
    set: (held, key: string, value) => { held[key] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
  return { asked, strokes: () => strokes, canvas: (width: number, height: number) => { asked.push([width, height]); return context; } };
}

describe("the road drawn close up", () => {
  it("is a style MapLibre accepts, by day, at dusk and at night", () => {
    for (const [look, tone] of [["map", "day"], ["map", "dusk"], ["night", "night"]] as const) {
      expect(validateStyleMin(style(roadDetailLayerSpecs(look, tone)))).toEqual([]);
    }
  });

  it("lists every layer it adds, so leaving the ride removes them all", () => {
    expect(roadDetailLayerSpecs("map", "day").map((spec) => spec["id"])).toEqual(ROAD_DETAIL_LAYER_IDS);
  });

  it("paints lines only where lanes are recorded, and asphalt only where the surface is", () => {
    for (const id of ["og-detail-centre", "og-detail-edge-left", "og-detail-edge-right", "og-detail-lane-1"]) {
      expect(JSON.stringify(layer(id)["filter"])).toContain('["has","lanes"]');
    }
    const color = JSON.stringify((layer("og-detail-surface")["paint"] as Record<string, unknown>)["line-color"]);
    expect(color).toContain('["match",["coalesce",["get","surface"],""]');
    // The last of the match is the plain road colour: what an unrecorded surface gets.
    expect(color).toMatch(/"#c4c2b8"\]$/);
    // A crossing nobody recorded as marked gets no zebra.
    expect(JSON.stringify(layer("og-detail-crossing")["filter"])).toContain('["literal",["marked","zebra","traffic_signals","uncontrolled"]]');
  });

  it("draws turn arrows in the lanes that travel this way, and nothing for names not ours", () => {
    const page = paper();
    expect(roadDetailImage("og-turn|4|left|through", page.canvas)).toMatchObject({ width: 192, height: 160 });
    expect(page.strokes()).toBe(2);
    expect(roadDetailImage("og-turn|2|none|", paper().canvas)).toMatchObject({ width: 96 });
    expect(roadDetailImage("og-signal", paper().canvas)).toMatchObject({ width: 26, height: 58 });
    expect(roadDetailImage("og-stop", paper().canvas)).toMatchObject({ width: 40, height: 40 });
    expect(roadDetailImage("poi-gas", paper().canvas)).toBeNull();
    expect(roadDetailImage("og-signal", () => null)).toBeNull();
  });
});
