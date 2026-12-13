import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RideBreakLine, createBreakMemory, rideMovingMinutes } from "@/ui/ride/RideBreakLine";
import type { AheadRideInterestPoint } from "@/application/ride-interest/ahead-of-rider";

function place(kind: string, name: string, aheadMiles: number): AheadRideInterestPoint {
  return { aheadMiles, offRouteMiles: 0.1, point: { id: `ri:${name}`, filter: "food", kind: kind as never, name, coordinate: { lat: 40.8, lon: -75.7 }, summary: null, photoUrl: null, detailUrl: null, attribution: "OSM" } };
}
// Local noon.
const observedAt = new Date(2026, 11, 13, 12, 0).toISOString();

afterEach(cleanup);

describe("RideBreakLine", () => {
  it("offers lunch; Add stop retires it, starts the break clock and takes lunch off the table", () => {
    const onAddStop = vi.fn();
    const memory = createBreakMemory();
    const places = [place("food", "Jim's Diner", 6), place("coffee", "Bean There", 8)];
    const { rerender } = render(<RideBreakLine places={places} memory={memory} movingMinutes={75}
      observedAt={observedAt} remainingMiles={50} onAddStop={onAddStop} />);
    expect(screen.getByTestId("ride-break-line")).toHaveTextContent("Lunch · Jim's Diner in 6 mi");
    fireEvent.click(screen.getByTestId("ride-break-add-stop"));
    expect(onAddStop).toHaveBeenCalledWith({ lat: 40.8, lon: -75.7 }, "Jim's Diner");
    expect(memory.lunchTaken()).toBe(true);
    expect(memory.breakAtMinutes()).toBe(75);
    // Still lunch hour, but lunch is taken and the break clock restarted.
    expect(screen.queryByTestId("ride-break")).toBeNull();
    rerender(<RideBreakLine places={places} memory={memory} movingMinutes={75 + 115}
      observedAt={observedAt} remainingMiles={50} onAddStop={onAddStop} />);
    expect(screen.getByTestId("ride-break-line")).toHaveTextContent("1 h 55 min riding · Bean There in 8 mi for a break");
  });

  it("Not now survives the line unmounting (a no-signal stretch)", () => {
    const memory = createBreakMemory();
    const places = [place("food", "Jim's Diner", 6), place("food", "Pizza Barn", 9)];
    const first = render(<RideBreakLine places={places} memory={memory} movingMinutes={75} observedAt={observedAt} remainingMiles={50} />);
    fireEvent.click(screen.getByTestId("ride-break-dismiss"));
    expect(screen.getByTestId("ride-break-line")).toHaveTextContent("Pizza Barn");
    first.unmount();
    render(<RideBreakLine places={places} memory={memory} movingMinutes={80} observedAt={observedAt} remainingMiles={50} />);
    expect(screen.getByTestId("ride-break-line")).toHaveTextContent("Pizza Barn");
  });

  it("holds Add stop while a reroute runs, and hides it when rerouting is not offered", () => {
    const places = [place("food", "Jim's Diner", 6)];
    const { rerender } = render(<RideBreakLine places={places} memory={createBreakMemory()} movingMinutes={75} observedAt={observedAt} remainingMiles={50} busy onAddStop={vi.fn()} />);
    expect(screen.getByTestId("ride-break-add-stop")).toBeDisabled();
    rerender(<RideBreakLine places={places} memory={createBreakMemory()} movingMinutes={75} observedAt={observedAt} remainingMiles={50} />);
    expect(screen.queryByTestId("ride-break-add-stop")).toBeNull();
  });

  it("draws nothing without a fix or early in the ride", () => {
    const { container } = render(<RideBreakLine places={[place("food", "Jim's Diner", 6)]} memory={createBreakMemory()} movingMinutes={10} observedAt={observedAt} remainingMiles={50} />);
    expect(container).toBeEmptyDOMElement();
    const none = render(<RideBreakLine places={[place("food", "Jim's Diner", 6)]} memory={createBreakMemory()} movingMinutes={75} observedAt={null} remainingMiles={50} />);
    expect(none.container).toBeEmptyDOMElement();
  });

  it("counts moving time when recording, else time since the start", () => {
    expect(rideMovingMinutes(5_400, null, null)).toBe(90);
    expect(rideMovingMinutes(null, new Date(2026, 11, 13, 11, 0).toISOString(), observedAt)).toBe(60);
    expect(rideMovingMinutes(null, null, observedAt)).toBeNull();
  });
});
