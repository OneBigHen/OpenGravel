// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMemoryGeometryStore } from "@/application/geometry/memory-geometry-store";
import { bestMilesOf } from "@/application/ride-metrics/best-miles";
import { buildStoredRideCard } from "@/application/ride-metrics/ride-card";
import type { RideDocument } from "@/domain/ride/types";
import type { MilesPort } from "@/ui/ride/BestMiles";
import { RideCard } from "@/ui/ride/RideCard";

const LAT = 40.6;
const TRACE = [
  ...Array.from({ length: 200 }, (_, index) => ({ lon: -76 + index * 0.0005, lat: LAT })),
  ...Array.from({ length: 800 }, (_, index) => ({ lon: -75.9 + 0.0012 * Math.sin(index / 8), lat: LAT + index * 0.000125 })),
  ...Array.from({ length: 200 }, (_, index) => ({ lon: -75.9 - index * 0.0005, lat: LAT + 0.1 })),
];
const found = { ...bestMilesOf(TRACE, null)!, name: "Mountain Rd" };
const card = buildStoredRideCard({ title: "Kutztown loop", savedAt: "2026-12-24T12:00:00.000Z", summary: { distanceMeters: 30_000, movingSeconds: 3_000, elapsedSeconds: 3_600, pointCount: TRACE.length } as never, line: TRACE.filter((_, index) => index % 10 === 0) });

function port(track = async (): Promise<typeof TRACE | null> => TRACE): MilesPort & { readonly saveNamed: ReturnType<typeof vi.fn>; readonly createDerivative: ReturnType<typeof vi.fn>; readonly leave: ReturnType<typeof vi.fn<() => void>> } {
  const saveNamed = vi.fn(async (document: RideDocument) => ({ document, savedAt: "" }));
  const createDerivative = vi.fn(async (_kind: string, _id: string, document: RideDocument) => document);
  return { rideId: "ride_1", found, track, homes: () => [], deps: () => ({ geometryStore: createMemoryGeometryStore(), library: { saveNamed, createDerivative } as never }), share: {} as never, leave: vi.fn<() => void>(), saveNamed, createDerivative };
}
afterEach(cleanup);

describe("the best miles on a finished ride's card", () => {
  it("are one row on the card, marked on its line, and open in place", async () => {
    const miles = port();
    render(<RideCard card={card} miles={miles} />);
    const row = await screen.findByTestId("best-miles");
    expect(row.textContent).toMatch(/Mountain Rd.*5(\.\d)? mi/);
    expect(screen.getByTestId("ride-card-best").getAttribute("data-held")).toBe("false");
    fireEvent.click(row);
    expect(screen.getByTestId("best-miles-panel").textContent).toContain("Mountain Rd");
    expect(screen.getByTestId("ride-card-best").getAttribute("data-held")).toBe("true");
    fireEvent.click(screen.getByTestId("best-miles-close"));
    expect(screen.getByTestId("ride-card-title").textContent).toBe("Kutztown loop");
  });

  it("are saved as they stand, by the name the rider gives them, and can be saved again once changed", async () => {
    const miles = port();
    render(<RideCard card={card} miles={miles} />);
    fireEvent.click(await screen.findByTestId("best-miles"));
    fireEvent.change(screen.getByTestId("best-miles-name"), { target: { value: "The twisties" } });
    const before = screen.getByTestId("best-miles-length").textContent;
    const to = screen.getByTestId<HTMLInputElement>("best-miles-to");
    fireEvent.change(to, { target: { value: String(Number(to.value) - 3_000) } });
    expect(screen.getByTestId("best-miles-length").textContent).not.toBe(before);
    fireEvent.click(screen.getByTestId("best-miles-save"));
    await waitFor(() => expect(screen.getByTestId("best-miles-save").textContent).toBe("Saved"));
    expect(miles.saveNamed.mock.calls[0]![1]).toMatchObject({ title: "The twisties" });
    fireEvent.change(screen.getByTestId("best-miles-name"), { target: { value: "The twisties, short" } });
    expect(screen.getByTestId<HTMLButtonElement>("best-miles-save").disabled).toBe(false);
  });

  it("become a new ride, and say so when they could not", async () => {
    const miles = port();
    miles.createDerivative.mockRejectedValueOnce(new Error("full"));
    render(<RideCard card={card} miles={miles} />);
    fireEvent.click(await screen.findByTestId("best-miles"));
    fireEvent.click(screen.getByTestId("best-miles-build"));
    expect((await screen.findByRole("alert")).textContent).toBe("That did not open. Try again.");
    expect(miles.leave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("best-miles-build"));
    await waitFor(() => expect(miles.leave).toHaveBeenCalledTimes(1));
  });

  it("are not mentioned when the track is not on this phone", async () => {
    const track = vi.fn(async () => null);
    render(<RideCard card={card} miles={port(track)} />);
    await waitFor(() => expect(track).toHaveBeenCalled());
    expect(screen.queryByTestId("best-miles")).toBeNull();
    expect(screen.queryByTestId("ride-card-best")).toBeNull();
  });

  it("ask before an unsaved ride on the map is left behind, and two quick taps are one", async () => {
    const miles = port();
    render(<RideCard card={card} miles={{ ...miles, wouldReplace: () => true }} />);
    fireEvent.click(await screen.findByTestId("best-miles"));
    const build = screen.getByTestId("best-miles-build");
    fireEvent.click(build);
    expect(screen.getByRole("alert").textContent).toMatch(/ride on your map, which is not saved/);
    expect(miles.createDerivative).not.toHaveBeenCalled();
    fireEvent.click(build);
    fireEvent.click(build);
    // Nothing else can be started, nor left, until it has opened.
    for (const id of ["save", "share", "close"]) expect(screen.getByTestId<HTMLButtonElement>(`best-miles-${id}`).disabled).toBe(true);
    await waitFor(() => expect(miles.leave).toHaveBeenCalledTimes(1));
    expect(miles.createDerivative).toHaveBeenCalledTimes(1);
  });

  it("lose the road's name when they are moved onto another road, and never the rider's own", async () => {
    const miles = port();
    render(<RideCard card={card} miles={miles} />);
    fireEvent.click(await screen.findByTestId("best-miles"));
    const name = screen.getByTestId<HTMLInputElement>("best-miles-name");
    expect(name.value).toBe("Mountain Rd");
    fireEvent.change(screen.getByTestId("best-miles-to"), { target: { value: "99999" } });
    fireEvent.change(screen.getByTestId("best-miles-from"), { target: { value: String(found.toMeters - 100) } });
    expect(name.value).toBe("");
    fireEvent.change(name, { target: { value: "Mine" } });
    fireEvent.change(screen.getByTestId("best-miles-from"), { target: { value: String(found.fromMeters) } });
    expect(name.value).toBe("Mine");
  });
});
