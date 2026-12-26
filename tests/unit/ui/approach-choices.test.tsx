import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { APPROACH_STYLES, pickedDay, rememberDay } from "@/application/ride-session/approach-style";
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
    expect(pickedDay("ridge", APPROACH_STYLES)).toEqual({ there: "twisty" });
    expect(screen.getByTestId("approach-open")).toHaveTextContent("Twisty way there");
  });

  it("adds the way back and says what time each part of the day happens (#533)", async () => {
    const lines: number[] = [];
    render(<ApproachChoices entryId="ridge" rider={rider} start={start} rideSeconds={7_200} newProvider={provider()} onLines={(found) => lines.push(found.length)} now={() => Date.parse("2026-12-25T15:00:00Z")} />);
    expect(screen.queryByTestId("way-back-open")).toBeNull();
    fireEvent.click(screen.getByTestId("approach-open"));
    fireEvent.click(await screen.findByTestId("approach-fastest"));
    expect(screen.getByTestId("approach-day")).toHaveTextContent(/At the start .*Ride done /);
    expect(screen.getByTestId("approach-day")).not.toHaveTextContent("Back here");
    fireEvent.click(screen.getByTestId("way-back-open"));
    fireEvent.click(await screen.findByTestId("way-back-twisty"));
    expect(pickedDay("ridge", APPROACH_STYLES)).toEqual({ there: "fastest", back: "twisty" });
    // 10 AM here: 1:05 there, 2:00 of ride, 1:30 back.
    const at = new Date(Date.parse("2026-12-25T15:00:00Z") + 16_500_000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    expect(screen.getByTestId("approach-day")).toHaveTextContent(`Back here ${at}`);
    expect(lines.at(-1)).toBe(2);
    fireEvent.click(screen.getByTestId("way-back-open"));
    fireEvent.click(screen.getByTestId("way-back-none"));
    expect(pickedDay("ridge", APPROACH_STYLES)).toEqual({ there: "fastest" });
    expect(lines.at(-1)).toBe(1);
  });

  it("can drop the way back when no way can be found, and forgets gravel for a bike that takes none", async () => {
    rememberDay("ridge", { there: "fastest", back: "twisty" });
    render(<ApproachChoices entryId="ridge" rider={rider} start={start} newProvider={provider(true)} />);
    fireEvent.click(screen.getByTestId("way-back-open"));
    fireEvent.click(screen.getByTestId("way-back-none"));
    expect(pickedDay("ridge", APPROACH_STYLES)).toEqual({ there: "fastest" });
    cleanup();
    rememberDay("ridge", { there: "gravel" });
    render(<ApproachChoices entryId="ridge" rider={rider} start={start} bike={{ category: "street", maintainedGravel: "avoid", roughTracks: "avoid" }} newProvider={provider()} />);
    expect(screen.getByTestId("approach-open")).toHaveTextContent("How do you want to get there?");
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
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Couldn't find a way just now."));
    expect(pickedDay("ridge", APPROACH_STYLES)).toBeNull();
  });
});
