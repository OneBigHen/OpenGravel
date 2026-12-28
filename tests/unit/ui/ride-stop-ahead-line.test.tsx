import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StopAhead } from "@/application/ride-session/stops-ahead";
import { RideStopAheadCard, RideStopAheadLine, type RideStopAheadLineProps } from "@/ui/ride/RideStopAheadLine";
import { createStopAheadMemory, useStopAhead, type StopAheadInput } from "@/ui/ride/useStopAhead";

const north = (steps: number) => ({ lon: -75, lat: 40 + steps * 0.01 });
const route = Array.from({ length: 101 }, (_, i) => north(i));
const stop = (id: string, name: string, steps: number, over: Partial<StopAhead> = {}): StopAhead =>
  ({ id, name, kind: "event", coordinate: north(steps), state: "on", text: "On until 1 PM", endsAt: null, ...over });
const STOPS = [stop("a", "Farmers market", 13), stop("b", "Art museum", 30, { kind: "sight", state: "unknown", text: "Hours not known" })];

const answering = (stops: readonly StopAhead[]) => async (_url: string, _init?: RequestInit) =>
  Response.json({ availability: "available", stops, askAgain: { afterMiles: 5, afterSeconds: 45 } });
const fetchMock = vi.fn(answering(STOPS));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  fetchMock.mockImplementation(answering(STOPS));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Props = StopAheadInput & Pick<RideStopAheadLineProps, "held" | "onAddStop"> & {
  /** The menu is shut and no other card wants the spot. */
  readonly cardSlot?: boolean;
  readonly onOpen?: () => void;
  readonly sheet?: "break" | "gas-warning" | "gas";
};

/** The ride screen's share: one hook, its card and its menu row. */
function Ride(props: Props) {
  const ahead = useStopAhead(props);
  return (
    <>
      {props.cardSlot && ahead.shown !== null && !props.held
        ? <RideStopAheadCard shown={ahead.shown} memory={props.memory} onOpen={props.onOpen ?? (() => undefined)} /> : null}
      <div className="og-ride__sheet">
        {props.sheet === "break" ? <div className="og-ride-break" /> : null}
        {props.sheet === "gas-warning" || props.sheet === "gas" ? <div className="og-ride-fuel" data-tone={props.sheet === "gas" ? "next" : "warn"} /> : null}
        <RideStopAheadLine shown={ahead.shown} held={props.held} onRetire={ahead.retire} onAddStop={props.onAddStop} />
      </div>
    </>
  );
}

const base: Props = {
  memory: createStopAheadMemory(), active: true, position: north(0), fixFresh: true, headingDegrees: 0, averageMph: 38,
  route, alongMeters: 0, noSignal: false, held: false,
};
const wait = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const line = () => screen.queryByTestId("ride-stop-ahead-line");
const sent = (call: number) => JSON.parse(fetchMock.mock.calls[call]![1]!.body as string);

async function open(over: Partial<Props> = {}) {
  const props = { ...base, memory: createStopAheadMemory(), ...over };
  const view = render(<Ride {...props} />);
  await wait();
  return { view, props, move: (next: Partial<Props>) => view.rerender(<Ride {...props} {...next} />) };
}

describe("RideStopAheadLine", () => {
  it("asks at the start and shows only the best one", async () => {
    await open({ onAddStop: vi.fn() });
    expect(line()).toHaveTextContent("Farmers market in 9 mi · On until 1 PM");
    expect(screen.getAllByTestId("ride-stop-ahead")).toHaveLength(1);
    expect(sent(0)).toMatchObject({ position: north(0) });
    expect(sent(0).line.length).toBeGreaterThan(1);
    expect(sent(0).headingDegrees).toBeUndefined();
  });

  it("sends the ride's average pace, and none when it is not known", async () => {
    await open({ averageMph: 31.6 });
    expect(sent(0).speedMph).toBe(32);
    await open({ averageMph: null });
    expect(sent(1)).not.toHaveProperty("speedMph");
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

  it("aborts and goes quiet when the ride is over, the screen still up", async () => {
    const { move } = await open();
    move({ active: false });
    expect(line()).toBeNull();
    await wait(600_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stays quiet when the answer is unavailable", async () => {
    fetchMock.mockImplementationOnce(async () => Response.json({ availability: "unavailable", stops: [], reason: "x", retryable: true }));
    await open();
    expect(line()).toBeNull();
  });
});

describe("the glance card", () => {
  const card = () => screen.queryByTestId("ride-stop-card");

  it("shows for 25 seconds, once per place, and the menu row carries on", async () => {
    const { move } = await open({ cardSlot: true });
    await wait(1_000);
    expect(card()).toHaveTextContent("Farmers market9 mi · On until 1 PM");
    expect(card()!.querySelectorAll("button")).toHaveLength(0);
    await wait(25_000);
    expect(card()).toBeNull();
    expect(line()).not.toBeNull();
    move({ cardSlot: false });
    move({ cardSlot: true });
    await wait(700_000);
    expect(card()).toBeNull();
  });

  it("lets an open place have its card while an overlook is still ahead, but not under an open menu", async () => {
    const overlook = stop("o", "Hogback Overlook", 13, { kind: "sight", state: "unknown", text: "Overlook", openAir: true });
    fetchMock.mockImplementation(answering([overlook, stop("c", "Trail Cafe", 15)]));
    const { move } = await open({ cardSlot: true });
    await wait(1_000);
    expect(card()).toHaveTextContent("Hogback Overlook");
    // Its card is over, and the next one is not due for ten minutes: the row does not jump.
    await wait(300_000);
    expect(line()).toHaveTextContent("Hogback Overlook");
    move({ cardSlot: false, menuOpen: true });
    await wait(400_000);
    expect(line()).toHaveTextContent("Hogback Overlook");
    move({ cardSlot: true, menuOpen: false });
    await wait(7_000);
    expect(card()).toHaveTextContent("Trail Cafe");
    // It stays while it is ahead, its card gone or not.
    await wait(60_000);
    expect(line()).toHaveTextContent("Trail Cafe");
  });

  it("opens the menu on a tap and does not come back", async () => {
    const onOpen = vi.fn();
    await open({ cardSlot: true, onOpen });
    await wait(1_000);
    fireEvent.click(card()!);
    expect(onOpen).toHaveBeenCalledOnce();
    await wait(2_000);
    expect(card()).toBeNull();
  });

  it.each(["break", "gas-warning"] as const)("waits beside a %s line, without using up its turn", async (sheet) => {
    const { move } = await open({ cardSlot: true, sheet });
    await wait(30_000);
    expect(card()).toBeNull();
    move({ sheet: undefined });
    await wait(1_000);
    expect(card()).not.toBeNull();
  });

  it("is not put off by a plain next-gas line", async () => {
    await open({ cardSlot: true, sheet: "gas" });
    await wait(1_000);
    expect(card()).not.toBeNull();
  });
});
