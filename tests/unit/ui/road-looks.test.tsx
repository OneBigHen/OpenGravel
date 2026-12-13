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
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ available: true, photos: [answers[call++] ?? photo("3", 5)] }))));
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
});
