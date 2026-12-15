import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AlongStop, LngLat, MapLayersSource } from "@/application/map-layers";
import { lineLengthMeters } from "@/application/map-layers";
import type { HalfwayPick } from "@/application/places/halfway-stop";
import type { OpeningHours } from "@/application/places/opening-hours";
import type { Coordinate } from "@/domain/ride/types";
import { HalfwayStopLine, halfwayReading, useHalfwayStops, type HalfwayRoute } from "@/ui/place/HalfwayStop";

const ZONE = "America/New_York";
// Saturday 13 June 2026, 10:30 am in Pennsylvania.
const DEPART = Date.parse("2026-06-13T14:30:00Z");
const THREE_HOURS = 3 * 3600;
const GEOMETRY: Coordinate[] = Array.from({ length: 161 }, (_, index) => ({ lon: -76, lat: 40 + index / 111.2 }));
const LINE: LngLat[] = GEOMETRY.map(({ lon, lat }) => [lon, lat]);
const TOTAL = lineLengthMeters(LINE);
const OPEN: OpeningHours = { zone: ZONE, ranges: [["2026-06-13T06:00", "2026-06-13T20:00"]] };

function stop(name: string, routeMeters: number, offMeters: number, hours?: OpeningHours): AlongStop {
  return {
    feature: { id: `tomtom:${name}`, layerId: "food", name, detail: "Main Street", weight: null,
      geometry: { type: "Point", coordinates: [-76, 40 + routeMeters / 111_200] }, ...(hours === undefined ? {} : { hours }) },
    alongMeters: routeMeters - TOTAL * 0.35,
    offMeters,
  };
}

const STOPS = [stop("Dutch Kitchen", TOTAL / 2 + 300, 50, OPEN), stop("Mom's Diner", TOTAL / 2 + 6_000, 800, OPEN), stop("Wendy's", TOTAL / 2, 10, OPEN)];

function source(stops: readonly AlongStop[]) {
  const along = vi.fn(async () => ({ available: true, stops }));
  return { source: { along } as unknown as MapLayersSource, along };
}

function Harness({ route, layers, onAdd }: { route: HalfwayRoute; layers: MapLayersSource; onAdd: (pick: HalfwayPick) => void }) {
  const found = useHalfwayStops(route, layers);
  const reading = halfwayReading(found, route.durationSeconds, DEPART, ZONE);
  return reading === null ? <p>quiet</p> : <HalfwayStopLine reading={reading} onAdd={onAdd} />;
}

afterEach(cleanup);

describe("lunch halfway on the ride summary", () => {
  it("searches the middle once and offers the local place open on arrival, with one tap to add it", async () => {
    const { source: layers, along } = source(STOPS);
    const onAdd = vi.fn();
    await act(async () => { render(<Harness route={{ routeId: "r1", geometry: GEOMETRY, durationSeconds: THREE_HOURS }} layers={layers} onAdd={onAdd} />); });
    const line = await screen.findByTestId("halfway-stop");
    expect(along).toHaveBeenCalledTimes(1);
    const [searched, layer] = along.mock.calls[0] as unknown as [readonly LngLat[], string];
    expect(layer).toBe("food");
    expect(lineLengthMeters(searched)).toBeCloseTo(TOTAL * 0.3, -2);
    expect(line.textContent).toContain("Lunch halfway: Dutch Kitchen");
    expect(line.textContent).toContain("mile 50 · on your route · open till 8 pm · you get there about 12 pm · or Mom's Diner (mile 53)");
    // A chain is never the suggestion.
    expect(line.textContent).not.toContain("Wendy");
    fireEvent.click(screen.getByTestId("halfway-add"));
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ name: "Dutch Kitchen" }));
  });

  it("asks nothing for a ride under two hours, and says nothing when the middle has no local open place", async () => {
    const short = source(STOPS);
    await act(async () => { render(<Harness route={{ routeId: "r2", geometry: GEOMETRY, durationSeconds: 90 * 60 }} layers={short.source} onAdd={vi.fn()} />); });
    expect(short.along).not.toHaveBeenCalled();
    expect(screen.getByText("quiet")).toBeTruthy();
    cleanup();
    const chains = source([STOPS[2]!]);
    await act(async () => { render(<Harness route={{ routeId: "r3", geometry: GEOMETRY, durationSeconds: THREE_HOURS }} layers={chains.source} onAdd={vi.fn()} />); });
    expect(chains.along).toHaveBeenCalledTimes(1);
    expect(screen.getByText("quiet")).toBeTruthy();
    expect(screen.queryByTestId("halfway-stop")).toBeNull();
  });
});
