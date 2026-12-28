import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StopAhead } from "@/application/ride-session/stops-ahead";
import { RideStopAheadLine, createStopAheadMemory, type RideStopAheadLineProps } from "@/ui/ride/RideStopAheadLine";

const north = (steps: number) => ({ lon: -75, lat: 40 + steps * 0.01 });
const route = Array.from({ length: 101 }, (_, i) => north(i));
const stop = (id: string, name: string, steps: number, over: Partial<StopAhead> = {}): StopAhead =>
  ({ id, name, kind: "event", coordinate: north(steps), state: "on", text: "On until 1 PM", endsAt: null, ...over });
const STOPS = [stop("a", "Farmers market", 13), stop("b", "Art museum", 30, { kind: "sight", state: "unknown", text: "Hours not known" })];

const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
  Response.json({ availability: "available", stops: STOPS, askAgain: { afterMiles: 5, afterSeconds: 45 } }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const base: RideStopAheadLineProps = {
  memory: createStopAheadMemory(), position: north(0), fixFresh: true, headingDegrees: 0, speedMps: 17,
  route, alongMeters: 0, noSignal: false, held: false,
};
const wait = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const line = () => screen.queryByTestId("ride-stop-ahead-line");
const sent = (call: number) => JSON.parse(fetchMock.mock.calls[call]![1]!.body as string);

async function open(over: Partial<RideStopAheadLineProps> = {}) {
  const props = { ...base, memory: createStopAheadMemory(), ...over };
  const view = render(<RideStopAheadLine {...props} />);
  await wait();
  return { view, props, move: (next: Partial<RideStopAheadLineProps>) => view.rerender(<RideStopAheadLine {...props} {...next} />) };
}

describe("RideStopAheadLine", () => {
  it("asks at the start and shows only the best one", async () => {
    await open({ onAddStop: vi.fn() });
    expect(line()).toHaveTextContent("Farmers market in 9 mi · On until 1 PM");
    expect(screen.getAllByTestId("ride-stop-ahead")).toHaveLength(1);
    expect(sent(0)).toMatchObject({ position: north(0), speedMph: 38 });
    expect(sent(0).line.length).toBeGreaterThan(1);
    expect(sent(0).headingDegrees).toBeUndefined();
  });

  it("sends the heading on a free ride", async () => {
    await open({ route: null, alongMeters: null });
    expect(sent(0)).toMatchObject({ headingDegrees: 0 });
    expect(sent(0).line).toBeUndefined();
  });

  it("counts the miles down and drops a passed place without asking again", async () => {
    const { move } = await open();
    move({ position: north(6), alongMeters: 6_672 });
    expect(line()).toHaveTextContent("Farmers market in 5 mi");
    move({ position: north(14), alongMeters: 15_570 });
    expect(line()).toHaveTextContent("Art museum in 11 mi · Hours not known");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("asks again after the time named, not before 40 seconds", async () => {
    await open();
    await wait(40_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await wait(5_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("never asks with no signal or a stale fix, and shows nothing", async () => {
    await open({ noSignal: true });
    await open({ fixFresh: false });
    await wait(600_000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(line()).toBeNull();
  });

  it("aborts the ask when the ride ends", async () => {
    fetchMock.mockImplementationOnce(() => new Promise<Response>(() => undefined));
    const { view } = await open();
    view.unmount();
    expect(fetchMock.mock.calls[0]![1]!.signal!.aborted).toBe(true);
  });

  it("Not now retires the place for the ride, even after the line remounts", async () => {
    const memory = createStopAheadMemory();
    const { view } = await open({ memory });
    fireEvent.click(screen.getByTestId("ride-stop-ahead-dismiss"));
    expect(line()).toHaveTextContent("Art museum");
    view.unmount();
    await open({ memory });
    expect(line()).toHaveTextContent("Art museum");
  });

  it("adds a stop only on the tap", async () => {
    const onAddStop = vi.fn();
    await open({ onAddStop });
    expect(onAddStop).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("ride-stop-ahead-add"));
    expect(onAddStop).toHaveBeenCalledWith(north(13), "Farmers market");
  });

  it("holds back while something matters more, and comes back after", async () => {
    const { move } = await open();
    move({ held: true });
    expect(line()).toBeNull();
    move({ held: false });
    expect(line()).not.toBeNull();
  });

  it("stays quiet when the answer is unavailable", async () => {
    fetchMock.mockImplementationOnce(async () => Response.json({ availability: "unavailable", stops: [], reason: "x", retryable: true }));
    await open();
    expect(line()).toBeNull();
  });
});
