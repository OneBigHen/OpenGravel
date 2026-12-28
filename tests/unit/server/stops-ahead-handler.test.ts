import { readFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PlacesSource, RideAheadRequest, RideAheadResult } from "@/application/places";
import { parsePlacesCollection } from "@/infrastructure/places";
import { clearStopsAheadCache, handleStopsAheadRequest } from "@/server/ride-stops-ahead/handler";

const places = parsePlacesCollection(
  JSON.parse(readFileSync(path.join(process.cwd(), "tests/fixtures/places/ride-ahead.json"), "utf8")),
).places;

function source(rideAhead: (ask: RideAheadRequest) => Promise<RideAheadResult>): PlacesSource {
  const none = async () => ({ availability: "unavailable" as const, places: [] as const, reason: "", retryable: false });
  return { id: "test", inExtent: none, alongRoute: none, rideAhead };
}
const available: RideAheadResult = { availability: "available", places, askAgain: { afterMiles: 5, afterSeconds: 45 } };
const post = (body: unknown) => new Request("http://x/api/ride/stops-ahead", { method: "POST", body: JSON.stringify(body) });

beforeEach(clearStopsAheadCache);

describe("POST /api/ride/stops-ahead", () => {
  it("answers in the provider's order, keeping only what a rider would stop for", async () => {
    const response = await handleStopsAheadRequest(post({ position: { lon: -75.2, lat: 40.3 } }), { source: source(async () => available) });
    const body = await response.json();
    // Board games fail the event allow-list; the rest stay.
    expect(body.stops.map((stop: { name: string }) => stop.name)).toEqual([
      "Winter Doylestown Farmers Market", "James A. Michener Art Museum", "Revere Restaurant", "Sample Brewing",
    ]);
    expect(body.stops.at(-1)).toMatchObject({ state: "unknown", text: "Hours not known" });
    expect(body.askAgain).toEqual({ afterMiles: 5, afterSeconds: 45 });
  });

  it("drops chores, closed places and anything with no arrival judgement", async () => {
    const [market, sight, happy, brewery] = [places[0]!, places.find((p) => p.kind === "sight")!, places.find((p) => p.kind === "happy_hour")!, places.find((p) => p.kind === "brewery")!];
    const { onArrival: _unused, ...unjudged } = brewery;
    const response = await handleStopsAheadRequest(post({ position: { lon: -75.2, lat: 40.3 } }), {
      source: source(async () => ({
        ...available,
        places: [{ ...market, pick: { ...market.pick!, chore: true } }, { ...sight, onArrival: { state: "closed", text: "Closed" } }, { ...happy, onArrival: { state: "later", text: "From 8 PM" } }, unjudged],
      })),
    });
    expect((await response.json()).stops).toEqual([]);
  });

  it("rounds the spot and the line before anything leaves", async () => {
    const rideAhead = vi.fn(async (_ask: RideAheadRequest) => available);
    const line = Array.from({ length: 1_000 }, (_, i) => ({ lon: -75.123456 + i * 0.0001, lat: 40.123456, ele: 3 }));
    await handleStopsAheadRequest(post({ position: line[0], line, speedMph: 3, riderId: "me" }), { source: source(rideAhead) });
    const sent = rideAhead.mock.calls[0]![0];
    expect(sent.position).toEqual({ lon: -75.123, lat: 40.123 });
    expect(sent.line!.length).toBe(200);
    expect(sent.line!.every((c) => c.lon === Number(c.lon.toFixed(3)) && Object.keys(c).length === 2)).toBe(true);
    expect(Object.keys(sent).sort()).toEqual(["line", "position"]);
  });

  it("shares one answer between riders in the same spot, for half a minute", async () => {
    const rideAhead = vi.fn(async () => available);
    const ask = (now: number) => handleStopsAheadRequest(post({ position: { lon: -75.2001, lat: 40.3001 } }), { source: source(rideAhead), now: () => now });
    await ask(0);
    await ask(10_000);
    expect(rideAhead).toHaveBeenCalledTimes(1);
    await ask(31_000);
    expect(rideAhead).toHaveBeenCalledTimes(2);
  });

  it("says unavailable, never 500, when the provider is down, throwing or not set up", async () => {
    const down = source(async () => ({ availability: "unavailable", places: [], reason: "Places are unavailable right now.", retryable: true }));
    const broken = source(async () => { throw new Error("boom at 40.3,-75.2"); });
    for (const candidate of [down, broken, null]) {
      const response = await handleStopsAheadRequest(post({ position: { lon: -75.2, lat: 40.3 } }), { source: candidate });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.availability).toBe("unavailable");
      expect(JSON.stringify(body)).not.toContain("40.3");
    }
  });

  it.each([
    [null],
    [{}],
    [{ position: { lon: 500, lat: 40 } }],
    [{ position: { lon: -75, lat: 40 }, headingDegrees: 400 }],
    [{ position: { lon: -75, lat: 40 }, line: [{ lon: -75, lat: 40 }] }],
    [{ position: { lon: -75, lat: 40 }, line: [{ lon: -75, lat: 40 }, "x"] }],
    [{ position: { lon: -75, lat: 40 }, speedMph: "fast" }],
  ])("refuses a malformed request %j", async (body) => {
    const rideAhead = vi.fn(async () => available);
    const response = await handleStopsAheadRequest(post(body), { source: source(rideAhead) });
    expect(response.status).toBe(400);
    expect(rideAhead).not.toHaveBeenCalled();
  });
});
