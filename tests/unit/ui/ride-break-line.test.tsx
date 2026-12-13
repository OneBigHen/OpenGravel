import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RideBreakLine } from "@/ui/ride/RideBreakLine";
import type { AheadRideInterestPoint } from "@/application/ride-interest/ahead-of-rider";

function place(kind: string, name: string, aheadMiles: number): AheadRideInterestPoint {
  return { aheadMiles, offRouteMiles: 0.1, point: { id: `ri:${name}`, filter: "food", kind: kind as never, name, coordinate: { lat: 40.8, lon: -75.7 }, summary: null, photoUrl: null, detailUrl: null, attribution: "OSM" } };
}
// Local noon, 75 minutes into the ride.
const observedAt = new Date(2026, 11, 13, 12, 0).toISOString();
const startedAt = new Date(2026, 11, 13, 10, 45).toISOString();

describe("RideBreakLine", () => {
  it("offers lunch with one Add stop, and Not now moves on to the next place", () => {
    const onAddStop = vi.fn();
    render(<RideBreakLine places={[place("food", "Jim's Diner", 6), place("food", "Pizza Barn", 9)]}
      startedAt={startedAt} observedAt={observedAt} remainingMiles={50} onAddStop={onAddStop} />);
    expect(screen.getByTestId("ride-break-line")).toHaveTextContent("Lunch · Jim's Diner in 6 mi");
    fireEvent.click(screen.getByTestId("ride-break-add-stop"));
    expect(onAddStop).toHaveBeenCalledWith({ lat: 40.8, lon: -75.7 }, "Jim's Diner");
    fireEvent.click(screen.getByTestId("ride-break-dismiss"));
    expect(screen.getByTestId("ride-break-line")).toHaveTextContent("Pizza Barn");
    fireEvent.click(screen.getByTestId("ride-break-dismiss"));
    expect(screen.queryByTestId("ride-break")).toBeNull();
  });

  it("draws nothing without a fix or early in the ride", () => {
    const { container } = render(<RideBreakLine places={[place("food", "Jim's Diner", 6)]} startedAt={observedAt} observedAt={observedAt} remainingMiles={50} />);
    expect(container).toBeEmptyDOMElement();
  });
});
