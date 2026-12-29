import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AheadReport } from "@/application/ride-ahead/sky";
import { handleRideAhead } from "@/server/ride-ahead/handler";
import { clearRoadCache } from "@/server/ride-ahead/roads";

const NOW = Date.UTC(2026, 11, 28, 3, 5);
const quarters = Array.from({ length: 11 }, (_, nth) => Date.UTC(2026, 11, 28, 3) / 1000 + nth * 900);
const place = (rainAt: number) => ({ minutely_15: { time: quarters, precipitation: quarters.map((_, nth) => (nth >= rainAt ? 0.5 : 0)), snowfall: quarters.map(() => 0), wind_gusts_10m: quarters.map(() => 20), temperature_2m: quarters.map(() => 40), weather_code: quarters.map(() => 3), cloud_cover_low: quarters.map(() => 10), cloud_cover_mid: quarters.map(() => 20), cloud_cover_high: quarters.map(() => 90) } });
const station = (over: object = {}) => ({ name: "I-68 @ US-219", lat: 39.69, lon: -79.25, tsf0: 32.2, tmpf: 30, scond0: "Wet", utc_valid: "2026-12-28T02:50:00Z", ...over });
const alert = (event: string, over: object = {}) => ({ type: "Feature", properties: { event, severity: "Severe", onset: "2026-12-28T01:00:00Z", ends: "2026-12-28T12:00:00Z", areaDesc: "Garrett", ...over } });
const world = (over: { sky?: () => Response; road?: () => Response; warnings?: () => Response } = {}) => vi.fn(async (input: string | URL | Request) => {
  const { host } = new URL(String(input));
  if (host === "api.open-meteo.com") return over.sky?.() ?? Response.json([place(9), place(3)]);
  if (host === "mesonet.agron.iastate.edu") return over.road?.() ?? Response.json({ data: [station()] });
  return over.warnings?.() ?? Response.json({ type: "FeatureCollection", features: [alert("Winter Storm Warning"), alert("Gale Warning"), alert("Wind Advisory")] });
});
const POINTS = [[-79.3012, 39.7004, 0], [-79.2, 39.6, 2700]];
const ask = async (body: unknown, fetcher: unknown = world()) => {
  const response = await handleRideAhead(new Request("http://x/api/ride-ahead", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }), { fetch: fetcher as typeof fetch, now: () => NOW });
  return { status: response.status, body: await response.json() as AheadReport };
};
const busy = () => new Response("busy", { status: 503 });

beforeEach(clearRoadCache);

describe("POST /api/ride-ahead", () => {
  it("reads each place at the time the rider is there", async () => {
    const { body } = await ask({ points: POINTS });
    expect(body.sky).toEqual([{ inSeconds: 0, tempF: 40, rainMm: 0, snow: false, thunder: false, gustMph: 20, cloudPct: 45 }, { inSeconds: 2700, tempF: 40, rainMm: 0.5, snow: false, thunder: false, gustMph: 20, cloudPct: 45 }]);
    expect(body.road).toMatchObject({ tempF: 32.2, inSeconds: 0, dry: false });
    expect(body.warnings).toEqual([{ event: "Winter Storm Warning", inSeconds: 0, place: "Garrett" }, { event: "Winter Storm Warning", inSeconds: 2700, place: "Garrett" }]);
  });

  it("asks for about where the rider is, not exactly", async () => {
    const fetcher = world();
    await ask({ points: POINTS }, fetcher);
    expect(fetcher.mock.calls.map(([url]) => decodeURIComponent(String(url))).join()).not.toContain("79.3012");
  });

  it("lets each source fail alone, as unknown", async () => {
    expect((await ask({ points: POINTS }, world({ sky: busy }))).body).toMatchObject({ sky: null, road: { tempF: 32.2 } });
    clearRoadCache();
    expect((await ask({ points: POINTS }, world({ road: busy }))).body).toMatchObject({ road: null, warnings: [{}, {}] });
    expect((await ask({ points: POINTS }, world({ warnings: busy }))).body.warnings).toBeNull();
  });

  it("leaves out stations that are old, broken or far off", async () => {
    for (const over of [{ utc_valid: "2026-12-27T20:00:00Z" }, { tsf0: 5, tmpf: 45 }, { lat: 38.2 }, { tsf0: null }]) {
      clearRoadCache();
      expect((await ask({ points: POINTS }, world({ road: () => Response.json({ data: [station(over)] }) }))).body.road).toBeNull();
    }
  });

  it("refuses what is not a short list of places", async () => {
    for (const body of ["{", { points: [] }, { points: [[-79, 99, 0]] }, { points: [[-79, 39, 90_000]] }, { points: Array.from({ length: 9 }, () => POINTS[0]) }]) expect((await ask(body)).status).toBe(400);
  });
});
