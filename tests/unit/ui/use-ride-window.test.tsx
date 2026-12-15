import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Coordinate } from "@/domain/ride/types";
import { RIDE_WINDOW_CLIENT_TTL_MS, useRideWindow, type RideWindowSubject } from "@/ui/weather/useRideWindow";

const LINE: Coordinate[] = Array.from({ length: 30 }, (_, index) => ({ lon: -77 + index * 0.01, lat: 41 }));
const SUBJECT: RideWindowSubject = { line: LINE, durationSeconds: 7200, distanceMeters: 80_000, timeZone: "America/New_York" };

function answer(fromMs: number) {
  return { speedMph: 45, answer: { status: "ok", best: { fromMs, toMs: fromMs, best: { departureMs: fromMs } }, other: null, candidates: [] } };
}

function Probe({ nowMs }: { nowMs: number }) {
  const state = useRideWindow(SUBJECT, nowMs);
  return <p data-testid="state">{state.status === "ready" && state.answer.status === "ok" ? `ready ${state.answer.best.fromMs}` : state.status}</p>;
}

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the best-time answer on a card left open", () => {
  it("keeps the old answer up and asks again once it is stale", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.parse("2026-06-12T12:00:00Z");
    vi.setSystemTime(start);
    let release: (() => void) | null = null;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(answer(1))))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { release = () => resolve(new Response(JSON.stringify(answer(2)))); }));
    vi.stubGlobal("fetch", fetchMock);

    const first = render(<Probe nowMs={start} />);
    expect(await screen.findByText("ready 1")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The rider leaves the route and comes back: the new card reads the shared cache.
    first.unmount();
    const { rerender } = render(<Probe nowMs={start} />);
    expect(screen.getByTestId("state").textContent).toBe("ready 1");

    // A minute later the answer is still fresh: nothing is asked.
    vi.setSystemTime(start + 60_000);
    rerender(<Probe nowMs={start + 60_000} />);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Past the TTL the card asks again, and the old answer stays up while it does.
    const later = start + RIDE_WINDOW_CLIENT_TTL_MS + 60_000;
    vi.setSystemTime(later);
    rerender(<Probe nowMs={later} />);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("state").textContent).toBe("ready 1");
    await act(async () => { release?.(); });
    expect(await screen.findByText("ready 2")).toBeTruthy();
  });
});
