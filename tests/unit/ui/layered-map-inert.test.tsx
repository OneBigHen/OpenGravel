import { act, cleanup, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";

import type { MapIntent } from "@/application/map/types";
import type { PlannerMap } from "@/ui/map/PlannerMap";
import { LayeredMap, type MapLayersProps } from "@/ui/layers/LayeredMap";

let tap: (intent: MapIntent) => void = () => undefined;
vi.mock("@/ui/map/PlannerMap", () => ({
  PlannerMap: ({ onIntent }: { readonly onIntent: (intent: MapIntent) => void }) => { tap = onIntent; return null; },
}));

const coordinate = { lon: -75.4, lat: 40.1 };
const lineTap: MapIntent = { type: "info-feature-click", featureId: "road-history:200", coordinate };
const contourTap: MapIntent = { type: "info-feature-click", featureId: "contour:200", coordinate };
const source = { id: "stub", load: async () => ({ features: [], rasters: [], freshness: [] }) } as unknown as MapLayersProps["source"];

function show(inert: boolean): ReturnType<typeof vi.fn> {
  const onIntent = vi.fn();
  const map = { scene: { routes: [], selectedRouteId: null, points: [], mode: "plan" }, onIntent } as unknown as ComponentProps<typeof PlannerMap>;
  render(<LayeredMap {...map} layers={{ source, inert }} />);
  return onIntent;
}

afterEach(cleanup);

it("opens a tapped line's card, and places nothing, while the map is only being read", () => {
  const onIntent = show(false);
  act(() => tap(lineTap));
  expect(onIntent).not.toHaveBeenCalled();
});

it("places the point when the rider is tapping out points, even on top of a line", () => {
  const onIntent = show(true);
  act(() => tap(lineTap));
  expect(onIntent).toHaveBeenCalledExactlyOnceWith({ type: "map-click", coordinate });
});

it("treats a tap on a contour line as a tap on the map: no card for the ground's shading", () => {
  const onIntent = show(false);
  act(() => tap(contourTap));
  expect(onIntent).toHaveBeenCalledWith({ type: "map-click", coordinate });
});
