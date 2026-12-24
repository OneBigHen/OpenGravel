import { describe, expect, it, vi } from "vitest";

import { handleTollWay } from "@/server/toll-way/handler";

const line = { coordinates: [[-74.8, 41.1], [-74.8, 41.3], [-74.8, 41.31], [-74.8, 41.4]] };
const bridge = {
  distance: 33_500, time: 1_980_000, points: line,
  details: {
    toll: [[0, 1, "no"], [1, 3, "all"]],
    street_name: [[0, 1, "County Road 521"], [1, 2, "Ramp Road"], [2, 3, "Milford-Montague Toll Bridge"]],
  },
};
const round = { distance: 115_000, time: 7_380_000 };

const post = (points: unknown): Request => new Request("http://x/api/toll-way", { method: "POST", body: JSON.stringify({ points }) });
const trip = [[-74.752, 41.058], [-74.802, 41.322]];
const router = (...paths: readonly unknown[]) => {
  const left = [...paths];
  return vi.fn(async () => { const path = left.shift(); return path === undefined ? new Response("no", { status: 400 }) : Response.json({ paths: [path] }); });
};
const ask = async (fetcher: ReturnType<typeof router>, points: unknown = trip): Promise<unknown> =>
  (await handleTollWay(post(points), fetcher as unknown as typeof fetch)).json();

describe("what staying off tolls costs", () => {
  it("names the toll bridge and how far round the free way is", async () => {
    await expect(ask(router(bridge, round))).resolves.toEqual({ road: "Milford-Montague Toll Bridge", extraMeters: 81_500, extraSeconds: 5_400 });
  });

  it("asks once and stays quiet when the quickest way has no toll, or only one for trucks", async () => {
    const free = { ...bridge, details: { ...bridge.details, toll: [[0, 3, "hgv"]] } };
    const fetcher = router(free, round);
    await expect(ask(fetcher)).resolves.toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("stays quiet when the free way is about as good", async () => {
    await expect(ask(router(bridge, { distance: 36_000, time: 2_200_000 }))).resolves.toBeNull();
  });

  it("says nothing, never a guess, when the router cannot answer", async () => {
    await expect(ask(router())).resolves.toBeNull();
    await expect(ask(router(bridge))).resolves.toBeNull();
  });

  it("falls back to the route number, then to no name", async () => {
    const bare = { toll: bridge.details.toll };
    await expect(ask(router({ ...bridge, details: { ...bare, street_ref: [[0, 3, "US 206"]] } }, round))).resolves.toMatchObject({ road: "US 206" });
    await expect(ask(router({ ...bridge, details: bare }, round))).resolves.toMatchObject({ road: null });
  });

  it("refuses a trip without real places", async () => {
    for (const points of [null, [], [[1, 2]], [[1, 2], [3]], [[1, 2], ["a", 2]], [[1, 2], [999, 2]]]) {
      expect((await handleTollWay(post(points), router(bridge, round) as unknown as typeof fetch)).status).toBe(400);
    }
  });
});
