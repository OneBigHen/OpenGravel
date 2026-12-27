import { describe, expect, it, vi } from "vitest";
import { reachesPlace } from "@/infrastructure/routing/graphhopper/reach";

const kingston = { lat: 41.93, lon: -74 };
const acrossTheHudson = { lat: 41.93, lon: -73.82 };
const answering = (status: number, body: unknown) => vi.fn(async (_url: unknown, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
const reach = (fetcher: ReturnType<typeof answering>, avoidTolls = true) =>
  reachesPlace("http://router.test/", kingston, acrossTheHudson, avoidTolls, new AbortController().signal, fetcher as unknown as typeof fetch);

describe("reachesPlace", () => {
  it("says yes to a place the small search finds, staying off tolls as the ride will", async () => {
    const fetcher = answering(200, { paths: [{}] });
    expect(await reach(fetcher)).toBe(true);
    const body = JSON.parse(String(fetcher.mock.calls[0]![1]!.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ profile: "motorcycle_fastest", calc_points: false, custom_model: { priority: [{ if: "toll == ALL", multiply_by: "0" }] } });
    expect(body["max_visited_nodes"]).toBeGreaterThanOrEqual(10_000);
  });

  it("allows toll bridges when the rider does", async () => {
    const fetcher = answering(200, { paths: [{}] });
    await reach(fetcher, false);
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]!.body))).not.toHaveProperty("custom_model");
  });

  it.each(["No path found due to maximum nodes exceeded 72600", "Connection between locations not found", "Cannot find point 1: 41.93,-73.82"])(
    "says no when the search ends without it: %s", async (message) => { expect(await reach(answering(400, { message }))).toBe(false); });

  it("turns nothing down when the router could not say", async () => {
    expect(await reach(answering(500, { message: "Internal error" }))).toBe(true);
    expect(await reach(vi.fn(async () => { throw new Error("offline"); }) as unknown as ReturnType<typeof answering>)).toBe(true);
  });
});
