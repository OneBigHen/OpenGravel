import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AlongStopsResult, MapLayersSource } from "@/application/map-layers";
import type { LocateOutcome } from "@/application/geocoding/locate-once";
import type { PlaceMatch } from "@/application/geocoding/place-search";
import { PlaceSheet } from "@/ui/place/PlaceSheet";
import { RiderToast } from "@/ui/place/RiderToast";
import { TopSearch } from "@/ui/place/TopSearch";
import { usePlaceFlow } from "@/ui/place/usePlaceFlow";
import { cssRuleRaw } from "../../helpers/app-css";
import { createRideDocumentStore, placeFinishCommand, placeStartCommand, reverseRideCommand } from "@/ui/stores/ride-document-store";
import { createPlannerUiStore } from "@/ui/stores/planner-ui-store";
import { setFrontDoorOption } from "@/ui/stores/front-door-options";
import type { PlannerPlaceServices } from "@/ui/planner/usePlannerPlaces";

const place: PlaceMatch = { id: "coffee", name: "Mountain Coffee", label: "Mountain Coffee, PA", context: "Jim Thorpe", coordinate: { lat: 40.87, lon: -75.73 }, provider: "test", openNow: true };
const rider = { lat: 40.8757, lon: -75.7324 };
const port = { search: vi.fn(async () => ({ status: "ok" as const, places: [place] })), reverse: vi.fn(async () => null) };
const services: PlannerPlaceServices = { search: port, names: { nameFor: () => undefined, request: () => undefined, subscribe: () => () => undefined, version: () => 0 } };
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks(); setFrontDoorOption("ask", false); });

function card(extra: Partial<Parameters<typeof PlaceSheet>[0]> = {}) {
  const handlers = { onDirections: vi.fn(), onSave: vi.fn(), onShare: vi.fn(), onClose: vi.fn() };
  render(<PlaceSheet place={place} rider={rider} {...handlers} {...extra}/>);
  return handlers;
}

describe("universal place sheet", () => {
  it("says how far once: the address drops a distance the line below repeats", () => {
    card({ place: { ...place, context: "1700 Hawk Mountain Rd · 0.4 mi" } });
    expect(screen.getByTestId("place-sheet")).toHaveTextContent("1700 Hawk Mountain Rd");
    expect(screen.getByTestId("place-sheet").textContent?.match(/ mi\b/g)).toHaveLength(1);
  });

  it("leads with Directions, names the place and labels straight-line distance away", () => {
    card({ driveTime: "5 min drive" });
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(place.name);
    expect(screen.getByTestId("place-card")).toHaveTextContent(place.name);
    expect(screen.getByTestId("place-sheet")).toHaveTextContent(/mi away.*5 min drive/);
    expect(screen.getByTestId("place-directions")).toHaveTextContent("Directions");
    expect(screen.queryByRole("button", { name: "Add stop" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start here" })).toBeNull();
  });
  it("offers route and dropped-pin actions only when supplied", () => {
    const add = vi.fn(), start = vi.fn();
    card({ onAddStop: add, onStart: start });
    fireEvent.click(screen.getByRole("button", { name: "Add stop" }));
    fireEvent.click(screen.getByRole("button", { name: "Start here" }));
    expect(add).toHaveBeenCalledOnce(); expect(start).toHaveBeenCalledOnce();
  });
  it("has reachable save, share and close controls", () => {
    const actions = card({ saved: true });
    fireEvent.click(screen.getByRole("button", { name: "Saved" }));
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    fireEvent.click(screen.getByRole("button", { name: "Close place details" }));
    expect(actions.onSave).toHaveBeenCalledOnce(); expect(actions.onShare).toHaveBeenCalledOnce(); expect(actions.onClose).toHaveBeenCalledOnce();
  });
  it("focuses its heading, closes with Escape and restores the invoker", () => {
    const button = document.createElement("button"); document.body.append(button); button.focus();
    const actions = card();
    expect(screen.getByRole("heading")).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(actions.onClose).toHaveBeenCalledOnce();
    cleanup(); expect(button).toHaveFocus(); button.remove();
  });
  it("keeps unknown distance and drive time honest", () => {
    card({ rider: null });
    expect(screen.getByTestId("place-sheet")).toHaveTextContent("Distance needs your location");
    expect(screen.getByTestId("place-sheet")).not.toHaveTextContent("Drive time");
  });
  it("shows the drive time only when it is known", () => {
    card({ driveTime: null });
    expect(screen.getByTestId("place-sheet")).toHaveTextContent(/mi away/);
    expect(screen.getByTestId("place-sheet")).not.toHaveTextContent("Drive time");
    card({ driveTime: "5 min drive" });
    expect(screen.getAllByTestId("place-sheet").at(-1)).toHaveTextContent("5 min drive");
  });
});

describe("top search and toast", () => {
  it("fades the chip row only while a chip is still out of sight (OG-23)", () => {
    render(<TopSearch search={{ port, onPick: vi.fn() }} bias={rider} selected activeChip={null} layerOn={() => false} onClear={vi.fn()} onChip={vi.fn()} onLayer={vi.fn()}/>);
    const row = screen.getByLabelText("Nearby places");
    // jsdom has no layout, so the row's own measures are supplied: 900 px of
    // chips in a 320 px row.
    Object.defineProperty(row, "scrollWidth", { configurable: true, value: 900 });
    Object.defineProperty(row, "clientWidth", { configurable: true, value: 320 });
    Object.defineProperty(row, "scrollLeft", { configurable: true, writable: true, value: 0 });
    fireEvent.scroll(row);
    expect(row).toHaveAttribute("data-overflow", "true");
    // Scrolled to the end (600 + 320 > 900): nothing is left to find, no fade.
    row.scrollLeft = 600;
    fireEvent.scroll(row);
    expect(row).not.toHaveAttribute("data-overflow");
    // The fade is the CSS the flag turns on, on the right edge only.
    const fade = cssRuleRaw('.og-search-chips[data-overflow="true"]', { inMedia: true });
    expect(fade).toMatch(/mask-image:\s*linear-gradient\(to right/);
    expect(fade).toMatch(/transparent\)/);
  });

  it("opens on search, the five place chips, two layer switches and the Menu, with no Ask until Settings turns it on", () => {
    render(<TopSearch search={{ port, onPick: vi.fn() }} bias={rider} selected activeChip={null} layerOn={() => false} onClear={vi.fn()} onChip={vi.fn()} onLayer={vi.fn()}/>);
    expect(screen.getByPlaceholderText("Search here")).toBeInTheDocument();
    // Clear, five place chips, two layer switches and the named Menu: nothing else competes.
    expect(screen.getAllByRole("button")).toHaveLength(9);
    expect(screen.queryByRole("button", { name: "Ask to plan a ride" })).toBeNull();
    expect(screen.queryByTestId("map-ask-open")).toBeNull();
  });
  it("renders one search, five place chips and two layer switches, and Ask once Settings has turned it on", () => {
    setFrontDoorOption("ask", true);
    const onChip = vi.fn(), onClear = vi.fn(), onLayer = vi.fn();
    render(<TopSearch search={{ port, onPick: vi.fn() }} bias={rider} selected activeChip={null} layerOn={() => false} onClear={onClear} onChip={onChip} onLayer={onLayer}/>);
    expect(screen.getByPlaceholderText("Search here")).toBeInTheDocument();
    expect(screen.queryByTestId("search-chip-twisty")).toBeNull();
    // Clear, five place chips, two layer switches, Ask, and the named Menu beside the search.
    expect(screen.getAllByRole("button")).toHaveLength(10);
    expect(screen.getByRole("button", { name: "Menu" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Ask to plan a ride" })).toHaveAttribute("aria-haspopup", "dialog");
    const gas = screen.getByTestId("search-chip-gas");
    expect(gas.querySelector("svg")).not.toBeNull();
    expect(gas).toHaveTextContent("Gas");
    expect(gas.textContent).not.toMatch(/⛽/u);
    fireEvent.click(gas);
    expect(onChip).toHaveBeenCalledWith({ id: "gas", label: "Gas", query: "gas", empty: "No gas in this area" });
    fireEvent.click(screen.getByTestId("layer-chip-twisty"));
    expect(onLayer).toHaveBeenCalledWith({ id: "twisty", layer: "great-roads", label: "Twisty roads layer" });
    expect(onChip).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByLabelText("Clear place")); expect(onClear).toHaveBeenCalledOnce();
  });
  it("expires after four seconds", () => {
    vi.useFakeTimers(); const dismiss = vi.fn();
    render(<RiderToast notice={{ id: 1, message: "Stop added" }} onDismiss={dismiss}/>);
    act(() => vi.advanceTimersByTime(3999)); expect(dismiss).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1)); expect(dismiss).toHaveBeenCalledOnce();
  });
  it("undoes with one tap and starts a fresh timeout for a new edit", () => {
    vi.useFakeTimers(); const undo = vi.fn(), dismiss = vi.fn();
    const view = render(<RiderToast notice={{ id: 1, message: "Start set", undo }} onDismiss={dismiss}/>);
    act(() => vi.advanceTimersByTime(3000));
    view.rerender(<RiderToast notice={{ id: 2, message: "Stop added", undo }} onDismiss={dismiss}/>);
    act(() => vi.advanceTimersByTime(1001)); expect(dismiss).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(undo).toHaveBeenCalledOnce(); expect(dismiss).toHaveBeenCalledOnce();
  });
});

function flow(locateStart: () => Promise<LocateOutcome> = vi.fn(async () => ({ status: "located" as const, coordinate: rider, accuracyMeters: 10, observedAt: "2026-10-25T12:00:00Z" }))) {
  const rideStore = createRideDocumentStore(), uiStore = createPlannerUiStore(), onDirectionsReady = vi.fn();
  const view = renderHook(() => usePlaceFlow({ services, search: { port, onPick: vi.fn() }, rider, locateStart, rideStore, uiStore, hasRoute: false, onMapPointAction: vi.fn(), onDirectionsReady }));
  return { ...view, rideStore, uiStore, onDirectionsReady };
}

describe("place flow", () => {
  it("a tap that places a stop leaves the stops list open; a bare tap puts the sheet away", () => {
    const view = flow();
    const tap = { type: "map-click", coordinate: rider } as never;
    act(() => { view.uiStore.getState().setSheetDetent("expanded"); view.uiStore.getState().setPlacementTool("place-stop"); });
    act(() => { view.result.current.intercept(tap); });
    expect(view.uiStore.getState().sheetDetent).toBe("expanded");
    act(() => { view.uiStore.getState().setPlacementTool("idle"); });
    act(() => { view.result.current.intercept(tap); });
    expect(view.uiStore.getState().sheetDetent).toBe("peek");
  });
  it("a category supplies map pins, frames them above the sheet, and opens a card without editing", async () => {
    const view = flow(); const before = view.rideStore.getState().document;
    render(<>{view.result.current.top}</>);
    await act(async () => fireEvent.click(screen.getByTestId("search-chip-gas")));
    expect(view.result.current.pins).toHaveLength(1);
    expect(view.result.current.pins[0]?.glyph).toBe("gas");
    expect(view.result.current.pins[0]?.coordinate).toEqual(place.coordinate);
    expect(view.uiStore.getState().fitRequest?.extent).toMatchObject({ minLat: place.coordinate.lat - .004, maxLat: place.coordinate.lat + .004 });
    render(<>{view.result.current.sheet}</>);
    fireEvent.click(screen.getByTestId("category-result"));
    expect(view.rideStore.getState().document).toBe(before);
    expect(view.result.current.pins[0]?.selected).toBe(true);
  });
  it("hopping to a second result keeps Back to results on the first results view (#397 review)", async () => {
    const second: PlaceMatch = { ...place, id: "bakery", name: "Hill Bakery", label: "Hill Bakery, PA", coordinate: { lat: 40.88, lon: -75.74 } };
    port.search.mockResolvedValueOnce({ status: "ok", places: [place, second] });
    const view = flow();
    const results = { minLat: 40.8, minLon: -75.8, maxLat: 40.95, maxLon: -75.65 };
    render(<>{view.result.current.top}</>);
    await act(async () => fireEvent.click(screen.getByTestId("search-chip-gas")));
    act(() => view.result.current.onViewport(results));
    render(<>{view.result.current.sheet}</>);
    act(() => fireEvent.click(screen.getAllByTestId("category-result")[0]!));
    // The map zooms in on the first place, then the rider taps the second pin.
    act(() => view.result.current.onViewport({ minLat: 40.86, minLon: -75.74, maxLat: 40.88, maxLon: -75.72 }));
    act(() => { view.result.current.intercept({ type: "place-click", placeId: "search:bakery" } as never); });
    expect(view.result.current.pins.find((pin) => pin.selected)?.pill).toBe("Hill Bakery");
    act(() => view.result.current.dismissSheet());
    expect(view.uiStore.getState().fitRequest?.extent).toEqual(results);
  });
  it("an empty category names what is missing and searches the map view on request", async () => {
    const view = flow();
    vi.mocked(port.search).mockResolvedValueOnce({ status: "ok", places: [] });
    render(<>{view.result.current.top}</>);
    await act(async () => fireEvent.click(screen.getByTestId("search-chip-gas")));
    act(() => view.result.current.onViewport({ minLat: 40, maxLat: 41, minLon: -76, maxLon: -75 }));
    render(<>{view.result.current.sheet}</>);
    expect(screen.getByTestId("category-results")).toHaveTextContent("No gas in this area");
    expect(screen.queryByText(/No places found here/)).toBeNull();
    await act(async () => fireEvent.click(screen.getByTestId("search-this-area")));
    expect(port.search).toHaveBeenLastCalledWith("gas", expect.objectContaining({ bias: { lat: 40.5, lon: -75.5 } }));
    expect(view.result.current.pins).toHaveLength(1);
  });
  it("a layer chip switches the road overlay instead of searching places", async () => {
    const view = flow();
    render(<>{view.result.current.top}</>);
    // The map opens clear, with only the rides drawn: the first tap puts the
    // twisty roads on it and the next takes them off.
    expect(screen.getByTestId("layer-chip-twisty")).toHaveAttribute("aria-pressed", "false");
    await act(async () => fireEvent.click(screen.getByTestId("layer-chip-twisty")));
    expect(port.search).not.toHaveBeenCalled();
    expect(JSON.parse(window.localStorage.getItem("ogv.map-layers.v1") ?? "[]")).toContain("great-roads");
    render(<>{view.result.current.toast}</>);
    expect(screen.getByTestId("rider-toast")).toHaveTextContent("Twisty roads layer on");
    await act(async () => fireEvent.click(screen.getByTestId("layer-chip-twisty")));
    expect(JSON.parse(window.localStorage.getItem("ogv.map-layers.v1") ?? "[]")).not.toContain("great-roads");
  });
  it("shares its own coordinate and the app, never a Google Maps link, and says so", async () => {
    const share = vi.fn(async (data: ShareData) => { void data; });
    Object.defineProperty(navigator, "share", { configurable: true, value: share });
    const view = flow();
    act(() => view.result.current.composerSearch?.onPick("finish", place, "coffee"));
    render(<>{view.result.current.sheet}</>);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Share" })));
    expect(share).toHaveBeenCalledOnce();
    const payload = share.mock.calls[0]?.[0] as { readonly text: string; readonly url?: string };
    expect(payload.text).toBe("Mountain Coffee — 40.87000, -75.73000");
    expect(payload.url).toBe(window.location.origin);
    expect(JSON.stringify(payload)).not.toContain("google");
    render(<>{view.result.current.toast}</>);
    expect(screen.getByTestId("rider-toast")).toHaveTextContent("Place shared");
    Reflect.deleteProperty(navigator, "share");
  });
  it("copies the place when the share sheet refuses", async () => {
    const share = vi.fn(async (data: ShareData) => { void data; throw new Error("not allowed"); });
    const writeText = vi.fn(async (text: string) => { void text; });
    Object.defineProperty(navigator, "share", { configurable: true, value: share });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const view = flow();
    act(() => view.result.current.composerSearch?.onPick("finish", place, "coffee"));
    render(<>{view.result.current.sheet}</>);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Share" })));
    expect(share).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledOnce();
    render(<>{view.result.current.toast}</>);
    expect(screen.getByTestId("rider-toast")).toHaveTextContent("Place copied");
    Reflect.deleteProperty(navigator, "share");
    Reflect.deleteProperty(navigator, "clipboard");
  });
  it("copies the same place when the phone has no share sheet", async () => {
    const writeText = vi.fn(async (text: string) => { void text; });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
    const view = flow();
    act(() => view.result.current.composerSearch?.onPick("finish", place, "coffee"));
    render(<>{view.result.current.sheet}</>);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Share" })));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("Mountain Coffee — 40.87000, -75.73000"));
    expect(writeText.mock.calls[0]?.[0]).not.toContain("google");
    render(<>{view.result.current.toast}</>);
    expect(screen.getByTestId("rider-toast")).toHaveTextContent("Place copied");
    Reflect.deleteProperty(navigator, "clipboard");
  });
  it("calls the start action the same thing for a searched place as for a pin", () => {
    const view = flow();
    act(() => view.result.current.composerSearch?.onPick("start", place, "coffee"));
    render(<>{view.result.current.sheet}</>);
    expect(screen.getByRole("button", { name: "Start here" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use as start" })).toBeNull();
  });
  it("a search pick never authors the ride; Directions plans once and Undo restores it", async () => {
    const view = flow(); const before = view.rideStore.getState().document;
    act(() => view.result.current.composerSearch?.onPick("finish", place, "coffee"));
    expect(view.rideStore.getState().document).toBe(before);
    render(<>{view.result.current.sheet}</>);
    await act(async () => fireEvent.click(screen.getByTestId("place-directions")));
    expect(view.onDirectionsReady).toHaveBeenCalledOnce();
    expect(view.uiStore.getState().fitRequest?.extent).toBeNull();
    expect(view.uiStore.getState().cameraUserOwned).toBe(false);
    expect(view.rideStore.getState().document.intent.start?.coordinate).toEqual(rider);
    expect(view.rideStore.getState().document.intent.finish?.coordinate).toEqual(place.coordinate);
    render(<>{view.result.current.toast}</>);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(view.rideStore.getState().document.intent).toEqual(before.intent);
  });
  it("What's here opens a pin without editing or planning", () => {
    const view = flow(); const before = view.rideStore.getState().document;
    act(() => view.result.current.pointAction("info", place.coordinate));
    render(<>{view.result.current.sheet}</>);
    expect(screen.getByRole("heading")).toHaveTextContent("Dropped pin");
    expect(view.rideStore.getState().document).toBe(before);
    expect(view.onDirectionsReady).not.toHaveBeenCalled();
  });
  it("Directions to here uses current location, never an old authored start", async () => {
    const view = flow();
    act(() => view.rideStore.getState().dispatch(placeStartCommand(view.rideStore.getState().document, { lat: 30, lon: -70 })));
    await act(async () => view.result.current.pointAction("finish", place.coordinate));
    expect(view.rideStore.getState().document.intent.start?.coordinate).toEqual(rider);
    expect(view.onDirectionsReady).toHaveBeenCalledOnce();
  });
  it("leaves start empty and does not plan when location is denied", async () => {
    const view = flow(async () => ({ status: "failed", code: "permission-denied" }));
    act(() => view.rideStore.getState().dispatch(placeStartCommand(view.rideStore.getState().document, rider)));
    await act(async () => view.result.current.pointAction("finish", place.coordinate));
    expect(view.rideStore.getState().document.intent.start).toBeNull();
    expect(view.rideStore.getState().document.intent.finish?.coordinate).toEqual(place.coordinate);
    expect(view.onDirectionsReady).not.toHaveBeenCalled();
  });
  it("does not overwrite a newer ride edit while location is arriving", async () => {
    let resolve: (value: LocateOutcome) => void = () => undefined;
    const view = flow(() => new Promise<LocateOutcome>((done) => { resolve = done; }));
    act(() => view.result.current.pointAction("finish", place.coordinate));
    act(() => view.rideStore.getState().dispatch(placeStartCommand(view.rideStore.getState().document, { lat: 30, lon: -70 })));
    const edited = view.rideStore.getState().document;
    await act(async () => resolve({ status: "located", coordinate: rider, accuracyMeters: 10, observedAt: "2026-10-25T12:00:00Z" }));
    expect(view.rideStore.getState().document).toBe(edited);
    expect(view.onDirectionsReady).not.toHaveBeenCalled();
  });

});

const plannedRoute = {
  routeId: "test", geometry: [rider, place.coordinate], durationSeconds: 360, distanceMeters: 700,
};
const pumpResults: AlongStopsResult = { available: true, stops: [{
  alongMeters: 300, offMeters: 0, feature: { id: "pump", name: "Hilltop Gas", layerId: "fuel",
    geometry: { type: "Point", coordinates: [-75.731, 40.872] }, weight: null, detail: null },
}] };

function routeStopFlow(along?: MapLayersSource["along"], route = plannedRoute) {
  const rideStore = createRideDocumentStore(), uiStore = createPlannerUiStore();
  rideStore.getState().dispatch(placeStartCommand(rideStore.getState().document, rider));
  rideStore.getState().dispatch(placeFinishCommand(rideStore.getState().document, place.coordinate));
  const mapLayers: MapLayersSource = { ...(along ? { along } : {}), load: vi.fn(), trafficTileUrl: null };
  function Surface({ selected }: { selected: typeof plannedRoute }) {
    const flow = usePlaceFlow({
      services, search: { port, onPick: vi.fn() }, rider, locateStart: vi.fn(), rideStore, uiStore,
      hasRoute: true, route: selected, mapLayers, onMapPointAction: vi.fn(), onDirectionsReady: vi.fn(),
    });
    return <>{flow.tabs}{flow.sheet}{flow.toast}</>;
  }
  const view = render(<Surface selected={route} />);
  return { rideStore, selectRoute: (selected: typeof plannedRoute) => view.rerender(<Surface selected={selected} />) };
}

it("opens gas along a planned route and adds the selected pump in one tap", async () => {
  const along = vi.fn(async () => pumpResults);
  const { rideStore } = routeStopFlow(along);

  await act(async () => fireEvent.click(screen.getByTestId("search-chip-gas")));
  expect(along).toHaveBeenCalledWith([[-75.7324, 40.8757], [-75.73, 40.87]], "fuel", expect.any(AbortSignal));
  expect(port.search).not.toHaveBeenCalled();
  expect(rideStore.getState().document.intent.stops).toHaveLength(0);
  expect(screen.getByTestId("category-result")).toHaveTextContent("Hilltop Gas");
  fireEvent.click(screen.getByTestId("category-add-stop"));
  expect(rideStore.getState().document.intent.stops[0]?.label).toBe("Hilltop Gas");
  expect(screen.queryByTestId("category-results")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(rideStore.getState().document.intent.stops).toHaveLength(0);
});

it("dismisses the stop Undo after an endpoint swap", async () => {
  const { rideStore } = routeStopFlow(async () => pumpResults);
  await act(async () => fireEvent.click(screen.getByTestId("search-chip-gas")));
  fireEvent.click(screen.getByTestId("category-add-stop"));
  expect(screen.getByRole("button", { name: "Undo" })).toBeVisible();

  act(() => rideStore.getState().dispatch(reverseRideCommand(rideStore.getState().document)));
  const intent = rideStore.getState().document.intent;
  expect(intent.start?.coordinate).toEqual(place.coordinate);
  expect(intent.stops).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

it("discards results and their place card on a different route selection", async () => {
  const { selectRoute } = routeStopFlow(async () => pumpResults);
  await act(async () => fireEvent.click(screen.getByTestId("search-chip-gas")));
  fireEvent.click(screen.getByTestId("category-result"));
  expect(screen.getByRole("button", { name: "Add stop" })).toBeVisible();

  selectRoute({ ...plannedRoute, routeId: "alternative" });
  expect(screen.queryByRole("button", { name: "Add stop" })).toBeNull();
  expect(screen.queryByTestId("category-results")).toBeNull();
  selectRoute(plannedRoute);
  expect(screen.queryByTestId("category-result")).toBeNull();
});

it("ignores an old along-route response even after switching back", async () => {
  let finishSearch!: (result: AlongStopsResult) => void;
  const along = vi.fn((_line, _layer, _signal) => new Promise<AlongStopsResult>(resolve => { finishSearch = resolve; }));
  const { selectRoute } = routeStopFlow(along);
  fireEvent.click(screen.getByTestId("search-chip-gas"));
  selectRoute({ ...plannedRoute, routeId: "alternative" });
  await act(async () => finishSearch(pumpResults));
  expect(screen.queryByTestId("category-results")).toBeNull();
  expect(along.mock.calls[0]?.[2]).toHaveProperty("aborted", true);
  selectRoute(plannedRoute);
  expect(screen.queryByTestId("category-result")).toBeNull();
});

it.each([
  ["missing", undefined],
  ["unavailable", async () => ({ available: false, stops: [] })],
  ["down", async () => { throw new Error("offline"); }],
] satisfies [string, MapLayersSource["along"]][])("offers nearby search when the along-route source is %s", async (_label, along) => {
  routeStopFlow(along);
  await act(async () => fireEvent.click(screen.getByTestId("search-chip-gas")));
  expect(screen.getByTestId("category-results")).toHaveTextContent("Can’t check stops along this ride");

  await act(async () => fireEvent.click(screen.getByTestId("search-this-area")));
  expect(port.search).toHaveBeenCalledOnce();
  expect(screen.getByTestId("category-results")).toHaveAccessibleName("Gas nearby");
  expect(screen.getByTestId("category-result")).toHaveTextContent(place.name);
  expect(screen.getByTestId("category-add-stop")).toBeVisible();
});

it("displays arrival and closing time in the stop's time zone", async () => {
  vi.setSystemTime(new Date("2026-12-12T18:30:00Z"));
  const format = Date.prototype.toLocaleTimeString;
  vi.spyOn(Date.prototype, "toLocaleTimeString").mockImplementation(function (this: Date, locale, options) {
    return format.call(this, locale, { timeZone: "America/Chicago", ...options });
  });
  const route = { ...plannedRoute, durationSeconds: 60 };
  routeStopFlow(async () => ({ available: true, stops: pumpResults.stops.map(stop => ({
    ...stop, alongMeters: 0, feature: { ...stop.feature, hours: {
      zone: "America/New_York", ranges: [["2026-12-12T08:00", "2026-12-12T14:00"]],
    } },
  })) }), route);

  await act(async () => fireEvent.click(screen.getByTestId("search-chip-gas")));
  expect(screen.getByTestId("category-result")).toHaveTextContent("about 1:30 pm");
  expect(screen.getByTestId("category-result")).toHaveTextContent("Open till 2 pm");
});
