import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createRideDocument } from "@/domain/ride/create";

import { useRideResuming } from "@/ui/planner/hooks/useRideResuming";
import { RideActions, StartError } from "@/ui/planner/RideActions";

afterEach(() => cleanup());

describe("the planner's Start when this ride is already being ridden", () => {
  it("asks about this ride only, and never carries the answer to another ride", async () => {
    const inProgress = vi.fn(async (rideId?: string) => rideId === "ride-a");
    const { result, rerender } = renderHook(({ rideId }) => useRideResuming(inProgress, rideId), { initialProps: { rideId: "ride-a" } });
    await waitFor(() => expect(result.current).toBe(true));
    expect(inProgress).toHaveBeenCalledWith("ride-a");
    rerender({ rideId: "ride-b" });
    expect(result.current).toBe(false);
    await waitFor(() => expect(inProgress).toHaveBeenCalledWith("ride-b"));
    expect(result.current).toBe(false);
  });

  it("asks again when the page comes back, so an ended ride stops saying resume", async () => {
    let open = true;
    const inProgress = vi.fn(async () => open);
    const { result } = renderHook(() => useRideResuming(inProgress, "ride-a"));
    await waitFor(() => expect(result.current).toBe(true));
    open = false;
    await act(async () => { window.dispatchEvent(new Event("pageshow")); });
    await waitFor(() => expect(result.current).toBe(false));
  });

  it("is never resuming without a way to ask, or when asking fails", async () => {
    expect(renderHook(() => useRideResuming(undefined, "ride-a")).result.current).toBe(false);
    const failing = vi.fn(async () => { throw new Error("storage"); });
    const { result } = renderHook(() => useRideResuming(failing, "ride-a"));
    await waitFor(() => expect(failing).toHaveBeenCalled());
    expect(result.current).toBe(false);
  });

  it("offers the way back when Start was refused for another open ride", () => {
    const start = { refusal: null, starting: false, error: "Your last ride is still open.", onStart: vi.fn() };
    const { rerender } = render(<StartError start={start} />);
    expect(screen.queryByRole("link")).toBeNull();
    rerender(<StartError start={{ ...start, blockedByOpenRide: true }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Your last ride is still open.");
    expect(screen.getByRole("link", { name: "Back to your open ride" })).toHaveAttribute("href", "/ride");
  });

  it("the Start button says Back to your ride", () => {
    const start = { refusal: null, starting: false, error: null, onStart: vi.fn() };
    const document = createRideDocument({ now: "2026-12-19T12:00:00.000Z" });
    const props = { document, libraryService: undefined, shareService: undefined, route: null } as const;
    const { rerender } = render(<RideActions {...props} start={{ ...start, resuming: true }} />);
    expect(screen.getByTestId("start-ride")).toHaveTextContent("Back to your ride");
    rerender(<RideActions {...props} start={start} />);
    expect(screen.getByTestId("start-ride")).toHaveTextContent("Start ride");
  });
});
