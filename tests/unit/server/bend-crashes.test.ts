import { describe, expect, it } from "vitest";

import { bendLine, isBendCrashes } from "@/application/water/bend-crashes";
import { isWaterCrossings, type WaterCrossings } from "@/application/water/crossings";
import { bendCrashesOn, loadBendCrashes, type BendCrashList } from "@/server/water/bend-crashes";
import { fordList } from "@/server/water/fords";
import { handleWaterCrossings } from "@/server/water/handler";

const MILE = 1609.344;
const line = [[-77.5, 41.5], [-77.4, 41.5], [-77.3, 41.5]].map(([lon, lat]) => ({ lon: lon!, lat: lat! }));
const crashesAt = (...places: readonly (readonly [lat: number, lon: number, severe?: number])[]): BendCrashList => ({
  fromYear: 2018, toYear: 2025, severe: Uint8Array.from(places.map(([, , severe]) => severe ?? 0)),
  places: fordList(Int32Array.from(places.flatMap(([lat, lon]) => [Math.round(lat * 1e5), Math.round(lon * 1e5)])), new Uint8Array(places.length)),
});

describe("bends where motorcycles crashed again and again", () => {
  it("names a place with three or more, even when all are reported at one spot, and not one with two", () => {
    const found = bendCrashesOn(line, crashesAt([41.5, -77.45], [41.5, -77.45, 1], [41.5, -77.449], [41.5, -77.35], [41.5, -77.35]))!;
    expect(found).toMatchObject({ fromYear: 2018, toYear: 2025 });
    expect(found.spots).toHaveLength(1);
    expect(found.spots[0]).toMatchObject({ crashes: 3, severe: 1 });
    expect(Math.round(found.spots[0]!.fromMeters / 100)).toBe(42);
  });

  it("leaves out crashes on the road beside it, and adds none of them up across far bends", () => {
    expect(bendCrashesOn(line, crashesAt([41.5005, -77.45], [41.5005, -77.45], [41.5005, -77.45]))).toBeNull();
    expect(bendCrashesOn(line, crashesAt([41.5, -77.45], [41.5, -77.44], [41.5, -77.43]))).toBeNull();
  });

  it("tells them each time the ride comes by", () => {
    const back = [...line, ...[...line].reverse().slice(1)];
    const found = bendCrashesOn(back, crashesAt([41.5, -77.45], [41.5, -77.45], [41.5, -77.45]))!;
    expect(found.spots.map(({ crashes }) => crashes)).toEqual([3, 3]);
  });

  it("counts a report once, however often the ride winds past it", () => {
    const [near, past] = [{ lat: 41.5, lon: -77.4502 }, { lat: 41.5, lon: -77.4498 }];
    const winding = [line[0]!, near, past, near, past, near, past, line.at(-1)!];
    expect(bendCrashesOn(winding, crashesAt([41.5, -77.45]))).toBeNull();
  });

  it("carries Pennsylvania's reports", async () => {
    const list = await loadBendCrashes();
    expect(list.severe.length).toBeGreaterThan(5_000);
    expect(list.severe.length * 2).toBe(list.places.places.length);
    expect(list.severe.some((one) => one === 1) && list.severe.every((one) => one <= 1)).toBe(true);
  });

  it("answers the ride with them, and says nothing when there are none or the list fails", async () => {
    const ask = async (bends: () => Promise<BendCrashList>): Promise<WaterCrossings> => {
      const none = async () => fordList(new Int32Array(), new Uint8Array());
      const request = new Request("http://x/api/water-crossings", { method: "POST", body: JSON.stringify({ line: line.map(({ lon, lat }) => [lon, lat]) }) });
      const response = await handleWaterCrossings(request, { fetch: (async () => new Response("", { status: 503 })) as typeof fetch, now: Date.now, fords: none, grip: async () => ({ rails: await none(), decks: await none() }), bends });
      return await response.json() as WaterCrossings;
    };
    const told = await ask(async () => crashesAt([41.5, -77.45], [41.5, -77.45], [41.5, -77.45]));
    expect(isWaterCrossings(told)).toBe(true);
    expect(told.bends!.spots).toHaveLength(1);
    expect(await ask(async () => crashesAt())).not.toHaveProperty("bends");
    expect(await ask(async () => { throw new Error("gone"); })).not.toHaveProperty("bends");
  });

  it("leads with the worst place, its years and its source", () => {
    const spot = (fromMeters: number, crashes: number, severe = 0) => ({ fromMeters, toMeters: fromMeters + 50, crashes, severe });
    const said = (...spots: readonly ReturnType<typeof spot>[]) => bendLine({ fromYear: 2018, toYear: 2025, spots });
    expect(said()).toBeNull();
    expect(said(spot(MILE * 4.2, 3))).toEqual({ text: "3 motorcycle crashes on the bends at mile 4.2 (PennDOT, 2018 to 2025)", fromMeters: MILE * 4.2 });
    expect(said(spot(MILE, 3), spot(MILE * 11, 7, 2), spot(MILE * 20, 3))!.text).toBe("7 motorcycle crashes on the bends at mile 11, 2 of them serious, and 2 more places like it (PennDOT, 2018 to 2025)");
    expect(isBendCrashes({ fromYear: 2018, toYear: 2025, spots: [{ fromMeters: "1" }] })).toBe(false);
  });
});
