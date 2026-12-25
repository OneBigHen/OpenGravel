import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CatalogEntry } from "@/application/explore/catalog";
import type { RouteLibrary } from "@/application/route-library/client";
import { FLAG, type IndexRow } from "@/application/route-library/types";
import { ExplorePanel } from "@/ui/explore/ExplorePanel";
import { readLastPlace, rememberLastPlace } from "@/ui/stores/last-place";
import { createStubMapHostFactory } from "../support/stub-map-host";

const curated: CatalogEntry = {
  id: "route-1",
  source: "catalog",
  name: "Lehigh sample route",
  region: "Lehigh Valley",
  summary: "A route.",
  distanceKm: 27.5,
  bounds: { west: -75.5, south: 40.5, east: -75.2, north: 40.7 },
  geometry: [{ lon: -75.5, lat: 40.5 }, { lon: -75.2, lat: 40.7 }],
  provenance: "Sample route.",
};

function row(id: string, patch: Partial<IndexRow> = {}): IndexRow {
  return { id, n: `Ride ${id}`, k: "road", t: "twisty", q: 3, mi: 40, st: ["NC"], p: [35.5, -83.5], pp: "start", bb: null, f: FLAG.line, s: 0, c: "ACDWX4c7f_0AAC", sf: "p", ...patch };
}

function library(rows: readonly IndexRow[]): RouteLibrary {
  return { version: "v1", rows, sources: ["BestBikingRoads"], stateCounts: {}, linesFor: async () => null };
}

function stubPhone(matches: boolean): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: matches && query.includes("max-width: 760px"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.history.replaceState({}, "", "/explore");
});

describe("Explore across the country", () => {
  const rows = [
    row("a", { q: 5, n: "Cherohala Skyway", t: "scenic" }),
    row("b", { q: 4, t: "dirt" }),
    row("c", { q: 3, t: "twisty", p: null, pp: null, f: 0, c: null }),
  ];

  it("opens on the ways in, then the curated rides, then every ride best first with the quality word, the type and the credit", () => {
    render(<ExplorePanel entries={[curated]} library={library(rows)} />);
    const home = screen.getByTestId("routes-home");
    // Nobody knows where the rider is: that is asked first, and the country's best is called that, after the states.
    expect(within(home).getAllByRole("heading").map((heading) => heading.textContent).slice(0, 3)).toEqual(["Rides near you", "Browse by state", "Standouts across the country"]);
    expect(within(home).getByRole("heading", { name: "Browse by state" })).toBeInTheDocument();
    const section = screen.getByTestId("routes-section");
    expect(within(section).getByRole("heading", { name: "Across the country" })).toBeInTheDocument();
    const first = within(section).getAllByTestId("library-row")[0]!;
    expect(first).toHaveTextContent("Cherohala Skyway");
    expect(first).toHaveTextContent("Standout · Scenic");
    expect(first).toHaveTextContent("via BestBikingRoads");
    expect(first).toHaveTextContent("about");
    // A ride with no place says so, and no row draws stars.
    expect(within(section).getByText("Not on the map yet")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/★|stars/i);
    const all = screen.getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(all.lastIndexOf("/explore/route-1")).toBeLessThan(all.lastIndexOf("/explore/a"));
  });

  it("a state tile lists that state's rides, best first, and says what it is listing", async () => {
    render(<ExplorePanel entries={[curated]} library={library([...rows, row("tx", { q: 5, st: ["TX"], n: "Twisted Sisters" })])} />);
    expect(screen.getByTestId("state-TX")).toHaveAccessibleName("Texas, 1 ride");
    fireEvent.click(screen.getByTestId("state-TX"));
    await waitFor(() => expect(window.location.search).toBe("?state=TX"));
    expect(screen.getByTestId("routes-results-title")).toHaveTextContent("Rides in Texas");
    expect(within(screen.getByTestId("library-list")).getAllByTestId("library-row")).toHaveLength(1);
    expect(screen.queryByTestId("routes-home")).toBeNull();
    // The curated Lehigh ride is not in Texas, so it does not crowd the list.
    expect(screen.queryByText("Lehigh sample route")).toBeNull();
    fireEvent.click(screen.getByTestId("routes-clear"));
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(screen.getByTestId("routes-home")).toBeInTheDocument();
  });

  it("finds a ride by name or by state name in the search box", async () => {
    render(<ExplorePanel entries={[]} library={library([...rows, row("tx", { q: 5, st: ["TX"], n: "Twisted Sisters" })])} />);
    fireEvent.change(screen.getByLabelText("Search routes"), { target: { value: "sisters" } });
    await waitFor(() => expect(screen.getByTestId("routes-results-title")).toHaveTextContent("Rides matching “sisters”"));
    expect(screen.getAllByTestId("library-row")).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Search routes"), { target: { value: "north carolina" } });
    await waitFor(() => expect(screen.getAllByTestId("library-row")).toHaveLength(3));
  });

  it("Near me lists the rides that start close, best first, with how far", async () => {
    const here = { coords: { latitude: 35.5, longitude: -83.5 } };
    vi.stubGlobal("navigator", { ...navigator, geolocation: { getCurrentPosition: (ok: (p: unknown) => void) => ok(here) } });
    render(<ExplorePanel entries={[]} library={library([...rows, row("tx", { q: 5, st: ["TX"], n: "Twisted Sisters", p: [31, -99] })])} />);
    fireEvent.click(screen.getByTestId("chip-near"));
    await waitFor(() => expect(screen.getByTestId("routes-results-title")).toHaveTextContent("Rides near you"));
    const list = within(screen.getByTestId("library-list")).getAllByTestId("library-row");
    expect(list[0]).toHaveTextContent("Cherohala Skyway");
    expect(within(list[0]!).getByTestId("library-away")).toHaveTextContent("Starts near you");
    expect(screen.getByTestId("routes-results-note")).toHaveTextContent("Fewer than 5 rides start within 75 mi");
    // The count is said once, in the sentence, never as "4 rides. Fewer than 5 rides…".
    expect(screen.getByTestId("routes-results-note").textContent).not.toMatch(/^\d[\d,]* rides?\./);
  });

  /** Rides 10, 20… miles north of 40.31, -75.13, and far better known ones in Idaho and Kentucky. */
  const spread = [
    row("id", { q: 5, n: "21: Boise - Lowman - Stanley", st: ["ID"], p: [43.6, -116.2] }),
    row("ky", { q: 5, n: "15 Mile Run", st: ["KY"], p: [37.1, -87.6] }),
    row("far", { q: 5, n: "Silver Lake Road", mi: 11, st: ["PA"], p: [41.25, -75.13] }),
    row("weekend", { q: 5, n: "New Hope to Port Jervis", mi: 202, st: ["PA"], p: [40.4, -75.13] }),
    ...[1, 2, 3, 4].map((step) => row(`near-${step}`, { n: `Near ${step}`, st: ["PA"], p: [40.31 + step * 0.15, -75.13] })),
  ];
  const shownNear = () => within(screen.getByRole("list", { name: "Rides near you" })).getAllByTestId("library-row").map((each) => each.textContent ?? "");

  it("opens on rides near where the phone last was, though the browser will not say (an iPhone answers \"prompt\")", async () => {
    const getCurrentPosition = vi.fn();
    vi.stubGlobal("navigator", { ...navigator, permissions: { query: async () => ({ state: "prompt" }) }, geolocation: { getCurrentPosition } });
    rememberLastPlace({ lat: 40.31, lon: -75.13 }, "fix");
    render(<ExplorePanel entries={[]} library={library(spread)} />);
    await waitFor(() => expect(shownNear()).toHaveLength(3));
    // Close rides before a better one 65 miles off or a seven-hour one, and nothing from Idaho.
    expect(shownNear().join()).toMatch(/^Near 1.*Near 2/);
    expect(shownNear().join()).not.toContain("Port Jervis");
    expect(screen.queryByTestId("library-locate")).toBeNull();
    expect(getCurrentPosition).not.toHaveBeenCalled();
  });

  it("asks for the place when nothing is known, and one tap brings the near rides", async () => {
    vi.stubGlobal("navigator", { ...navigator, geolocation: { getCurrentPosition: (ok: (p: unknown) => void) => ok({ coords: { latitude: 40.31, longitude: -75.13 } }) } });
    render(<ExplorePanel entries={[]} library={library(spread)} />);
    fireEvent.click(screen.getByTestId("library-locate"));
    await waitFor(() => expect(shownNear()[0]).toContain("Near 1"));
    expect(readLastPlace()).toEqual({ lat: 40.31, lon: -75.13 });
    // Still the front page, not a list.
    expect(screen.getByTestId("routes-home")).toBeInTheDocument();
  });

  it("points at the states when the phone will not say", async () => {
    vi.stubGlobal("navigator", { ...navigator, geolocation: { getCurrentPosition: (_ok: unknown, no: () => void) => no() } });
    render(<ExplorePanel entries={[]} library={library(spread)} />);
    fireEvent.click(screen.getByTestId("library-locate"));
    expect(await screen.findByText("Your phone didn't say where you are. Pick your state below instead.")).toBeInTheDocument();
  });

  it("says 'Also on other sites' on a card that merged several sources, and only there", () => {
    render(<ExplorePanel entries={[]} library={library([row("m", { q: 3, f: FLAG.line | FLAG.merged }), row("s", { q: 3 })])} />);
    expect(screen.getAllByTestId("library-also-on")).toHaveLength(1);
  });

  it("shows thirty at a time", () => {
    const many = Array.from({ length: 70 }, (_, index) => row(`r${String(index).padStart(2, "0")}`));
    render(<ExplorePanel entries={[]} library={library(many)} />);
    expect(screen.getAllByTestId("library-row")).toHaveLength(30);
    fireEvent.click(screen.getByRole("button", { name: /Show more/ }));
    expect(screen.getAllByTestId("library-row")).toHaveLength(60);
    fireEvent.click(screen.getByRole("button", { name: /Show more/ }));
    expect(screen.getAllByTestId("library-row")).toHaveLength(70);
    expect(screen.queryByRole("button", { name: /Show more/ })).toBeNull();
  });

  it("renders exactly today's Explore when there is no library", () => {
    render(<ExplorePanel entries={[curated]} library={null} />);
    expect(screen.queryByTestId("routes-section")).toBeNull();
    expect(screen.queryByTestId("chip-dirt")).toBeNull();
    expect(screen.queryByTestId("routes-pill")).toBeNull();
    expect(screen.getByRole("button", { name: "Twisty" })).toBeInTheDocument();
  });

  it("offers the Map pill on a phone and switches to the map view", async () => {
    stubPhone(true);
    const hosts = createStubMapHostFactory();
    render(<ExplorePanel entries={[curated]} library={library(rows)} map={{ hostFactory: hosts.factory, basemap: "empty", onOpen: vi.fn() }} />);
    fireEvent.click(screen.getByTestId("routes-pill"));
    await waitFor(() => expect(window.location.search).toContain("view=map"));
    await waitFor(() => expect(screen.getByTestId("routes-map")).toBeInTheDocument());
    expect(screen.getByTestId("routes-pill")).toHaveTextContent("2 rides here · List");
    expect(screen.getByTestId("chip-twisty")).toBeInTheDocument();
  });

  it("drops the Map pill when a search matches nothing, so Clear filters is free", async () => {
    stubPhone(true);
    window.history.replaceState({}, "", "/explore?search=zzqqxxy");
    render(<ExplorePanel entries={[curated]} library={library(rows)} map={{ hostFactory: createStubMapHostFactory().factory, basemap: "empty", onOpen: vi.fn() }} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzqqxxy" } });
    await waitFor(() => expect(screen.getByTestId("explore-clear-filters")).toBeInTheDocument());
    expect(screen.queryByTestId("routes-pill")).toBeNull();
    fireEvent.click(screen.getByTestId("explore-clear-filters"));
    await waitFor(() => expect(screen.getByTestId("routes-pill")).toBeInTheDocument());
  });

  it("says a search matched nothing once, in the rider's own word, with Clear search (#517)", async () => {
    stubPhone(true);
    window.history.replaceState({}, "", "/explore?search=zzqqxxy");
    render(<ExplorePanel entries={[curated]} library={library(rows)} map={{ hostFactory: createStubMapHostFactory().factory, basemap: "empty", onOpen: vi.fn() }} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzqqxxy" } });
    await waitFor(() => expect(screen.getByTestId("explore-no-match")).toHaveTextContent("No rides match \u201czzqqxxy\u201d."));
    expect(screen.queryByTestId("routes-results-empty")).toBeNull();
    expect(screen.getByTestId("explore-clear-filters")).toHaveTextContent("Clear search");
  });

  it("lists only what was in view when the pill says List", async () => {
    stubPhone(true);
    window.history.replaceState({}, "", "/explore?view=list&here=-84.5,35,-83,36");
    render(<ExplorePanel entries={[curated]} library={library([...rows, row("far", { p: [44, -100], st: ["SD"] })])} map={{ hostFactory: createStubMapHostFactory().factory, basemap: "empty", onOpen: vi.fn() }} />);
    await waitFor(() => expect(screen.getByTestId("routes-here-title")).toHaveTextContent("2 rides here"));
    expect(screen.getAllByTestId("library-row")).toHaveLength(2);
    expect(screen.queryByText("Lehigh sample route")).toBeNull();
    expect(screen.getByTestId("routes-pill")).toHaveTextContent("Map");
  });
});
