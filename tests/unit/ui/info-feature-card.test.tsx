import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { InfoFeature } from "@/application/map-layers";
import { InfoFeatureCard } from "@/ui/layers/InfoFeatureCard";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const TWISTY_ROAD: InfoFeature = {
  id: "curvy:1",
  layerId: "great-roads",
  name: "Pine Creek Road",
  detail: "Very twisty · 8.2 mi",
  weight: 0.9,
  geometry: {
    type: "LineString",
    coordinates: [
      [0, 0],
      [0.05, 0],
      [0.1, 0],
    ],
  },
};

const GRAVEL_ROAD: InfoFeature = {
  id: "gravel:1",
  layerId: "gravel",
  name: "Old Mine Track",
  detail: "Surveyed gravel · confidence 70%",
  weight: 0.7,
  geometry: {
    type: "LineString",
    coordinates: [
      [0, 0],
      [0.1, 0],
    ],
  },
};

const FUEL_STOP: InfoFeature = {
  id: "tomtom:1",
  layerId: "fuel",
  name: "Valley Gas",
  detail: null,
  weight: null,
  geometry: { type: "Point", coordinates: [-75.31, 40.02] },
};

describe("InfoFeatureCard ride this road", () => {
  it("offers a tapped twisty road as a ride, entered at the near end", () => {
    const onRideRoad = vi.fn();
    render(
      <InfoFeatureCard
        feature={TWISTY_ROAD}
        onClose={vi.fn()}
        onRideRoad={onRideRoad}
        rideRoadReference={{ lon: -0.05, lat: 0 }}
      />,
    );
    fireEvent.click(screen.getByTestId("info-feature-ride-road"));
    expect(onRideRoad).toHaveBeenCalledTimes(1);
    const [entry, exit, name] = onRideRoad.mock.calls[0]!;
    expect(name).toBe("Pine Creek Road");
    expect(entry.lon).toBeCloseTo(0.005, 6);
    expect(exit.lon).toBeCloseTo(0.095, 6);
  });

  it("offers a tapped gravel road too, and enters it from the other end", () => {
    const onRideRoad = vi.fn();
    render(
      <InfoFeatureCard
        feature={GRAVEL_ROAD}
        onClose={vi.fn()}
        onRideRoad={onRideRoad}
        rideRoadReference={{ lon: 0.15, lat: 0 }}
      />,
    );
    fireEvent.click(screen.getByTestId("info-feature-ride-road"));
    const [entry, exit] = onRideRoad.mock.calls[0]!;
    expect(entry.lon).toBeCloseTo(0.095, 6);
    expect(exit.lon).toBeCloseTo(0.005, 6);
  });

  it("keeps the drawn order when the planner has neither a stop nor a start", () => {
    const onRideRoad = vi.fn();
    render(
      <InfoFeatureCard
        feature={TWISTY_ROAD}
        onClose={vi.fn()}
        onRideRoad={onRideRoad}
        rideRoadReference={null}
      />,
    );
    fireEvent.click(screen.getByTestId("info-feature-ride-road"));
    const [entry, exit] = onRideRoad.mock.calls[0]!;
    expect(entry.lon).toBeCloseTo(0.005, 6);
    expect(exit.lon).toBeCloseTo(0.095, 6);
  });

  it("shows no road action when the host cannot add one", () => {
    render(<InfoFeatureCard feature={TWISTY_ROAD} onClose={vi.fn()} />);
    expect(screen.queryByTestId("info-feature-ride-road")).not.toBeInTheDocument();
    expect(screen.queryByTestId("info-feature-add-stop")).not.toBeInTheDocument();
  });

  it("leaves 'Add as stop' alone for a point stop, with no road action", () => {
    const onAddStop = vi.fn();
    const onRideRoad = vi.fn();
    render(
      <InfoFeatureCard
        feature={FUEL_STOP}
        onClose={vi.fn()}
        onAddStop={onAddStop}
        onRideRoad={onRideRoad}
      />,
    );
    expect(screen.queryByTestId("info-feature-ride-road")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("info-feature-add-stop"));
    expect(onAddStop).toHaveBeenCalledWith({ lon: -75.31, lat: 40.02 }, "Valley Gas");
    expect(onRideRoad).not.toHaveBeenCalled();
  });
});

it("offers the selected road geometry for avoidance", () => {
  const onAvoidRoad = vi.fn();
  render(<InfoFeatureCard feature={TWISTY_ROAD} onClose={vi.fn()} onAvoidRoad={onAvoidRoad} />);
  fireEvent.click(screen.getByRole("button", { name: "Avoid this road" }));
  expect(onAvoidRoad).toHaveBeenCalledWith([{ lon: 0, lat: 0 }, { lon: 0.05, lat: 0 }, { lon: 0.1, lat: 0 }], "Pine Creek Road");
});

const CURATED_RIDE: InfoFeature = {
  id: "catalog:fb-loop",
  layerId: "rider-picked",
  name: "Loyalsock State Forest Loop",
  detail: "96 mi · 25% unpaved · 24 mi",
  weight: null,
  catalogRide: {
    routeId: "fb-loop",
    miles: 96,
    surface: { unpavedMiles: 24, unpavedKind: "unpaved" },
  },
  geometry: {
    type: "LineString",
    coordinates: [
      [-76.8, 41.4],
      [-76.6, 41.5],
    ],
  },
};

describe("InfoFeatureCard curated ride", () => {
  it("shows the route's own miles and surface, and the source credit", () => {
    render(<InfoFeatureCard feature={CURATED_RIDE} onClose={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Loyalsock State Forest Loop" })).toBeInTheDocument();
    expect(screen.getByText("96 mi")).toBeInTheDocument();
    expect(screen.getByTestId("curated-ride-surface")).toHaveTextContent("25% unpaved · 24 mi");
    expect(screen.getByText(/From PA Adventure Bike Rides/)).toBeInTheDocument();
  });

  it("never calls an unknown surface paved", () => {
    render(
      <InfoFeatureCard
        feature={{ ...CURATED_RIDE, catalogRide: { routeId: "x", miles: 96, surface: null } }}
        onClose={vi.fn()}
      />,
    );
    const surface = screen.getByTestId("curated-ride-surface");
    expect(surface).toHaveTextContent("Surface unknown");
    expect(surface.textContent ?? "").not.toMatch(/paved/i);
  });

  it("opens the tapped route only when 'Ride this' is pressed", () => {
    const onRideThisRoute = vi.fn().mockResolvedValue(undefined);
    render(
      <InfoFeatureCard feature={CURATED_RIDE} onClose={vi.fn()} onRideThisRoute={onRideThisRoute} />,
    );
    expect(onRideThisRoute).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("info-feature-ride-this"));
    expect(onRideThisRoute).toHaveBeenCalledWith("fb-loop");
  });

  it("says so when the ride cannot be opened, instead of failing silently", async () => {
    const onRideThisRoute = vi.fn().mockRejectedValue(new Error("offline"));
    render(
      <InfoFeatureCard feature={CURATED_RIDE} onClose={vi.fn()} onRideThisRoute={onRideThisRoute} />,
    );
    fireEvent.click(screen.getByTestId("info-feature-ride-this"));
    expect(await screen.findByText(/could not be opened/)).toBeInTheDocument();
    expect(screen.getByTestId("info-feature-ride-this")).toBeEnabled();
  });

  it("offers no ride action when the map cannot open rides", () => {
    render(<InfoFeatureCard feature={CURATED_RIDE} onClose={vi.fn()} />);
    expect(screen.queryByTestId("info-feature-ride-this")).not.toBeInTheDocument();
  });

  it("shows a stop's hours and what it and a road look like", async () => {
    const photo = { id: "7", thumbUrl: "https://cdn.test/7.jpg", capturedAt: "2024-05-01T00:00:00.000Z", lat: 40, lon: -75, distanceMeters: 12, viewerUrl: "https://www.mapillary.com/app/?pKey=7" };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ available: true, photos: [photo] }))));
    const { unmount } = render(<InfoFeatureCard feature={{ ...FUEL_STOP, openNow: undefined, hours: { zone: "America/New_York", ranges: [["2000-01-01T00:00", "2100-01-01T00:00"]] } } as InfoFeature} onClose={() => undefined} />);
    expect(screen.getByText("Open now")).toBeInTheDocument();
    expect(await screen.findByTestId("street-photos")).toBeInTheDocument();
    unmount();
    render(<InfoFeatureCard feature={TWISTY_ROAD} onClose={() => undefined} />);
    expect(await screen.findByTestId("road-looks")).toBeInTheDocument();
  });
});
