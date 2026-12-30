import { expect, it } from "vitest";
import type { RouteScene } from "@/application/map/types";
import { layoutOpening } from "@/infrastructure/map/maplibre/opening-layout";

const ride = (name: string, tint: number, x: number, y: number): RouteScene => ({
  id: name as RouteScene["id"], state: "overview", role: null, tint,
  geometry: [{ lon: 2, lat: y }, { lon: x, lat: y }],
  label: { text: name + "\n40 mi " + (tint ? "gravel" : "twisty"), at: { lon: 2, lat: y } },
});
const frame = { left: 30, top: 60, right: 390, bottom: 560 };
const project = ([x, y]: readonly [number, number]) => ({ x, y });

it("keeps the line but moves a clipped name onto a visible part away from the sheet", () => {
  const roads = [ride("A", 0, 200, 250), ride("B", 0, 200, 555)];
  const result = layoutOpening(roads, project, frame, 10);
  expect(result[0]?.label).toEqual({ text: "A\n40 mi twisty", at: roads[0]?.geometry[1] });
  expect(result[1]?.label).toBeUndefined();
  expect(result[1]?.geometry).toBe(roads[1]?.geometry);
});

it("makes space for gravel among nearby roads and uses compact regional labels", () => {
  const roads = [ride("A", 0, 200, 150), ride("B", 0, 200, 300), ride("C", 1, 200, 302)];
  const result = layoutOpening(roads, project, frame, 7);
  expect(result.map(r => r.label?.text)).toEqual(["40 mi twisty", undefined, "40 mi gravel"]);
});

it("retains names at regional scale on wide maps and restores them on a phone after zooming", () => {
  const roads = [ride("Skyline", 0, 200, 250)];
  expect(layoutOpening(roads, project, { ...frame, right: 1100 }, 7)[0]?.label?.text).toBe("Skyline\n40 mi twisty");
  expect(layoutOpening(roads, project, frame, 8)[0]?.label?.text).toBe("Skyline\n40 mi twisty");
});
