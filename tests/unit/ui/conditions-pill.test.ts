import { describe, expect, it } from "vitest";

import { hazardWord } from "@/ui/place/ConditionsPill";

describe("the weather alert on a phone", () => {
  it("names the hazard and how sure it is: a flood watch is not a flood", () => {
    expect([
      "Flood Watch", "Severe Thunderstorm Warning", "Tornado Warning", "Winter Weather Advisory", "Ice Storm Warning", "Freezing Rain Advisory",
      "Freeze Warning", "Wind Chill Advisory", "High Wind Warning", "Dense Fog Advisory", "Red Flag Warning", "Special Weather Statement",
    ].map(hazardWord)).toEqual(["Flood watch", "Storm warning", "Tornado warning", "Snow advisory", "Ice warning", "Ice advisory", "Freeze warning", "Cold advisory", "Wind warning", "Fog advisory", "Fire warning", "Alert"]);
  });
});

describe("the weather pill when a refresh fails (#526)", () => {
  it("keeps the forecast it has, and asks nothing while the app is hidden", async () => {
    const { act, render, screen } = await import("@testing-library/react");
    const { createElement } = await import("react");
    const { vi } = await import("vitest");
    const { ConditionsPill } = await import("@/ui/place/ConditionsPill");
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const now = Date.now();
    const snapshot = {
      fetchedAt: new Date(now).toISOString(), source: "nws", alerts: [],
      forecast: [{ name: "Now", startTime: new Date(now - 3_600_000).toISOString(), endTime: new Date(now + 3_600_000).toISOString(), temperatureF: 41, shortForecast: "Sunny" }],
    };
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ snapshot }), { status: 200 }))
      .mockResolvedValue(new Response("busy", { status: 503 }));
    try {
      render(createElement(ConditionsPill, { at: { lat: 40.2, lon: -75.1 } }));
      expect(await screen.findByTestId("conditions")).toBeTruthy();
      await act(async () => { vi.advanceTimersByTime(10 * 60_000); await Promise.resolve(); await Promise.resolve(); });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId("conditions")).not.toBeNull();
      const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      await act(async () => { vi.advanceTimersByTime(10 * 60_000); await Promise.resolve(); });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      hidden.mockRestore();
    } finally {
      fetchMock.mockRestore();
      vi.useRealTimers();
    }
  });
});
