import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StreetPhotos, streetPhotoLabel } from "@/ui/place/StreetPhotos";

const photo = { id: "1", thumbUrl: "https://scontent.example/1.jpg", capturedAt: "2025-06-02T00:00:00.000Z", lat: 40.87, lon: -75.73, distanceMeters: 61, viewerUrl: "https://www.mapillary.com/app/?pKey=1&focus=photo" };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("StreetPhotos", () => {
  it("shows the strip with labels and Mapillary credit when photos come back", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ available: true, photos: [photo] })));
    vi.stubGlobal("fetch", fetchMock);
    render(<StreetPhotos coordinate={{ lat: 40.8676, lon: -75.7324 }} name="Glen Onoko" />);
    const link = await screen.findByTestId("street-photo");
    expect(link).toHaveAttribute("href", photo.viewerUrl);
    expect(screen.getByRole("img")).toHaveAccessibleName("Street photo near Glen Onoko: 200 ft away · Jun 2025");
    expect(screen.getByText(/Mapillary/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/street-photos?lat=40.86760&lon=-75.73240", expect.anything());
  });

  it("heads the photos when asked, and drops the heading with them", async () => {
    const answer = (photos: readonly unknown[]) => vi.fn(async () => new Response(JSON.stringify({ available: true, photos })));
    vi.stubGlobal("fetch", answer([photo]));
    const { unmount } = render(<StreetPhotos coordinate={{ lat: 40.8676, lon: -75.7324 }} name="Jim Thorpe" title="Where you arrive: Jim Thorpe" />);
    expect(await screen.findByRole("heading", { name: "Where you arrive: Jim Thorpe" })).toBeInTheDocument();
    unmount();
    const none = answer([]);
    vi.stubGlobal("fetch", none);
    const { container } = render(<StreetPhotos coordinate={{ lat: 41, lon: -76 }} name="Nowhere" title="Where you arrive: Nowhere" />);
    await vi.waitFor(() => expect(none).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container).toBeEmptyDOMElement();
  });

  it("draws nothing when street photos are switched off", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ available: false, photos: [] })));
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<StreetPhotos coordinate={{ lat: 40.8676, lon: -75.7324 }} name="Glen Onoko" />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container).toBeEmptyDOMElement();
  });

  it("says 'Here' for a photo on the spot", () => {
    expect(streetPhotoLabel({ ...photo, distanceMeters: 5, capturedAt: null })).toBe("Here");
  });
});
