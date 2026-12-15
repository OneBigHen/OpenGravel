import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearWeatherCache } from "@/server/weather/cache";
import { groundFromHourly, handleRecentRainRequest, readingFromHourly } from "@/server/weather/recent-rain";

const NOW = Date.parse("2026-12-14T18:00:00Z");
const NOW_S = NOW / 1000;

function hourly(rainAt: (hoursAgo: number) => number) {
  const time: number[] = [], precipitation: number[] = [];
  for (let ago = 48; ago >= -1; ago -= 1) {
    time.push(NOW_S - ago * 3600);
    precipitation.push(rainAt(ago));
  }
  return { time, precipitation };
}

function post(points: unknown) {
  return new Request("http://local/api/weather/recent-rain", { method: "POST", body: JSON.stringify({ points }) });
}

beforeEach(() => clearWeatherCache());

describe("recent rain reading", () => {
  it("adds the last 48 hours and finds the last wet hour, ignoring the hour still to come", () => {
    const reading = readingFromHourly(hourly((ago) => (ago === 5 || ago === 30 ? 0.4 : ago === -1 ? 3 : 0)), NOW_S);
    expect(reading).toMatchObject({ inches48h: 0.8, hoursSinceRain: 5 });
  });

  it("counts a wet hour labelled this hour as within the hour, not rounded up", () => {
    const at = NOW_S + 50 * 60;
    expect(readingFromHourly(hourly((ago) => (ago === 1 ? 0.3 : 0)), at).hoursSinceRain).toBe(1);
  });

  it("reports a dry 48 hours as no recent rain, and too few hours as unknown", () => {
    expect(readingFromHourly(hourly(() => 0), NOW_S)).toEqual({ inches48h: 0, hoursSinceRain: null, frozenHours7d: null, soilNowC: null, hoursSinceFrozen: null });
    const short = hourly(() => 0);
    expect(readingFromHourly({ time: short.time.slice(0, 10), precipitation: short.precipitation.slice(0, 10) }, NOW_S))
      .toEqual({ inches48h: null, hoursSinceRain: null, frozenHours7d: null, soilNowC: null, hoursSinceFrozen: null });
    expect(readingFromHourly({ time: [1], precipitation: [] }, NOW_S).inches48h).toBeNull();
  });
});

describe("ground over the last week", () => {
  function week(soilAt: (hoursAgo: number) => number | null) {
    const time: number[] = [], soil: (number | null)[] = [];
    for (let ago = 168; ago >= -1; ago -= 1) {
      time.push(NOW_S - ago * 3600);
      soil.push(soilAt(ago));
    }
    return { time, soil };
  }

  it("counts frozen hours over 7 days and reads the latest temperature, not the hour to come", () => {
    const { time, soil } = week((ago) => (ago === -1 ? -9 : ago >= 10 && ago < 70 ? -1.2 : 1.6));
    expect(groundFromHourly(time, soil, NOW_S)).toEqual({ frozenHours7d: 60, soilNowC: 1.6, hoursSinceFrozen: 10 });
  });

  it("never rounds a reading across freezing", () => {
    const warm = week((ago) => (ago === 0 ? 0.04 : ago < 50 ? -1 : 3));
    expect(groundFromHourly(warm.time, warm.soil, NOW_S)).toMatchObject({ soilNowC: 0.1, hoursSinceFrozen: 1 });
    const cold = week((ago) => (ago === 0 ? -0.04 : 3));
    expect(groundFromHourly(cold.time, cold.soil, NOW_S)).toMatchObject({ soilNowC: 0, hoursSinceFrozen: 0 });
  });

  it("reads unknown for a short week, a stale latest hour, or no series", () => {
    const { time, soil } = week((ago) => (ago > 100 ? null : 2));
    expect(groundFromHourly(time, soil, NOW_S)).toEqual({ frozenHours7d: null, soilNowC: null, hoursSinceFrozen: null });
    const stale = week((ago) => (ago < 5 ? null : 2));
    expect(groundFromHourly(stale.time, stale.soil, NOW_S)).toEqual({ frozenHours7d: null, soilNowC: null, hoursSinceFrozen: null });
    expect(groundFromHourly(time, undefined, NOW_S)).toEqual({ frozenHours7d: null, soilNowC: null, hoursSinceFrozen: null });
  });

  it("joins the rain reading", () => {
    const { time, soil } = week((ago) => (ago > 40 ? -2 : 0.5));
    const precipitation = time.map(() => 0);
    expect(readingFromHourly({ time, precipitation, soil_temperature_6cm: soil }, NOW_S)).toEqual({ inches48h: 0, hoursSinceRain: null, frozenHours7d: 128, soilNowC: 0.5, hoursSinceFrozen: 41 });
  });
});

describe("POST /api/weather/recent-rain", () => {
  it("asks Open-Meteo once for every point and keeps their order", async () => {
    const fetcher = vi.fn(async (url: URL | RequestInfo) => {
      const asked = new URL(String(url));
      expect(asked.origin + asked.pathname).toBe("https://api.open-meteo.com/v1/forecast");
      expect(asked.searchParams.get("past_hours")).toBe("168");
      expect(asked.searchParams.get("hourly")).toBe("precipitation,soil_temperature_6cm");
      expect(asked.searchParams.get("precipitation_unit")).toBe("inch");
      expect(asked.searchParams.get("latitude")).toBe("40.95,40.75");
      return Response.json([{ hourly: hourly((ago) => (ago === 2 ? 1 : 0)) }, { hourly: hourly(() => 0) }]);
    });
    const response = await handleRecentRainRequest(post([{ lon: -77.85, lat: 40.95 }, { lon: -77.6, lat: 40.75 }]), { fetch: fetcher as typeof fetch, now: () => NOW });
    expect(await response.json()).toEqual({ readings: [
      { inches48h: 1, hoursSinceRain: 2, frozenHours7d: null, soilNowC: null, hoursSinceFrozen: null },
      { inches48h: 0, hoursSinceRain: null, frozenHours7d: null, soilNowC: null, hoursSinceFrozen: null },
    ] });
    expect(fetcher).toHaveBeenCalledOnce();

    // The second ask is served from the cache.
    await handleRecentRainRequest(post([{ lon: -77.85, lat: 40.95 }]), { fetch: fetcher as typeof fetch, now: () => NOW + 60_000 });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("answers unknown, never dry, when the provider is down, and does not cache the outage", async () => {
    const down = vi.fn(async () => new Response("busy", { status: 503 }));
    const response = await handleRecentRainRequest(post([{ lon: -77.85, lat: 40.95 }]), { fetch: down as typeof fetch, now: () => NOW });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ readings: [{ inches48h: null, hoursSinceRain: null, frozenHours7d: null, soilNowC: null, hoursSinceFrozen: null }] });
    const throwing = vi.fn(async () => { throw new Error("offline"); });
    await handleRecentRainRequest(post([{ lon: -77.85, lat: 40.95 }]), { fetch: throwing as typeof fetch, now: () => NOW });
    expect(throwing).toHaveBeenCalledOnce();
  });

  it("refuses bad bodies", async () => {
    const fetcher = vi.fn();
    expect((await handleRecentRainRequest(post([]), { fetch: fetcher as typeof fetch })).status).toBe(400);
    expect((await handleRecentRainRequest(post(Array.from({ length: 7 }, () => ({ lon: 0, lat: 0 }))), { fetch: fetcher as typeof fetch })).status).toBe(400);
    expect((await handleRecentRainRequest(post([{ lon: 0, lat: 91 }]), { fetch: fetcher as typeof fetch })).status).toBe(400);
    expect((await handleRecentRainRequest(new Request("http://local", { method: "POST", body: "{" }), { fetch: fetcher as typeof fetch })).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
