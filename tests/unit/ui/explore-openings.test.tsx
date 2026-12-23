import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExplorePanel } from "@/ui/explore/ExplorePanel";

const roads = {
  generatedAt: "2026-10-03T12:00:00Z",
  from: "2026-10-03T12:00:00Z",
  to: "2027-04-01T12:00:00Z",
  truncated: false,
  sources: [{ id: "dcnr", label: "PA DCNR", status: "fresh", reason: null }],
  events: [
    {
      id: "road",
      sourceId: "dcnr",
      roadName: "Bald Eagle forest road",
      description: "Authority opening",
      startsAt: "2026-10-03T00:00:00Z",
      endsAt: "2026-10-05T00:00:00Z",
      certainty: "published-window",
      anchor: [-77.4, 40.9],
    },
  ],
  undated: [
    {
      id: "unknown",
      sourceId: "dcnr",
      roadName: "Seasonal connector",
      description: "Seasonal access",
      anchor: [-77.5, 40.8],
    },
  ],
};
function thing(name: string, kind: "event" | "place") {
  return {
    id: name, name, kind, reason: kind === "event" ? "Car show or meet" : "Covered bridge", category: "other",
    coordinate: { lat: 40.3, lon: -75.2 }, sourceLabel: "OpenStreetMap", startsAt: kind === "event" ? new Date(Date.now() + 3_600_000).toISOString() : null,
    endsAt: null, url: null, description: null, distanceMeters: 20_000, detourMinutes: null, routeMile: null,
    estimatedArrivalAt: null, timingFit: "unknown",
  };
}
function things(answers: { readonly events: readonly unknown[]; readonly places: readonly unknown[] }) {
  const fetcher = vi.fn(async (url: string) => {
    const part = new URL(url, "http://x").searchParams.get("part") as "events" | "places";
    return Response.json({ opportunities: answers[part], sources: [], searchedRadiusMiles: 50 });
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function location() {
  const getCurrentPosition = vi.fn((ok: PositionCallback) =>
    ok({
      coords: { latitude: 40.9, longitude: -77.4 },
    } as GeolocationPosition));
  vi.stubGlobal("navigator", { geolocation: { getCurrentPosition } });
  return getCurrentPosition;
}
describe("Explore Ride and Things", () => {
  it("defaults to Ride with a real date picker and no standalone road/weekend tab", () => {
    render(<ExplorePanel entries={[]} />);
    expect(screen.getByRole("tab", { name: "Ride" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Pick date" }));
    expect(screen.getByLabelText("Ride date")).toHaveAttribute("type", "date");
  });
  it("loads only roads in Ride, shows authority and unknown dates, and filters the chosen day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-03T12:00:00Z"));
    location();
    const fetcher = vi.fn(async (url: string) => {
      expect(url).toContain("/api/road-openings?");
      return Response.json(roads);
    });
    vi.stubGlobal("fetch", fetcher);
    render(<ExplorePanel entries={[]} mapboxToken="public-test" />);
    fireEvent.click(screen.getByRole("button", { name: "Find roads near me" }));
    expect(
      await screen.findByText("Bald Eagle forest road"),
    ).toBeInTheDocument();
    expect(screen.getAllByText("PA DCNR").length).toBeGreaterThan(0);
    expect(screen.getByText("Dates not published")).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Bald Eagle forest road location map" }),
    ).toHaveAttribute("src", expect.stringContaining("api.mapbox.com"));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0]?.[0])).toContain("/api/road-openings?");
    fireEvent.click(screen.getByRole("button", { name: "Pick date" }));
    fireEvent.change(screen.getByLabelText("Ride date"), {
      target: { value: "2026-10-10" },
    });
    await waitFor(() =>
      expect(screen.queryByText("Bald Eagle forest road")).toBeNull(),
    );
    expect(screen.getByText("Dates not published")).toBeInTheDocument();
  });
  it("opens Things without requesting permission or fetching until the rider asks", async () => {
    const permission = location();
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    render(<ExplorePanel entries={[]} />);
    fireEvent.click(screen.getByRole("tab", { name: "Things" }));
    expect(await screen.findByRole("button", { name: "Use my location" })).toBeInTheDocument();
    expect(permission).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("loads Things from the planned start without a press, events and places apart", async () => {
    location();
    const fetcher = things({ events: [thing("Fall Car Show", "event")], places: [thing("Loux Covered Bridge", "place")] });
    render(<ExplorePanel entries={[]} things={{ readPlanStart: async () => ({ lat: 40.2, lon: -75.1 }) }} />);
    fireEvent.click(screen.getByRole("tab", { name: "Things" }));
    expect(await screen.findByText("Fall Car Show")).toBeInTheDocument();
    expect(await screen.findByText("Loux Covered Bridge")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /your ride’s start/ })).toBeInTheDocument();
    expect(fetcher.mock.calls.map(([url]) => new URL(String(url), "http://x").searchParams.get("part"))).toEqual(
      expect.arrayContaining(["events", "places"]),
    );
  });
  it("keeps the old list while another radius loads, and rides there only when asked", async () => {
    location();
    things({ events: [thing("Fall Car Show", "event")], places: [] });
    const onRideThere = vi.fn(async () => undefined);
    render(<ExplorePanel entries={[]} things={{ readPlanStart: async () => ({ lat: 40.2, lon: -75.1 }), onRideThere }} />);
    fireEvent.click(screen.getByRole("tab", { name: "Things" }));
    await screen.findByText("Fall Car Show");
    expect(onRideThere).not.toHaveBeenCalled();
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => undefined)));
    fireEvent.click(screen.getByRole("button", { name: /^Where and how far/ }));
    fireEvent.change(screen.getByLabelText("Riding radius"), { target: { value: "125" } });
    expect(screen.getByText("Fall Car Show")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Ride there/ }));
    expect(onRideThere).toHaveBeenCalledWith(expect.objectContaining({ name: "Fall Car Show" }), expect.objectContaining({ kind: "plan" }));
  });
  it("never says there is nothing when a source could not be asked", async () => {
    location();
    const fetcher = vi.fn(async () => Response.json({ opportunities: [], sources: [{ id: "wikimedia", status: "unavailable", reason: "No answer." }] }));
    vi.stubGlobal("fetch", fetcher);
    render(<ExplorePanel entries={[]} things={{ readPlanStart: async () => ({ lat: 40.2, lon: -75.1 }) }} />);
    fireEvent.click(screen.getByRole("tab", { name: "Things" }));
    expect(await screen.findByText("Places could not be checked right now.")).toBeInTheDocument();
    expect(screen.queryByText(/No places found|No rider events/)).toBeNull();
    const asked = fetcher.mock.calls.length;
    fireEvent.click(screen.getAllByRole("button", { name: "Try again" })[0]!);
    await waitFor(() => expect(fetcher.mock.calls.length).toBeGreaterThan(asked));
  });
});
