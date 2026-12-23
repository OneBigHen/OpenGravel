/**
 * Weather along the route, drawn (MAP-EXPERIENCE-NEXT Wave 2, item 7).
 *
 * The strip has four things to get right: a headline with a glyph, one cell per
 * sample at its own hour, a dash — never 0% and never a clear sky — wherever the
 * reading is unknown, and quiet one-liners while it loads or when the provider
 * is down. The planner wrapper is checked too, because the departure it asks
 * about has to be the ride's own.
 */

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RouteWeatherReport, RouteWeatherSample } from "@/application/weather/route-weather";
import type { Coordinate } from "@/domain/ride/types";
import { PlannerRouteWeather } from "@/ui/planner/PlannerRouteWeather";
import { RouteWeatherStrip, routeWeatherGlyph } from "@/ui/weather/RouteWeatherStrip";
import type { RouteWeatherState } from "@/ui/weather/useRouteWeather";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const ZONE = "America/New_York";

function sample(overrides: Partial<RouteWeatherSample> = {}): RouteWeatherSample {
  return {
    coordinate: { lon: -75.5, lat: 40.2 },
    alongMeters: 0,
    mile: 0,
    elapsedSeconds: 0,
    eta: "2026-10-27T19:00:00.000Z",
    tempF: 61,
    rainChancePct: 10,
    windMph: 8,
    shortForecast: "Mostly Sunny",
    ...overrides,
  };
}

function report(overrides: Partial<RouteWeatherReport> = {}): RouteWeatherReport {
  return {
    source: "nws",
    samples: [
      sample({ mile: 0, alongMeters: 0, elapsedSeconds: 0, tempF: 61, rainChancePct: 10 }),
      sample({ mile: 12, alongMeters: 19_300, elapsedSeconds: 1800, eta: "2026-10-27T19:30:00.000Z", tempF: 64, rainChancePct: 45 }),
      sample({ mile: 24, alongMeters: 38_600, elapsedSeconds: 3600, eta: "2026-10-27T20:00:00.000Z", tempF: 63, rainChancePct: 80 }),
    ],
    headline: "Rain from mile 24 around 4 PM",
    forecastAvailable: true,
    ...overrides,
  };
}

function ready(value: RouteWeatherReport): RouteWeatherState {
  return { status: "ready", report: value };
}

function cells(): HTMLElement[] {
  return screen.getAllByTestId("route-weather-cell");
}

describe("RouteWeatherStrip", () => {
  it("draws the headline with a rain glyph and one cell per sample", () => {
    render(<RouteWeatherStrip state={ready(report())} timeZone={ZONE} />);

    const headline = screen.getByTestId("route-weather-headline");
    expect(headline).toHaveTextContent("Rain from mile 24 around 4 PM");
    expect(headline.querySelector(".og-route-weather__glyph")).toHaveAttribute("data-kind", "rain");

    const strip = cells();
    expect(strip).toHaveLength(3);
    expect(strip.map((cell) => cell.getAttribute("data-mile"))).toEqual(["0", "12", "24"]);
    // The hour the rider is there, in the zone they ride in (EDT, UTC−4).
    expect(within(strip[0]!).getByText("3 PM")).toBeInTheDocument();
    expect(within(strip[0]!).getByText("61°")).toBeInTheDocument();
    expect(within(strip[0]!).getByText("10%")).toBeInTheDocument();
    // The bar follows the chance: dry, then a maybe, then rain.
    expect(strip.map((cell) => cell.getAttribute("data-rain"))).toEqual(["low", "mid", "high"]);
  });

  it("is sunny only when every sample carries a chance below the rain threshold", () => {
    const dry = report({
      samples: [sample({ mile: 0, rainChancePct: 0 }), sample({ mile: 12, rainChancePct: 15 })],
      headline: "Dry the whole way",
    });
    expect(routeWeatherGlyph(dry)).toBe("dry");

    render(<RouteWeatherStrip state={ready(dry)} timeZone={ZONE} />);
    expect(screen.getByTestId("route-weather-headline").querySelector(".og-route-weather__glyph"))
      .toHaveAttribute("data-kind", "dry");
    expect(cells().map((cell) => cell.getAttribute("data-rain"))).toEqual(["none", "low"]);
  });

  it("shows a dash rather than a dry cell when a sample has no reading", () => {
    const partlyUnknown = report({
      samples: [
        sample({ mile: 0, rainChancePct: 10 }),
        sample({ mile: 12, rainChancePct: null, tempF: null, eta: null }),
      ],
      headline: "Mostly dry, but part of the route has no forecast",
    });

    // One gap is enough to stop the glyph claiming clear weather.
    expect(routeWeatherGlyph(partlyUnknown)).toBe("unknown");
    // Rain a sample does carry is a fact, gap or no gap.
    expect(
      routeWeatherGlyph(report({ samples: [sample({ rainChancePct: 70 }), sample({ rainChancePct: null })] })),
    ).toBe("rain");

    render(<RouteWeatherStrip state={ready(partlyUnknown)} timeZone={ZONE} />);
    expect(screen.getByTestId("route-weather-headline").querySelector(".og-route-weather__glyph"))
      .toHaveAttribute("data-kind", "unknown");

    const unknown = cells()[1]!;
    expect(unknown).toHaveAttribute("data-rain", "unknown");
    expect(within(unknown).getAllByText("—")).toHaveLength(3);
    expect(within(unknown).queryByText("0%")).not.toBeInTheDocument();
    // No fill to mistake for a dry bar: the track itself is hatched.
    expect(unknown.querySelector(".og-route-weather__bar")).toBeNull();
  });

  it("keeps the sample's hour when only the sky is unknown", () => {
    const noSky = report({
      samples: [sample({ mile: 0, rainChancePct: null, tempF: null })],
      headline: "Forecast along the route is unavailable",
      forecastAvailable: false,
    });
    render(<RouteWeatherStrip state={ready(noSky)} timeZone={ZONE} />);

    expect(cells()[0]!).toHaveTextContent("3 PM");
    expect(cells()[0]!).toHaveAttribute("data-rain", "unknown");
  });

  it("counts the trip in hours in a zone it was given, and leaves them blank otherwise", () => {
    const noZone = report({ samples: [sample({ eta: "2026-10-27T19:00:00.000Z" })] });
    render(<RouteWeatherStrip state={ready(noZone)} timeZone="not/a-zone" />);
    expect(within(cells()[0]!).getByText("—")).toBeInTheDocument();
  });

  it("is one quiet line while loading, with no strip and no invented sky", () => {
    render(<RouteWeatherStrip state={{ status: "loading" }} />);

    expect(screen.getByTestId("route-weather-loading")).toHaveTextContent("Checking the weather along the route…");
    expect(screen.queryByTestId("route-weather")).not.toBeInTheDocument();
    expect(screen.queryByTestId("route-weather-cells")).not.toBeInTheDocument();
  });

  it("is one quiet line when the provider is unavailable", () => {
    render(<RouteWeatherStrip state={{ status: "unavailable", reason: "busy" }} />);

    expect(screen.getByTestId("route-weather-unavailable")).toHaveTextContent(
      "Weather along the route is unavailable right now.",
    );
    expect(screen.queryByTestId("route-weather")).not.toBeInTheDocument();
  });

  it("draws nothing before there is a departure to place the ride against", () => {
    const { container } = render(<RouteWeatherStrip state={{ status: "idle" }} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("PlannerRouteWeather", () => {
  const LINE: readonly Coordinate[] = [
    { lon: -75.91, lat: 40.61 },
    { lon: -75.8, lat: 40.6 },
    { lon: -75.62, lat: 40.55 },
  ];
  const ROUTE = { geometry: LINE, durationSeconds: 3600 };

  function stubFetch(value: RouteWeatherReport): ReturnType<typeof vi.fn> {
    const mock = vi.fn(async () => Response.json({ report: value }));
    vi.stubGlobal("fetch", mock);
    return mock;
  }

  it("asks about the ride's own departure and duration", async () => {
    const fetchMock = stubFetch(report());
    render(
      <PlannerRouteWeather
        route={ROUTE}
        departure={{ kind: "future", at: "2026-10-27T15:00:00.000Z" }}
        time={{ kind: "none" }}
      />,
    );

    expect(await screen.findByTestId("route-weather")).toBeInTheDocument();
    expect(screen.getByTestId("route-weather-headline")).toHaveTextContent("Rain from mile 24 around 4 PM");

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body["departureTime"]).toBe("2026-10-27T15:00:00.000Z");
    expect(body["durationSeconds"]).toBe(3600);
    expect(body["line"]).toEqual(LINE.map((point) => ({ lon: point.lon, lat: point.lat })));
  });

  it("requests the actual departure so a 50-minute ride finishes in the 4 PM forecast", async () => {
    vi.setSystemTime(new Date("2026-07-01T19:14:00.000Z"));
    const fetchMock = stubFetch(report());
    render(<PlannerRouteWeather route={{ ...ROUTE, durationSeconds: 3000 }} departure={{ kind: "now" }} time={{ kind: "none" }} />);

    expect(await screen.findByTestId("route-weather")).toBeInTheDocument();
    // The card also asks for the best time to ride; this test reads the forecast request.
    const [, init] = (fetchMock.mock.calls as unknown as [string, RequestInit][]).find(([url]) => !String(url).includes("ride-window"))!;
    expect(JSON.parse(String(init.body))).toMatchObject({
      departureTime: "2026-07-01T19:14:00.000Z", durationSeconds: 3000,
    });
  });

  it("warns about a pre-sunrise start even when the finish is in daylight", async () => {
    vi.setSystemTime(new Date("2026-07-01T09:00:00.000Z"));
    stubFetch(report({ samples: [sample()] }));
    render(<PlannerRouteWeather route={ROUTE} departure={{ kind: "now" }} time={{ kind: "none" }} />);

    expect(await screen.findByTestId("ride-verdict")).toHaveTextContent("Starts in the dark");
  });

  it("promises no light or hour to leave when the ride starts far away", async () => {
    vi.setSystemTime(new Date("2026-07-01T09:00:00.000Z"));
    const fetchMock = stubFetch(report({ samples: [sample()] }));
    render(<PlannerRouteWeather route={ROUTE} departure={{ kind: "now" }} time={{ kind: "none" }} toStart="70 mi to the start" />);

    expect(await screen.findByTestId("ride-verdict")).toHaveTextContent("Low chance of rain");
    expect(screen.getByTestId("ride-daylight")).toHaveTextContent("70 mi to the start first. This forecast is for being there now.");
    expect(screen.queryByText(/sunset|sunrise|dark|Leave in an hour/i)).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("ride-window"))).toBe(false);
  });

  it("reports unknown departure daylight when solar crossings cannot be calculated", async () => {
    stubFetch(report({ samples: [sample()] }));
    render(<PlannerRouteWeather
      route={{ ...ROUTE, geometry: [{ lat: 89, lon: -75 }, LINE[2]!] }}
      departure={{ kind: "future", at: "2026-07-02T15:00:00.000Z" }}
      time={{ kind: "none" }}
    />);

    expect(await screen.findByTestId("ride-verdict")).toHaveTextContent("Departure daylight unknown");
  });

  it("keeps the elevation and the ride when the weather is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("busy", { status: 503 })));
    render(
      <PlannerRouteWeather
        route={ROUTE}
        departure={{ kind: "future", at: "2026-10-28T15:00:00.000Z" }}
        time={{ kind: "none" }}
      />,
    );

    expect(await screen.findByTestId("route-weather-unavailable")).toBeVisible();
    expect(screen.queryByTestId("route-weather")).not.toBeInTheDocument();
  });

  it("draws nothing without a route", () => {
    const fetchMock = stubFetch(report());
    const { container } = render(
      <PlannerRouteWeather route={null} departure={{ kind: "now" }} time={{ kind: "none" }} />,
    );

    expect(container).toBeEmptyDOMElement();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("PlannerRouteWeather: rain already on the dirt", () => {
  const LINE: readonly Coordinate[] = [
    { lon: -77.9, lat: 40.9 },
    { lon: -77.8, lat: 40.95 },
    { lon: -77.7, lat: 41.0 },
  ];
  // 20 mi, half of it gravel.
  const ROUTE = { geometry: LINE, durationSeconds: 3600, distanceMeters: 32_186.88 };
  const RUNS = [{ kind: "paved", from: 0, to: 0.5 }, { kind: "gravel", from: 0.5, to: 1 }];

  function stub(readings: unknown, status = 200) {
    const mock = vi.fn(async (url: string) => url === "/api/weather/recent-rain"
      ? (status === 200 ? Response.json({ readings }) : new Response("down", { status }))
      : Response.json({ report: report() }));
    vi.stubGlobal("fetch", mock);
    return mock;
  }

  it("warns about greasy dirt outside the folded conditions, with the evidence", async () => {
    const mock = stub([{ inches48h: 0.9, hoursSinceRain: 4 }]);
    render(<PlannerRouteWeather route={ROUTE} surfaceRuns={RUNS} departure={{ kind: "future", at: "2026-10-27T15:00:00.000Z" }} time={{ kind: "none" }} />);
    const line = await screen.findByTestId("dirt-after-rain");
    expect(line).toHaveAttribute("data-condition", "greasy");
    expect(line).toHaveTextContent("Dirt likely greasy 0.9 in of rain in the last 48 h on 10 mi of unpaved road · rain 4 h ago");
    expect(line.closest("details")).toBeNull();
    const [, init] = mock.mock.calls.find(([url]) => url === "/api/weather/recent-rain") as unknown as [string, RequestInit];
    const asked = JSON.parse(String(init.body)) as { points: Coordinate[] };
    expect(asked.points).toHaveLength(1);
  });

  it("warns of a mud-season thaw outside the folded conditions", async () => {
    stub([{ inches48h: 0, hoursSinceRain: null, frozenHours7d: 60, soilNowC: 1.6, hoursSinceFrozen: 14 }]);
    render(<PlannerRouteWeather route={{ ...ROUTE, geometry: [{ lon: -72.6, lat: 44.3 }, { lon: -72.5, lat: 44.4 }] }} surfaceRuns={RUNS} departure={{ kind: "future", at: "2026-10-27T15:00:00.000Z" }} time={{ kind: "none" }} />);
    const line = await screen.findByTestId("dirt-after-rain");
    expect(line).toHaveAttribute("data-condition", "thawing");
    expect(line).toHaveTextContent("Mud season: dirt thawing, expect soft ruts Ground frozen 2.5 days this week, thawed 14 h ago on 10 mi of unpaved road");
    expect(line.closest("details")).toBeNull();
  });

  it("keeps a dry reading inside the conditions, and an outage reads unknown, not dry", async () => {
    stub([{ inches48h: 0.05, hoursSinceRain: null, frozenHours7d: 0, soilNowC: 7 }]);
    // Another road: the hook remembers readings by place.
    const { unmount } = render(<PlannerRouteWeather route={{ ...ROUTE, geometry: [{ lon: -78.9, lat: 41.1 }, { lon: -78.8, lat: 41.2 }] }} surfaceRuns={RUNS} departure={{ kind: "future", at: "2026-10-27T15:00:00.000Z" }} time={{ kind: "none" }} />);
    const dry = await screen.findByTestId("dirt-after-rain");
    expect(dry).toHaveAttribute("data-condition", "dry");
    expect(dry.closest("details")).not.toBeNull();
    unmount();

    stub(null, 503);
    render(<PlannerRouteWeather route={{ ...ROUTE, geometry: [{ lon: -76.9, lat: 40.1 }, { lon: -76.8, lat: 40.2 }] }} surfaceRuns={RUNS} departure={{ kind: "future", at: "2026-10-27T15:00:00.000Z" }} time={{ kind: "none" }} />);
    expect(await screen.findByTestId("dirt-after-rain")).toHaveTextContent("Dirt condition unknown");
  });

  it("says nothing for a ride days away: rain that fell before now does not describe it", async () => {
    const mock = stub([{ inches48h: 0.05, hoursSinceRain: null, frozenHours7d: 0, soilNowC: 7 }]);
    const later = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString();
    render(<PlannerRouteWeather route={{ ...ROUTE, geometry: [{ lon: -79.9, lat: 41.3 }, { lon: -79.8, lat: 41.4 }] }} surfaceRuns={RUNS} departure={{ kind: "future", at: later }} time={{ kind: "none" }} />);
    expect(await screen.findByTestId("planner-route-weather")).toBeInTheDocument();
    expect(screen.queryByTestId("dirt-after-rain")).toBeNull();
    expect(mock.mock.calls.some(([url]) => url === "/api/weather/recent-rain")).toBe(false);
  });

  it("says nothing about dirt on a paved route", async () => {
    const mock = stub([]);
    render(<PlannerRouteWeather route={ROUTE} surfaceRuns={[{ kind: "paved", from: 0, to: 1 }]} departure={{ kind: "future", at: "2026-10-27T15:00:00.000Z" }} time={{ kind: "none" }} />);
    expect(await screen.findByTestId("route-weather")).toBeInTheDocument();
    expect(screen.queryByTestId("dirt-after-rain")).toBeNull();
    expect(mock.mock.calls.some(([url]) => url === "/api/weather/recent-rain")).toBe(false);
  });
});
