import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RoadLooks } from "@/ui/planner/RoadLooks";

const M = 111_195;
const line = Array.from({ length: 1001 }, (_, index) => ({ lat: 40 + (index * 10) / M, lon: -75 }));
const photo = (id: string, distanceMeters: number) => ({ id, thumbUrl: `https://cdn.test/${id}.jpg`, capturedAt: null, lat: 40, lon: -75, distanceMeters, viewerUrl: `https://www.mapillary.com/app/?pKey=${id}` });

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("RoadLooks", () => {
  it("shows the photo taken on the road at each spot, labelled with where it is", async () => {
    const answers = [photo("1", 12), photo("2", 300)];
    let call = 0;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ available: true, photos: [answers[call++] ?? photo("3", 300)] }))));
    render(<RoadLooks routeId="r1" line={line} distanceMeters={10_000}
      surfaceRuns={[{ kind: "paved", from: 0, to: 0.2 }, { kind: "gravel", from: 0.2, to: 0.3 }, { kind: "paved", from: 0.3, to: 1 }]} />);
    await screen.findAllByTestId("road-look");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const looks = screen.getAllByTestId("road-look");
    // Gravel's photo is 12 m off: kept. Halfway's is 300 m off: some other road.
    expect(looks).toHaveLength(1);
    expect(looks[0]).toHaveAttribute("data-kind", "gravel");
    expect(screen.getByRole("img")).toHaveAccessibleName("Street photo: Gravel · 1.6 mi in");
  });

  it("asks once and stops when street photos are off", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ available: false, photos: [] })));
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<RoadLooks routeId="r1" line={line} distanceMeters={10_000} />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(container).toBeEmptyDOMElement();
  });

  it("asks between the telling spots until it has enough, and no further", async () => {
    let call = 0;
    // Halfway has no photo; every spot after it does.
    const fetchMock = vi.fn(async () => { call += 1; return new Response(JSON.stringify({ available: true, photos: call === 1 ? [] : [{ ...photo(String(call), 5), capturedAt: "2021-06-01T00:00:00.000Z" }] })); });
    vi.stubGlobal("fetch", fetchMock);
    render(<RoadLooks routeId="r1" line={line} distanceMeters={10_000} />);
    await vi.waitFor(() => expect(screen.getAllByTestId("road-look").length).toBeGreaterThanOrEqual(3));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(screen.getAllByTestId("road-look")[0]).toHaveTextContent("0.8 mi in · 2021");
  });

  it("asks nothing until its place comes near the screen", async () => {
    let seen: (entries: { isIntersecting: boolean }[]) => void = () => undefined;
    vi.stubGlobal("IntersectionObserver", class { constructor(callback: typeof seen) { seen = callback; } observe() {} disconnect() {} });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ available: true, photos: [photo("9", 5)] })));
    vi.stubGlobal("fetch", fetchMock);
    render(<RoadLooks routeId="r1" line={line} distanceMeters={10_000} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetchMock).not.toHaveBeenCalled();
    seen([{ isIntersecting: true }]);
    await screen.findByTestId("road-look");
  });
});
