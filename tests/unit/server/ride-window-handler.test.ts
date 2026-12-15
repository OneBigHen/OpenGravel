import { describe, expect, it, vi } from "vitest";

import type { WeatherForecastPeriod } from "@/application/preparation/providers";
import type { HourlyForecastSource } from "@/server/weather/forecast-source";
import { handleRideWindowRequest, type RideWindowResponse } from "@/server/weather/ride-window";

const HOUR = 3_600_000;
// Friday 12 June 2026, 8 am EDT.
const NOW = Date.parse("2026-06-12T12:00:00Z");

/** Dry and mild through Saturday, then rain. */
function forecast(): WeatherForecastPeriod[] {
  return Array.from({ length: 100 }, (_, index) => {
    const start = NOW - 2 * HOUR + index * HOUR;
    const wet = start > Date.parse("2026-06-14T04:00:00Z");
    return {
      name: "", startTime: new Date(start).toISOString(), endTime: new Date(start + HOUR).toISOString(),
      temperatureF: 70, windMph: 6, precipChance: wet ? 80 : 5, shortForecast: wet ? "Rain" : "Sunny",
    };
  });
}

const LINE = Array.from({ length: 11 }, (_, index) => ({ lon: -75.99, lat: 40.634 + index * 0.03 }));

function post(body: unknown): Request {
  return new Request("http://localhost/api/weather/ride-window", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

describe("POST /api/weather/ride-window", () => {
  it("scores the next three days for this line and names the best dry window", async () => {
    const source: HourlyForecastSource = { forecast: vi.fn(async () => forecast()) };
    const response = await handleRideWindowRequest(post({ line: LINE, durationSeconds: 3600, timeZone: "America/New_York" }), { source, now: () => NOW });
    expect(response.status).toBe(200);
    const body = (await response.json()) as RideWindowResponse;
    expect(body.speedMph).toBe(40);
    expect(body.answer.status).toBe("ok");
    if (body.answer.status !== "ok") return;
    // Saturday ends wet at midnight UTC+4: every offered departure is before it.
    expect(body.answer.best.toMs).toBeLessThan(Date.parse("2026-06-14T04:00:00Z"));
    expect(body.answer.candidates.length).toBeGreaterThan(10);
  });

  it("says unknown, never dry, when the forecast is down", async () => {
    const source: HourlyForecastSource = { forecast: vi.fn(async () => { throw new Error("NWS down"); }) };
    const response = await handleRideWindowRequest(post({ line: LINE, durationSeconds: 3600 }), { source, now: () => NOW });
    expect(((await response.json()) as RideWindowResponse).answer).toMatchObject({ status: "none", reason: "unknown" });
  });

  it("refuses a body it cannot score", async () => {
    const source: HourlyForecastSource = { forecast: vi.fn(async () => forecast()) };
    expect((await handleRideWindowRequest(post({ line: LINE.slice(0, 1), durationSeconds: 3600 }), { source })).status).toBe(400);
    expect((await handleRideWindowRequest(post({ line: LINE, durationSeconds: 0 }), { source })).status).toBe(400);
    expect((await handleRideWindowRequest(post({ line: LINE, durationSeconds: 20 * 3600 }), { source })).status).toBe(400);
    expect((await handleRideWindowRequest(post({ line: LINE, durationSeconds: 3600, timeZone: "Mars/Olympus" }), { source })).status).toBe(400);
    expect(source.forecast).not.toHaveBeenCalled();
  });
});
