import { afterEach, describe, expect, it, vi } from "vitest";

import { linkCheckPath, rideCorridorTiles, rideTilePath, rideTilePathsAround } from "@/application/offline/ride-pack";
import { prepareOfflineBasemap } from "@/infrastructure/map/offline-basemap";

// A ride kept in West Virginia.
const KEPT = [{ lon: -79.49, lat: 38.93 }, { lon: -79.45, lat: 38.99 }];

function keepOnThisPhone(): void {
  const paths = new Set(rideCorridorTiles(KEPT).map((tile) => rideTilePath(tile)));
  const cache = { match: async (path: string) => (paths.has(path) ? new Response("tile") : undefined), keys: async () => [...paths] };
  vi.stubGlobal("caches", { has: async () => true, open: async () => cache });
}
const renderer = { addProtocol: () => undefined };

describe("whether the map on the phone is worth switching to", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("is, anywhere along the kept ride and at any zoom", async () => {
    keepOnThisPhone();
    for (const zoom of [6, 9.4, 12, 14.9, 17]) {
      expect(await prepareOfflineBasemap(renderer, "night", { lon: -79.47, lat: 38.96, zoom }), String(zoom)).not.toBeNull();
    }
  });

  it("is not in another state: a half drawn map beats blank ground", async () => {
    keepOnThisPhone();
    for (const zoom of [9, 12, 15]) expect(await prepareOfflineBasemap(renderer, "night", { lon: -75.46, lat: 40.25, zoom })).toBeNull();
  });

  it("is when the app opens with no signal and has drawn nothing yet", async () => {
    keepOnThisPhone();
    expect(await prepareOfflineBasemap(renderer, "night")).not.toBeNull();
  });

  it("asks our own server for one tile to learn whether anything gets through", () => {
    expect(rideTilePathsAround({ lon: -75.46, lat: 40.25, zoom: 8 })).toContain(linkCheckPath(40.25, -75.46));
    expect(linkCheckPath(40.25, -75.46, "/ogv")).toMatch(/^\/ogv\/api\/offline\/tiles\/8\/\d+\/\d+$/);
  });
});
