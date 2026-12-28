import { beforeEach, describe, expect, it, vi } from "vitest";

import { crossingsLine, firstCrossingStretch, isWaterCrossings, riverLine, type WaterCrossings } from "@/application/water/crossings";
import { clearRiverCache } from "@/server/rivers/gauges";
import { gripLines } from "@/application/water/grip";
import { crossingsOn, fordList, loadFords, loadGrip } from "@/server/water/fords";
import { handleWaterCrossings } from "@/server/water/handler";

const NOW = Date.UTC(2026, 11, 27, 23);
const LINE = [[-77.5, 41.5], [-77.4, 41.5], [-77.3, 41.5]] as const;
const line = LINE.map(([lon, lat]) => ({ lon, lat }));
const fordsAt = (...places: readonly (readonly [lat: number, lon: number])[]) => fordList(Int32Array.from(places.flatMap(([lat, lon]) => [Math.round(lat * 1e5), Math.round(lon * 1e5)])), new Uint8Array(places.length).fill(45));

beforeEach(clearRiverCache);

describe("crossings on a line", () => {
  it("counts the ones on the road, in riding order, and not the farm lane's beside it", () => {
    const found = crossingsOn(line, fordsAt([41.5, -77.35], [41.50002, -77.45], [41.5003, -77.42], [41.6, -77.45]));
    expect(found.map(({ alongMeters }) => Math.round(alongMeters / 100))).toEqual([42, 125]);
  });

  it("tells one crossing once, and a road ridden out and back where it comes first", () => {
    expect(crossingsOn(line, fordsAt([41.5, -77.45], [41.5, -77.4503]))).toHaveLength(1);
    const [first, ...more] = crossingsOn([...line, ...[...line].reverse().slice(1)], fordsAt([41.5, -77.45]));
    expect(more).toEqual([]);
    expect(first!.alongMeters).toBeLessThan(5_000);
  });

  it("trusts a detailed track near a crossing more than a straight cut between far points", () => {
    const beside = fordsAt([41.50006, -77.45]);
    expect(crossingsOn(line, beside)).toEqual([]);
    expect(crossingsOn([-77.451, -77.4495, -77.448].map((lon) => ({ lat: 41.5, lon })), beside)).toHaveLength(1);
  });

  it("does not count the ditch on a lane that only meets the road", () => {
    const place = Int32Array.of(4_150_000, -7_745_000);
    const seen = [0, 30, 45, 60, 89].map((run) => crossingsOn(line, fordList(place, Uint8Array.of(run))).length);
    expect(seen).toEqual([0, 1, 1, 1, 0]);
  });

  it("finds none on a line with no crossings, or one standing still", () => {
    expect(crossingsOn(line, fordsAt())).toEqual([]);
    expect(crossingsOn([line[0]!, line[0]!], fordsAt([41.7, -77.5]))).toEqual([]);
  });

  it("carries the whole country's list", async () => {
    const list = await loadFords();
    expect(list.places.length / 2).toBeGreaterThan(80_000);
    expect(list.runs).toHaveLength(list.places.length / 2);
    const [lat, lon, way] = [list.places[0]! / 1e5, list.places[1]! / 1e5, (list.runs[0]! * 2 * Math.PI) / 180];
    const [up, over] = [Math.cos(way) / 1_000, Math.sin(way) / 1_000 / Math.cos((lat * Math.PI) / 180)];
    expect(crossingsOn([{ lat: lat - up, lon: lon - over }, { lat: lat + up, lon: lon + over }], list).length).toBeGreaterThan(0);
  });
});

describe("POST /api/water-crossings", () => {
  const gauge = (nth: number, lon: number, value: string) => ({ geometry: { coordinates: [lon, 41.52] }, properties: { monitoring_location_id: `USGS-${nth}`, value, time: "2026-12-27T22:00:00Z" } });
  const usual = (id: string) => ({ properties: { monitoring_location_id: id, monitoring_location_name: `CREEK ${id.slice(5)} AT MILLS, PA`, data: [{ values: [{ computation: "percentile", percentiles: ["10", "25", "75", "90"], values: ["10", "20", "80", "200"] }] }] } });
  const usgs = (gauges: readonly unknown[]) => vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    return Response.json({ features: url.pathname.includes("latest") ? gauges : url.searchParams.getAll("monitoring_location_id").map(usual) });
  });
  const ask = async (body: unknown, fetcher: unknown, fords = fordsAt([41.5, -77.45], [41.5, -77.32]), grip = { rails: fordsAt(), decks: fordsAt() }) => {
    const response = await handleWaterCrossings(new Request("http://x/api/water-crossings", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }), { fetch: fetcher as typeof fetch, now: () => NOW, fords: async () => fords, grip: async () => grip });
    return { status: response.status, body: await response.json() as WaterCrossings };
  };

  it("names the highest of the rivers nearest to each crossing", async () => {
    const { body } = await ask({ line: LINE }, usgs([gauge(1, -77.45, "50"), gauge(2, -77.32, "300")]));
    expect(body).toMatchObject({ riversRead: true, river: { name: "Creek 2 at Mills", level: "very-high" } });
    expect(body.alongMeters).toHaveLength(2);
    expect(isWaterCrossings(body)).toBe(true);
  });

  it("keeps the crossings when the rivers fail, and never calls that no river", async () => {
    const { status, body } = await ask({ line: LINE }, async () => new Response("busy", { status: 503 }));
    expect(status).toBe(200);
    expect(body).toMatchObject({ river: null, riversRead: false });
    expect(body.alongMeters).toHaveLength(2);
  });

  it("says there is no reading nearby only when it looked everywhere", async () => {
    expect((await ask({ line: LINE }, usgs([gauge(1, -76.5, "300")]))).body).toMatchObject({ river: null, riversRead: true });
    const long = Array.from({ length: 21 }, (_, nth) => [-80 + nth / 5, 41.5]);
    expect((await ask({ line: long }, usgs([]), fordsAt([41.5, -79.9], [41.5, -76.1]))).body).toMatchObject({ river: null, riversRead: false });
  });

  it("asks about no river for a ride without crossings", async () => {
    const fetcher = usgs([]);
    expect((await ask({ line: LINE }, fetcher, fordsAt())).body.alongMeters).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("tells the angled tracks and steel decks on the ride, with or without water, and leaves them out when there are none", async () => {
    // A deck is marked every fifty meters: it is one deck, told where it starts.
    const grip = { rails: fordsAt([41.5, -77.42]), decks: fordsAt([41.5, -77.35], [41.5, -77.3495], [41.5, -77.349]) };
    const { body } = await ask({ line: LINE }, usgs([]), fordsAt(), grip);
    expect(isWaterCrossings(body)).toBe(true);
    expect(body.alongMeters).toEqual([]);
    expect(body.grip!.rails).toHaveLength(1);
    expect(body.grip!.decks).toHaveLength(1);
    expect(Math.round(body.grip!.decks[0]! / 100)).toBe(125);
    expect((await ask({ line: LINE }, usgs([]))).body).not.toHaveProperty("grip");
  });

  it("carries the whole country's tracks and decks, the Riegelsville Bridge among them", async () => {
    const { rails, decks } = await loadGrip();
    expect(rails.places.length / 2).toBeGreaterThan(10_000);
    // Over the Delaware from Pennsylvania to New Jersey, bare steel grate.
    expect(crossingsOn([{ lat: 40.59397, lon: -75.19179 }, { lat: 40.59437, lon: -75.18985 }], decks).length).toBeGreaterThan(0);
  });

  it("refuses what is not a line", async () => {
    for (const body of ["{", "null", { line: [] }, { line: [[-77, 41], ["a", 41]] }, { line: [[-77, 41], [-90, 41]] }, { line: [[-77, 99], [-77, 41]] }]) {
      expect((await ask(body, usgs([]))).status).toBe(400);
    }
  });
});

describe("the words", () => {
  const water = (over: Partial<WaterCrossings> = {}): WaterCrossings => ({ alongMeters: [1609.344 * 4.2, 1609.344 * 11, 1609.344 * 18], river: null, riversRead: true, ...over });

  it("says how many and where", () => {
    expect(crossingsLine(water())).toBe("3 water crossings on the map, at miles 4.2, 11 and 18");
    expect(crossingsLine(water({ alongMeters: [500] }))).toBe("1 water crossing on the map, at mile 0.3");
    expect(crossingsLine(water({ alongMeters: [500, 1, 2, 3, 4] }))).toBe("5 water crossings on the map, the first at mile 0.3");
    expect(firstCrossingStretch([100])).toEqual({ fromMeters: 0, toMeters: 500 });
  });

  it("names tracks and steel decks", () => {
    expect(gripLines({ rails: [1609.344 * 4.2, 1609.344 * 11], decks: [800] }).map(({ text }) => text)).toEqual(["Angled railroad tracks at miles 4.2 and 11", "Steel bridge deck at mile 0.5"]);
    expect(gripLines({ rails: [], decks: [] })).toEqual([]);
    expect(isWaterCrossings(water({ grip: { rails: ["1"], decks: [] } as never }))).toBe(false);
  });

  it("never says a crossing is safe, whatever the river does", () => {
    const at = (level: "very-low" | "normal" | "high" | "very-high") => riverLine(water({ river: { name: "Pine Creek at Cedar Run", level, awayMeters: 5_000 } }));
    expect(at("very-high")).toEqual({ text: "Pine Creek at Cedar Run, 3.1 mi away, is very high for today's date. The crossings could be deep and fast.", tone: "warn" });
    expect(at("high").tone).toBe("warn");
    for (const said of [at("normal"), at("very-low"), riverLine(water()), riverLine(water({ riversRead: false }))]) {
      expect(said.tone).toBe("unknown");
      expect(said.text).toMatch(/look (first|before)/i);
    }
  });
});
