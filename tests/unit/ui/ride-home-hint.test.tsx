/** The phone map home's pill: rides near you, or the way back to an open ride. */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { RideHomeHint } from "@/ui/planner/RideHomeHint";

afterEach(cleanup);

describe("RideHomeHint", () => {
  it("offers rides near you when no ride is open", async () => {
    render(<RideHomeHint rideInProgress={async () => false} />);
    await act(async () => {});
    expect(screen.getByTestId("rides-near-you").getAttribute("href")).toBe("/explore");
    expect(screen.queryByTestId("back-to-ride")).toBeNull();
  });

  it("leads back to the open ride while one is still running", async () => {
    render(<RideHomeHint rideInProgress={async () => true} />);
    const link = await screen.findByTestId("back-to-ride");
    expect(link.getAttribute("href")).toBe("/ride");
    expect(link.textContent).toBe("Back to your ride");
  });

  it("re-asks when the rider comes back to the page", async () => {
    let riding = true;
    render(<RideHomeHint rideInProgress={async () => riding} />);
    await screen.findByTestId("back-to-ride");
    riding = false;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(screen.getByTestId("rides-near-you")).toBeTruthy();
  });

  it("stays on rides near you when the check fails or is missing", async () => {
    render(<RideHomeHint rideInProgress={() => Promise.reject(new Error("no storage"))} />);
    await act(async () => {});
    expect(screen.getByTestId("rides-near-you")).toBeTruthy();
    cleanup();
    render(<RideHomeHint />);
    expect(screen.getByTestId("rides-near-you")).toBeTruthy();
  });
});
