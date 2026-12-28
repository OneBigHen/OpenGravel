import { describe, expect, it, vi } from "vitest";

import { seasonWindows } from "@/application/map/seasons";
import { createSeasonTiles, isSeasonTile } from "@/server/map-layers/season-tiles";

const at = (day: string) => new Date(`${day}T12:00:00Z`);

describe("seasonWindows", () => {
  it("shows a season only once it is over, newest year first", () => {
    expect(seasonWindows("fall", at("2026-12-27"))[0]).toEqual(["2026-10-10T00:00:00Z", "2026-11-05T00:00:00Z"]);
    expect(seasonWindows("fall", at("2026-10-20")).map(([from]) => from.slice(0, 4))).toEqual(["2025", "2024"]);
    expect(seasonWindows("latest", at("2026-12-27"))).toEqual([["2026-10-28T00:00:00Z", "2026-12-27T00:00:00Z"]]);
  });
});

describe("season tiles", () => {
  const answer = (tile: () => Response) => vi.fn(async (url: RequestInfo | URL) =>
    String(url).endsWith("/register") ? new Response(JSON.stringify({ searchid: "pc1.abc" })) : tile());

  it("registers a season's search once and draws from it", async () => {
    const fetchMock = answer(() => new Response("picture"));
    const tile = createSeasonTiles(fetchMock as typeof fetch);
    const pictures = await Promise.all([tile("winter", 12, 1186, 1537), tile("winter", 12, 1187, 1537)]);
    expect(pictures.every((picture) => picture !== null)).toBe(true);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/register"))).toHaveLength(1);
  });

  it("tells a gap in the pictures from a search the service forgot, and asks again after the second", async () => {
    let body = "No assets found for tile";
    const fetchMock = answer(() => new Response(body, { status: 404 }));
    const tile = createSeasonTiles(fetchMock as typeof fetch);
    expect(await tile("fall", 12, 1, 1)).toBeNull();
    body = "Unknown search ID.";
    await expect(tile("fall", 12, 1, 1)).rejects.toThrow();
    await expect(tile("fall", 12, 1, 1)).rejects.toThrow();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/register"))).toHaveLength(2);
  });

  it("asks only for tiles that exist and are worth drawing", () => {
    expect(isSeasonTile(13, 2372, 3075)).toBe(true);
    expect([isSeasonTile(8, 1, 1), isSeasonTile(14, 1, 1), isSeasonTile(9, 512, 1), isSeasonTile(9, 1.5, 1), isSeasonTile(NaN, 1, 1)]).toEqual([false, false, false, false, false]);
  });
});
