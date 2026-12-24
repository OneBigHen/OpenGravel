import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LiveSuggestionCandidate } from "@/application/free-ride/live-suggestions";
import { asRouteCandidateId } from "@/domain/route/ids";
import { RoadAheadCard } from "@/ui/ride/RoadAheadCard";

afterEach(cleanup);

const geigelHill: LiveSuggestionCandidate = {
  id: "geigel",
  label: "Geigel Hill Road",
  entry: { lon: -75.1, lat: 40.45 },
  distanceToDecisionMeters: 1_600,
  distanceMeters: 8_000,
  route: { planningGeneration: 1, routeId: asRouteCandidateId("route_geigel") },
  headingDeltaDegrees: 80,
  requiresUTurn: false,
  road: { detail: "Very twisty", awayMeters: 4_800 },
};

describe("the good road ahead", () => {
  it("says which way, how soon, its name and where it starts", () => {
    const onTake = vi.fn();
    render(<RoadAheadCard suggestion={geigelHill} distanceMeters={800} onTake={onTake} />);
    expect(screen.getByTestId("free-ride-suggestion-distance").textContent).toMatch(/right in 0\.5 mi/i);
    expect(screen.getByTestId("free-ride-suggestion-label").textContent).toBe("Geigel Hill Road");
    // Half a mile ridden of the three it was away.
    expect(screen.getByTestId("free-ride-suggestion-why").textContent).toMatch(/starts in 2\.5 mi/);
    fireEvent.click(screen.getByTestId("free-ride-accept-suggestion"));
    expect(onTake).toHaveBeenCalledOnce();
  });

  it("leaves the start out when the turn is the start", () => {
    render(<RoadAheadCard suggestion={{ ...geigelHill, road: { detail: "Very twisty", awayMeters: 1_600 } }} distanceMeters={1_600} onTake={vi.fn()} />);
    expect(screen.queryByText(/starts in/)).toBeNull();
  });

  it("counts the last stretch in feet, then says now", () => {
    const { rerender } = render(<RoadAheadCard suggestion={geigelHill} distanceMeters={150} onTake={vi.fn()} />);
    expect(screen.getByTestId("free-ride-suggestion-distance").textContent).toMatch(/in 500 ft$/);
    rerender(<RoadAheadCard suggestion={geigelHill} distanceMeters={10} onTake={vi.fn()} />);
    expect(screen.getByTestId("free-ride-suggestion-distance").textContent).toMatch(/ now$/);
  });
});
