import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearStreetPhotoCache, handleStreetPhotosRequest, nearestStreetPhotos } from "@/server/street-photos/mapillary";

const AT = { lat: 40.8676, lon: -75.7324 };
function image(id: string, dLat: number, dLon: number, extra: Record<string, unknown> = {}) {
  return { id, thumb_1024_url: `https://scontent.example/${id}.jpg`, captured_at: Date.UTC(2025, 5, 2), computed_geometry: { type: "Point", coordinates: [AT.lon + dLon, AT.lat + dLat] }, ...extra };
}
const req = (query = "lat=40.8676&lon=-75.7324") => new Request(`https://og.test/api/street-photos?${query}`);

beforeEach(() => clearStreetPhotoCache());

describe("nearestStreetPhotos", () => {
  it("keeps the nearest photos, one per spot, and drops unusable ones", () => {
    const photos = nearestStreetPhotos({ data: [
      image("3", 0.001, 0),
      image("1", 0.0001, 0),
      image("2", 0.00011, 0), // 1 m from "1": same view
      image("4", 0, 0.0015),
      image("5", 0.0005, 0.0005, { thumb_1024_url: "http://insecure/x.jpg" }),
      { id: "6", thumb_1024_url: "https://x/6.jpg" }, // no position
      image("bad id", 0, 0),
    ] }, AT);
    expect(photos.map((photo) => photo.id)).toEqual(["1", "3", "4"]);
    expect(photos[0]).toMatchObject({ distanceMeters: 11, capturedAt: "2025-06-02T00:00:00.000Z", viewerUrl: "https://www.mapillary.com/app/?pKey=1&focus=photo" });
  });

  it("keeps a photo with an impossible date, just without the date", () => {
    const photos = nearestStreetPhotos({ data: [image("1", 0.0001, 0, { captured_at: 1e20 })] }, AT);
    expect(photos).toHaveLength(1);
    expect(photos[0]!.capturedAt).toBeNull();
  });

  it("caps the strip at four and survives a strange answer", () => {
    const many = Array.from({ length: 9 }, (_, index) => image(String(index + 10), index * 0.0003, 0));
    expect(nearestStreetPhotos({ data: many }, AT)).toHaveLength(4);
    expect(nearestStreetPhotos(null, AT)).toEqual([]);
    expect(nearestStreetPhotos({ data: "nope" }, AT)).toEqual([]);
  });
});

describe("handleStreetPhotosRequest", () => {
  it("is switched off without a token and never calls Mapillary", async () => {
    const fetchImpl = vi.fn();
    const response = await handleStreetPhotosRequest(req(), {}, fetchImpl as never);
    expect(await response.json()).toEqual({ available: false, photos: [] });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses a missing or impossible coordinate", async () => {
    expect((await handleStreetPhotosRequest(req("lat=91&lon=0"), { MAPILLARY_ACCESS_TOKEN: "MLY|x" })).status).toBe(400);
    expect((await handleStreetPhotosRequest(req("lon=0"), { MAPILLARY_ACCESS_TOKEN: "MLY|x" })).status).toBe(400);
  });

  it("sends the token in a header, never the URL, and caches by place", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ data: [image("1", 0.0001, 0)] })));
    const env = { MAPILLARY_ACCESS_TOKEN: "MLY|secret" };
    const first = await handleStreetPhotosRequest(req(), env, fetchImpl as never);
    const body = await first.json();
    expect(body.available).toBe(true);
    expect(body.photos[0].id).toBe("1");
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).not.toContain("secret");
    expect(url).toContain("bbox=");
    expect((init.headers as Record<string, string>).authorization).toBe("OAuth MLY|secret");
    expect(JSON.stringify(body)).not.toContain("secret");
    await handleStreetPhotosRequest(req("lat=40.86762&lon=-75.73241"), env, fetchImpl as never);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("looks close first and widens only when nothing is that close", async () => {
    const boxes: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      const bbox = new URL(url).searchParams.get("bbox")!;
      boxes.push(bbox);
      return new Response(JSON.stringify({ data: boxes.length === 1 ? [] : [image("9", 0.0015, 0)] }));
    });
    const body = await (await handleStreetPhotosRequest(req(), { MAPILLARY_ACCESS_TOKEN: "MLY|x" }, fetchImpl as never)).json();
    expect(boxes).toEqual(["-75.73290,40.86710,-75.73190,40.86810", "-75.73440,40.86560,-75.73040,40.86960"]);
    // A small page close by (dense blocks answer 200 slowly), a big one only when widening.
    expect(fetchImpl.mock.calls.map(([url]) => new URL(url).searchParams.get("limit"))).toEqual(["40", "200"]);
    expect(body.photos.map((photo: { id: string }) => photo.id)).toEqual(["9"]);
  });

  it("answers 'no photos' when Mapillary refuses or is down", async () => {
    const env = { MAPILLARY_ACCESS_TOKEN: "MLY|x" };
    const refusing = vi.fn(async () => new Response("no", { status: 401 }));
    let clock = 1_000;
    const refused = await handleStreetPhotosRequest(req(), env, refusing as never, () => clock);
    expect(await refused.json()).toEqual({ available: false, photos: [] });
    // Remembered for a minute, then asked again.
    await handleStreetPhotosRequest(req(), env, refusing as never, () => clock);
    expect(refusing).toHaveBeenCalledTimes(1);
    clock += 61_000;
    await handleStreetPhotosRequest(req(), env, refusing as never, () => clock);
    expect(refusing).toHaveBeenCalledTimes(2);
    clearStreetPhotoCache();
    const down = await handleStreetPhotosRequest(req(), env, (async () => { throw new Error("offline"); }) as never);
    expect(await down.json()).toEqual({ available: false, photos: [] });
  });
});
