import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { pickedApproachStyle } from "@/application/ride-session/approach-style";
import { ApproachChoices, type ApproachProvider } from "@/ui/next/ApproachChoices";

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

const rider = { lon: -75.5, lat: 40.6 };
const start = { lon: -76.4, lat: 40.8 };
const SECONDS: Record<string, number> = { motorcycle_fastest: 3_900, motorcycle_twisty: 5_400, motorcycle_adventure: 6_600 };

function provider(fail = false): () => ApproachProvider {
  return () => ({
    candidates: async (request) => {
      if (fail) throw new Error("router down");
      return { candidates: [{ durationSeconds: SECONDS[request.profile]!, distanceMeters: 95_000, geometry: [request.origin, request.destination] }] };
    },
  });
}

describe("the way to a far ride's start (#532)", () => {
  it("shows each way with its time and miles, and remembers the one picked", async () => {
    render(<ApproachChoices entryId="ridge" rider={rider} start={start} bike={{ category: "adventure", maintainedGravel: "allow", roughTracks: "avoid" }} newProvider={provider()} now={() => Date.parse("2026-12-25T15:00:00Z")} />);
    expect(screen.getByTestId("approach-open")).toHaveTextContent("How do you want to get there?");
    fireEvent.click(screen.getByTestId("approach-open"));
    await waitFor(() => expect(screen.getByTestId("approach-gravel")).toBeInTheDocument());
    expect(screen.getByTestId("approach-fastest")).toHaveTextContent("1:05");
    expect(screen.getByTestId("approach-twisty")).toHaveTextContent("1:30");
    expect(screen.getByTestId("approach-twisty")).toHaveTextContent("59 mi");
    fireEvent.click(screen.getByTestId("approach-twisty"));
    expect(pickedApproachStyle("ridge")).toBe("twisty");
    expect(screen.getByTestId("approach-open")).toHaveTextContent("There the twisty way");
  });

  it("offers no gravel to a bike that isn't known to take it", async () => {
    render(<ApproachChoices entryId="ridge" rider={rider} start={start} newProvider={provider()} />);
    fireEvent.click(screen.getByTestId("approach-open"));
    await waitFor(() => expect(screen.getByTestId("approach-twisty")).toBeInTheDocument());
    expect(screen.queryByTestId("approach-gravel")).toBeNull();
  });

  it("says so when no way there can be found, and leaves Start as it was", async () => {
    render(<ApproachChoices entryId="ridge" rider={rider} start={start} newProvider={provider(true)} />);
    fireEvent.click(screen.getByTestId("approach-open"));
    expect(await screen.findByRole("status")).toHaveTextContent(/Finding|Couldn/);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Couldn't find a way there just now."));
    expect(pickedApproachStyle("ridge")).toBeNull();
  });

  it("asks the way home from a ride that ends far away, and reads the day in one line (#533)", async () => {
    const at = new Date(2026, 11, 26, 9, 0).getTime();
    render(<ApproachChoices entryId="ridge" rider={rider} start={start} end={start} rideSeconds={3_600} newProvider={provider()} now={() => at} />);
    fireEvent.click(screen.getByTestId("approach-open"));
    await waitFor(() => expect(screen.getByTestId("approach-fastest")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("approach-fastest"));
    // 9:00 + 1:05 there, + 1:00 riding.
    expect(screen.getByTestId("trip-day")).toHaveTextContent("Leaving now: at the start 10:05 AM · done 11:05 AM.");
    fireEvent.click(screen.getByTestId("home-leg-open"));
    await waitFor(() => expect(screen.getByTestId("home-leg-twisty")).toBeInTheDocument());
    expect(screen.getByTestId("home-leg-twisty")).toHaveTextContent("Home 12:35 PM");
    fireEvent.click(screen.getByTestId("home-leg-twisty"));
    expect(screen.getByTestId("home-leg-open")).toHaveTextContent("Home the twisty way · 1:30");
    expect(screen.getByTestId("trip-day")).toHaveTextContent("· home 12:35 PM.");
  });

  it("asks no way home from a ride that ends near the rider", () => {
    render(<ApproachChoices entryId="ridge" rider={rider} start={start} newProvider={provider()} />);
    expect(screen.queryByTestId("home-leg-open")).toBeNull();
  });

  it("hands the picked way's own line to the map", async () => {
    const onLines = vi.fn();
    render(<ApproachChoices entryId="ridge" rider={rider} start={start} newProvider={provider()} onLines={onLines} />);
    expect(onLines).toHaveBeenLastCalledWith({ there: null, home: null });
    fireEvent.click(screen.getByTestId("approach-open"));
    await waitFor(() => expect(screen.getByTestId("approach-fastest")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("approach-fastest"));
    expect(onLines).toHaveBeenLastCalledWith({ there: [rider, start], home: null });
  });
});
