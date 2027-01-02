// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { defaultRideIntent } from "@/domain/ride/create";
import type { RideIntent, StopPoint } from "@/domain/ride/types";
import { LongerLine } from "@/ui/next/LongerLine";

afterEach(cleanup);
const trip: RideIntent = { ...defaultRideIntent(), shape: "destination" };

describe("LongerLine", () => {
  it("offers the longer ride, and the way back once taken", () => {
    const onChange = vi.fn();
    const { rerender } = render(<LongerLine intent={trip} offer="11 mi of dirt road if you ride 39 min longer." onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Take it" }));
    expect(onChange).toHaveBeenLastCalledWith(true);
    rerender(<LongerLine intent={{ ...trip, rideBudget: "scenic" }} offer={null} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Shorter" }));
    expect(onChange).toHaveBeenLastCalledWith(false);
  });

  it("is silent with nothing to offer, on a loop, and once a stop shapes the ride", () => {
    const { container, rerender } = render(<LongerLine intent={trip} offer={null} onChange={vi.fn()} />);
    expect(container.childElementCount).toBe(0);
    rerender(<LongerLine intent={{ ...trip, shape: "loop", rideBudget: "scenic" }} offer="x" onChange={vi.fn()} />);
    expect(container.childElementCount).toBe(0);
    rerender(<LongerLine intent={{ ...trip, rideBudget: "scenic", stops: [{} as StopPoint] }} offer={null} onChange={vi.fn()} />);
    expect(container.childElementCount).toBe(0);
  });
});
