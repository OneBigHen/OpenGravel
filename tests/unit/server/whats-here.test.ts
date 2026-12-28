import { describe, expect, it, vi } from "vitest";

import { rockAge, rockKinds } from "@/application/whats-here/rock";
import { HERE_PARTS, type HereAnswer } from "@/application/whats-here/types";
import type { PlaceIndex } from "@/server/geocoding/place-index";
import { createWhatsHere } from "@/server/whats-here/handler";
import { flowWords, riverName, type HereDeps } from "@/server/whats-here/parts";

const NOW = Date.UTC(2026, 11, 27, 23);
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

function ask(answer: (url: string) => Response | Promise<Response>, more: Partial<HereDeps> = {}) {
  const fetcher = vi.fn(async (input: string | URL | Request) => answer(String(input)));
  let now = NOW;
  const here = createWhatsHere({ fetch: fetcher as unknown as typeof fetch, now: () => now, index: () => null, townLights: async () => ({ status: "unavailable", reason: "none" }), ...more });
  const get = async (part: string, lat: number | string = 41.7, lon: number | string = -77.45) => here(new URL(`http://x/api/whats-here?part=${part}&lat=${lat}&lon=${lon}`));
  return { fetcher, get, later: (ms: number) => { now += ms; }, body: async (part: string) => (await get(part)).body as HereAnswer };
}

const unit = (Unit_Nm: string, Pub_Access: string, GIS_Acres: number, Category = "Fee") => ({ attributes: { Unit_Nm, Pub_Access, GIS_Acres, Category, MngNm_Desc: "Forest Service", MngTp_Desc: "Federal" } });

describe("What's here?", () => {
  it("refuses a part, spot or country it can't answer for, and an empty coordinate is not zero", async () => {
    const { get, fetcher } = ask(() => json({}));
    expect((await get("gossip")).status).toBe(400);
    expect((await get("land", "")).status).toBe(400);
    expect((await get("land", 48.8, 2.3)).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("never turns a source that failed into an empty answer, whichever way it fails", async () => {
    const failures: ((url: string) => Response | Promise<Response>)[] = [
      () => json({}, 500), () => json({ error: { code: 400 } }), () => new Response("<html>"), () => Promise.reject(new Error("down")), () => json({}),
    ];
    for (const fail of failures) for (const part of HERE_PARTS) expect(await ask(fail).body(part), part).toEqual({ status: "unavailable" });
  });

  it("asks again after a failure, and only once while an answer keeps", async () => {
    let up = false;
    const here = ask(() => (up ? json({ features: [unit("A Forest", "OA", 10)] }) : json({}, 503)));
    expect((await here.get("land")).keepMs).toBe(0);
    up = true;
    expect(await here.body("land")).toMatchObject({ status: "ok", headline: "A Forest" });
    await here.get("land");
    expect(here.fetcher).toHaveBeenCalledTimes(2);
    here.later(25 * 3_600_000);
    await here.get("land");
    expect(here.fetcher).toHaveBeenCalledTimes(3);
  });

  it("names the smallest public ground, and public ground is not leave to ride", async () => {
    const answer = await ask(() => json({ features: [unit("Big Forest", "OA", 90_000), unit("Small Park", "OA", 500)] })).body("land");
    expect(answer).toMatchObject({ known: true, headline: "Small Park" });
    expect((answer as { detail: string }).detail).toContain("not leave to ride off the road");
    expect(await ask(() => json({ features: [unit("Camp", "UK", 5)] })).body("land")).toMatchObject({ detail: expect.stringContaining("Nobody has recorded") });
    expect(await ask(() => json({ features: [unit("Farm", "XA", 5, "Easement")] })).body("land")).toMatchObject({ known: false, detail: expect.stringContaining("Private land") });
    expect(await ask(() => json({ features: [] })).body("land")).toMatchObject({ known: false, detail: expect.stringContaining("Stay on the road") });
  });

  it("says how high a river runs for the date, and leaves out a gauge that stopped reporting", async () => {
    const gauge = (id: string, value: string, time: string, lat: number) => ({ geometry: { coordinates: [-77.45, lat] }, properties: { monitoring_location_id: id, value, time } });
    const answer = await ask((url) => (url.includes("observationNormals")
      ? json({ features: ["USGS-1", "USGS-2"].map((id) => ({ properties: { monitoring_location_id: id, monitoring_location_name: `CREEK ${id.at(-1)} AT MILLS, PA`, data: [{ values: [{ computation: "percentile", percentiles: ["10", "25", "75", "90"], values: ["10", "20", "80", "200"] }] }] } })) })
      : json({ features: [gauge("USGS-1", "250", "2026-12-27T22:00:00Z", 41.75), gauge("USGS-2", "50", "2026-12-20T22:00:00Z", 41.71)] }))).body("water");
    expect(answer).toMatchObject({ known: true, items: [{ name: "Creek 1 at Mills", note: expect.stringContaining("Very high for the time of year") }] });
    expect((answer as unknown as { items: unknown[] }).items).toHaveLength(1);
  });

  it("puts what a rider must watch for first", async () => {
    const row = (preferred_common_name: string, count: number, id: number) => ({ count, taxon: { id, preferred_common_name } });
    expect(await ask(() => json({ results: [row("Eastern Deer Mouse", 90, 1), row("American Alligator", 1, 2), row("Timber Rattlesnake", 4, 3)] })).body("animals"))
      .toMatchObject({ items: [{ name: "Timber Rattlesnake", note: "Watch for it · seen 4 times" }, { note: "seen 90 times" }, { note: "seen once" }] });
  });

  it("finds the nearest stop, not the best known, and says where our list ends", async () => {
    const place = (name: string, lat: number) => ({ name, coordinate: { lat, lon: -77.45 } });
    const index = { stopsWithin: ({ north }: { north: number }, kind: string) => (kind === "gas" ? [place("Known", 41.9), place("Near", 41.75)].filter((stop) => stop.coordinate.lat < north) : []) } as unknown as PlaceIndex;
    const answer = await ask(() => json({}), { index: () => index }).body("stops");
    expect(answer).toMatchObject({ items: [{ name: "Near" }, { name: "No food on our map within 60 mi" }, {}, {}, {}] });
    expect(await ask(() => json({}), { index: () => ({ stopsWithin: () => null }) as unknown as PlaceIndex }).body("stops")).toMatchObject({ status: "ok", known: false });
  });

  it("does not call a road without a record safe", async () => {
    expect(await ask(() => json({ features: [] })).body("roads")).toMatchObject({ detail: "One year says little about a quiet road. Ride it as you find it." });
    expect(await ask(() => json({ features: [{ attributes: { LGT_CONDNAME: "Dark - Not Lighted" }, geometry: { x: -77.45, y: 41.71 } }, { attributes: {}, geometry: { x: -77.36, y: 41.77 } }] })).body("roads")).toMatchObject({ headline: "1 fatal crash within 5 miles in 2023" });
  });

  it("leaves out pages that only say a town exists; no page at all is an answer", async () => {
    const page = (title: string, description: string, lat: number) => ({ pageid: lat * 100, title, description, extract: `${title} is here.`, coordinates: [{ lat, lon: -77.45 }] });
    expect(await ask(() => json({ query: { pages: [page("Old Mine", "Mine in Pennsylvania", 41.72), page("Delmar", "Township in Pennsylvania", 41.7)] } })).body("stories")).toMatchObject({ items: [{ name: "Old Mine" }] });
    expect(await ask(() => json({ batchcomplete: true })).body("stories")).toMatchObject({ known: false });
  });

  it("tells how dark the night is, from the towns around", async () => {
    const answer = await ask(() => json({}), { townLights: async () => ({ status: "ok", towns: [["Bigtown city", 41.9, -77.45, 400_000, 6]] }) }).body("sky");
    expect(answer).toMatchObject({ known: true, headline: expect.stringMatching(/sky|glow/), detail: expect.stringMatching(/Moon \d+% lit/) });
  });

  it("words rock, age and flow", () => {
    expect(rockKinds("Major:{shale,sandstone}, Minor:{limestone}")).toBe("Shale and sandstone");
    expect(rockKinds("volcanic, chert, greenstone")).toBe("Volcanic rock and chert");
    expect(rockKinds("")).toBeNull();
    expect(rockAge(365)).toBe("About 365 million years old, when fish ruled the seas and the first forests grew");
    expect(rockAge(1_100)).toContain("1.1 billion");
    expect(rockAge(0.02)).toContain("20 thousand");
    expect(flowWords(5, [[10, 1]])).toBeNull();
    expect(riverName("Pine Creek at Cedar Run, PA")).toBe("Pine Creek at Cedar Run");
  });
});
