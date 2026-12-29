import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setHomeBy } from "@/application/planner/home-by";
import { askRoads } from "@/application/planner/road-gate";
import type { SurfaceRunSpan } from "@/application/ride-session/surface-ahead";
import type { WayOff, WayOffAsk } from "@/application/ride-session/ways-off";
import { readAhead } from "@/application/ride-session/ways-off-memory";
import type { Coordinate } from "@/domain/ride/types";
import { RoadNewsCard, RoadNewsRows, useRoadNews } from "@/ui/ride/RoadNews";
import { useRoadAhead } from "@/ui/ride/useRoadAhead";

vi.mock("@/application/planner/road-gate", () => ({ askRoads: vi.fn(), roadsAskedAt: () => Date.now() }));

const MILE = 1609.344;
/** 60 miles north. */
const LINE: readonly Coordinate[] = Array.from({ length: 61 }, (_, mile) => ({ lat: 40 + (mile * MILE) / 111_195, lon: -77 }));
const NOW = Date.parse("2026-12-24T20:00:00.000Z");
const RIDE = "ride_road";

const clear = { answered: true as const, check: { notices: [] } as never };
const shutAt = (mile: number) => ({ answered: true as const, check: {
  notices: [{ code: "road-closed", message: "Gun Club Rd is closed: bridge out.", mile }],
  blocks: [{ fromMeters: mile * MILE, toMeters: (mile + 0.5) * MILE, avoid: [[]] }],
} as never });
const way = (kind: WayOff["kind"], leaveMile: number, more: Partial<WayOff> = {}): WayOff => ({
  kind, leaveMeters: leaveMile * MILE, meetMeters: kind === "home" ? null : (leaveMile + 6) * MILE, road: kind === "home" ? "Ridge Rd" : "Mill Rd",
  leg: { geometry: [LINE[0]!, LINE[1]!], distanceMeters: 5_000, durationSeconds: 400, instructions: [] },
  addedSeconds: kind === "home" ? -40 * 60 : 6 * 60, addedMeters: 4_000, closureChecked: true, skips: [], surface: null, checkedAtMs: NOW, ...more,
});

let find: ReturnType<typeof vi.fn<(ask: WayOffAsk) => Promise<WayOff | null>>>;
const say = vi.fn();
const take = vi.fn();
const store = { getState: () => ({ findWayOff: find }) } as never;

interface Riding { readonly mile: number; readonly routeKey?: string; readonly noSignal?: boolean; readonly onRoute?: boolean; readonly runs?: readonly SurfaceRunSpan[]; readonly remainingSeconds?: number; readonly line?: readonly Coordinate[]; readonly stoodMinutes?: number | null; readonly keptHomes?: readonly WayOff[]; readonly onHomes?: (homes: readonly WayOff[], fromMeters: number) => void }
function Ride({ mile, routeKey = "route_a", noSignal = false, onRoute = true, runs = NO_RUNS, remainingSeconds = 3_600, line = LINE, stoodMinutes = null, keptHomes, onHomes }: Riding) {
  const context = { alongMeters: mile * MILE, remainingSeconds, nowMs: NOW };
  const road = useRoadAhead({ store, routeKey, rideId: RIDE, line, surfaceRuns: runs, onRoute, speedMps: 20, stoodMinutes, noSignal, keptHomes, onHomes, ...context });
  const { news, rideOn } = useRoadNews({ road, context, say });
  return <>
    {news === null ? null : <RoadNewsCard news={news} busy={false} onTake={take} onRideOn={rideOn} />}
    <RoadNewsRows road={road} context={context} noSignal={noSignal} busy={false} onTake={take} />
  </>;
}
const NO_RUNS: readonly SurfaceRunSpan[] = [];
/** Everything already due happens, and what that brings about too. */
const settle = async (ms = 0) => { for (const step of [ms, 1, 1, 1]) await act(async () => { await vi.advanceTimersByTimeAsync(step); }); };
const title = () => screen.queryByTestId("road-news-title")?.textContent ?? null;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  window.localStorage.clear();
  setHomeBy(RIDE, null);
  find = vi.fn(async () => null);
  say.mockClear(); take.mockClear();
  vi.mocked(askRoads).mockReset().mockResolvedValue(clear);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("a road ahead that is shut", () => {
  it("looks for the way around long before it says anything, then offers it once, aloud and on the map", async () => {
    vi.mocked(askRoads).mockResolvedValue(shutAt(25));
    find.mockImplementation(async (ask) => (ask.kind === "around" ? way("around", 23) : null));
    const view = render(<Ride mile={2} />);
    await settle();
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ kind: "around", fromMeters: 25 * MILE }), expect.anything());
    expect(title()).toBeNull();
    expect(screen.getByTestId("road-row-shut")).toHaveTextContent("Reported closed in 23 mi");
    view.rerender(<Ride mile={18.5} />);
    await settle();
    expect(title()).toBe("Reported closed in 6.5 mi");
    expect(screen.getByTestId("road-news-text")).toHaveTextContent("Mill Rd in 4.5 mi · +6 min");
    expect(screen.getByTestId("road-news-reason")).toHaveTextContent("Gun Club Rd is closed: bridge out.");
    view.rerender(<Ride mile={19} />);
    await settle();
    expect(say.mock.calls).toEqual([["A road ahead is reported closed, in 6 and a half miles. There is a way around in 4 and a half miles."]]);
    fireEvent.click(screen.getByTestId("road-news-take"));
    expect(take).toHaveBeenCalledWith(expect.objectContaining({ kind: "around", road: "Mill Rd" }));
  });

  it("is still known, with its way around, when the app is opened again with no signal", async () => {
    vi.mocked(askRoads).mockResolvedValue(shutAt(10));
    find.mockImplementation(async (ask) => (ask.kind === "around" ? way("around", 8, { skips: ["Wawa"] }) : way("home", 12)));
    const view = render(<Ride mile={5.5} />);
    await settle(7_000);
    view.unmount();
    vi.mocked(askRoads).mockClear();
    render(<Ride mile={5.6} noSignal />);
    await settle();
    expect(title()).toBe("Reported closed in 4.4 mi");
    // What the way leaves out is said before it is taken.
    expect(screen.getByTestId("road-news-text")).toHaveTextContent("Mill Rd in 2.4 mi · +6 min · skips Wawa");
    expect(screen.queryByTestId("road-row-home")).toBeNull();
    expect(askRoads).not.toHaveBeenCalled();
  });

  it("is said aloud at once when it is near, and the way around when it is found", async () => {
    vi.mocked(askRoads).mockResolvedValue(shutAt(2));
    let found: (way: WayOff) => void = () => undefined;
    find.mockImplementation((ask) => (ask.kind === "around" ? new Promise((resolve) => { found = resolve; }) : Promise.resolve(null)));
    render(<Ride mile={1} />);
    await settle();
    expect(say.mock.calls).toEqual([["A road ahead is reported closed, in a mile."]]);
    await act(async () => found(way("around", 1.6)));
    expect(say.mock.calls.slice(1)).toEqual([["There is a way around in half a mile."]]);
  });

  it("takes riding on for an answer, and says so in the menu still", async () => {
    vi.mocked(askRoads).mockResolvedValue(shutAt(4));
    render(<Ride mile={1} />);
    await settle();
    expect(screen.getByTestId("road-news-text")).toHaveTextContent("No way around found");
    expect(screen.queryByTestId("road-news-take")).toBeNull();
    fireEvent.click(screen.getByTestId("road-news-ride-on"));
    expect(title()).toBeNull();
    expect(screen.getByTestId("road-row-shut")).toHaveTextContent("No way around found");
  });

  it("never offers a way whose turn is behind the rider", async () => {
    vi.mocked(askRoads).mockResolvedValue(shutAt(10));
    find.mockImplementation(async (ask) => (ask.kind === "around" ? way("around", 8) : null));
    const view = render(<Ride mile={7} />);
    await settle();
    expect(screen.getByTestId("road-news-take")).toBeVisible();
    view.rerender(<Ride mile={7.99} />);
    expect(screen.queryByTestId("road-news-take")).toBeNull();
    expect(screen.queryByTestId("road-row-shut-take")).toBeNull();
    expect(screen.getByTestId("road-row-shut")).toHaveTextContent("The way around is behind you");
  });

  it("says it could not look when nobody ever answers, and when there is no signal to ask with", async () => {
    vi.mocked(askRoads).mockResolvedValue(shutAt(4));
    find.mockImplementation(async (ask) => { if (ask.kind === "around") throw new Error("unreachable"); return null; });
    const view = render(<Ride mile={1} />);
    await settle();
    view.rerender(<Ride mile={1} noSignal />);
    expect(screen.getByTestId("road-news-text")).toHaveTextContent("Couldn't look for a way around");
    view.rerender(<Ride mile={1} />);
    for (let time = 0; time < 9; time += 1) await settle(21_000);
    expect(screen.getByTestId("road-news-text")).toHaveTextContent("Couldn't look for a way around");
    expect(find.mock.calls.filter(([ask]) => ask.kind === "around").length).toBeLessThan(12);
  });

  it("does not turn silence into no way around: it is asked again", async () => {
    vi.mocked(askRoads).mockResolvedValue(shutAt(4));
    let calls = 0;
    find.mockImplementation(async (ask) => { if (ask.kind !== "around") return null; calls += 1; if (calls === 1) throw new Error("unreachable"); return way("around", 3); });
    render(<Ride mile={1} />);
    await settle();
    expect(screen.getByTestId("road-news-text")).toHaveTextContent("Looking for a way around");
    await settle(25_000);
    expect(screen.getByTestId("road-news-text")).toHaveTextContent("Mill Rd in 2 mi");
  });

  it("says closures were not checked when nobody answered, and never that the road is open", async () => {
    vi.mocked(askRoads).mockResolvedValue({ answered: false });
    render(<Ride mile={1} />);
    await settle();
    expect(screen.getByTestId("road-row-roads")).toHaveTextContent("Closures not checked for this ride");
    expect(screen.queryByText(/no closure/i)).toBeNull();
  });

  it("does not call a road clear where no closure feed covers it", async () => {
    vi.mocked(askRoads).mockResolvedValue({ answered: true, check: { notices: [], closures: { status: "unknown", value: null, confidence: null, provenance: [], reason: "No closure feed covers this route." } } as never });
    render(<Ride mile={1} />);
    await settle();
    expect(screen.getByTestId("road-row-roads")).toHaveTextContent(/^No closure feed for this area/);
    expect(screen.getByTestId("road-row-roads")).toHaveTextContent(/as of \d/);
  });

  it("names a closure far down the road, and looks for the way around closer to it", async () => {
    vi.mocked(askRoads).mockResolvedValue(shutAt(50));
    render(<Ride mile={1} />);
    await settle(7_000);
    expect(screen.getByTestId("road-row-shut")).toHaveTextContent("Reported closed in 49 mi");
    expect(find.mock.calls.every(([ask]) => ask.kind === "home")).toBe(true);
    expect(title()).toBeNull();
  });
});

describe("an early way home", () => {
  it("is found one junction at a time, kept for no signal, and gone once its junction is passed", async () => {
    let next = 0;
    find.mockImplementation(async (ask) => (ask.kind === "home" ? [way("home", 12), way("home", 12.1), way("home", 30, { road: "Church Rd", closureChecked: false })][next++] ?? null : null));
    const view = render(<Ride mile={1} />);
    expect(find).not.toHaveBeenCalled();
    await settle(7_000);
    expect(readAhead("route_a", LINE.length)).toMatchObject({ complete: true, homes: [{ road: "Ridge Rd" }, { road: "Church Rd" }] });
    expect(screen.getByTestId("road-row-home")).toHaveTextContent("Ridge Rd in 11 mi · 40 min sooner");
    // The app is closed and opened again where there is no signal.
    view.unmount();
    find.mockClear();
    const again = render(<Ride mile={11} noSignal />);
    await settle(1);
    expect(screen.getByTestId("road-row-home")).toHaveTextContent("Ridge Rd in 1 mi");
    again.rerender(<Ride mile={13} noSignal />);
    expect(screen.getByTestId("road-row-home")).toHaveTextContent("Church Rd in 17 mi · 40 min sooner · closures not checked");
    again.rerender(<Ride mile={31} noSignal />);
    expect(screen.queryByTestId("road-row-home")).toBeNull();
    expect(find).not.toHaveBeenCalled();
  });

  it("stored with the ride before it was ridden, is there on a ride that starts with no signal, with its age", async () => {
    const DAY = 86_400_000;
    const keptHomes = [way("home", 12, { checkedAtMs: NOW - 3 * DAY }), way("home", 30, { road: "Church Rd", checkedAtMs: NOW - 3_600_000 })];
    const view = render(<Ride mile={1} noSignal keptHomes={keptHomes} />);
    await settle(1);
    expect(screen.getByTestId("road-row-home")).toHaveTextContent("Ridge Rd in 11 mi · 40 min sooner · closures checked 3 days ago");
    fireEvent.click(screen.getByTestId("road-row-home-take"));
    expect(take).toHaveBeenCalledWith(keptHomes[0]);
    view.rerender(<Ride mile={13} noSignal keptHomes={keptHomes} />);
    expect(screen.getByTestId("road-row-home")).toHaveTextContent(/Church Rd in 17 mi · 40 min soonerTake it$/);
    expect(find).not.toHaveBeenCalled();
  });

  it("water crossings stored with the ride are known with no signal, with no river level; today's answer replaces them", async () => {
    const today = { alongMeters: [9_000], river: { name: "Pine Creek", level: "high", awayMeters: 900 }, riversRead: true };
    const ask = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(today));
    const keptWater = [8_000];
    function Water({ noSignal }: { readonly noSignal: boolean }) {
      const { water } = useRoadAhead({ store, routeKey: "route_a", rideId: RIDE, line: LINE, surfaceRuns: NO_RUNS, alongMeters: MILE, onRoute: true, speedMps: 20, remainingSeconds: 3_600, stoodMinutes: null, nowMs: NOW, noSignal, keptWater });
      return <output>{JSON.stringify(water)}</output>;
    }
    const said = (): unknown => JSON.parse(screen.getByRole("status").textContent);
    const view = render(<Water noSignal />);
    await settle(1);
    expect(said()).toEqual({ alongMeters: [8_000], river: null, riversRead: false });
    expect(ask).not.toHaveBeenCalled();
    view.rerender(<Water noSignal={false} />);
    await settle(1);
    expect(said()).toEqual(today);
    ask.mockRestore();
  });

  it("asked about today, the stored ones are not used, and today's are handed over to be stored", async () => {
    const onHomes = vi.fn();
    let next = 0;
    find.mockImplementation(async (ask) => (ask.kind === "home" ? [way("home", 20)][next++] ?? null : null));
    const keptHomes = [way("home", 12, { road: "Old Rd" })];
    const view = render(<Ride mile={1} keptHomes={keptHomes} onHomes={onHomes} />);
    await settle(1);
    // Until there is an answer, what the phone holds is offered: the signal may be too weak for one.
    expect(screen.getByTestId("road-row-home")).toHaveTextContent("Old Rd in 11 mi");
    await settle(7_000);
    expect(screen.getByTestId("road-row-home")).toHaveTextContent("Ridge Rd in 19 mi");
    expect(onHomes.mock.calls).toEqual([[[expect.objectContaining({ leaveMeters: 20 * MILE })], expect.any(Number)]]);
    expect(onHomes.mock.calls[0]![1] / MILE).toBeCloseTo(6.9, 1);
    // A reload reads them from the phone: that is not news.
    view.unmount();
    render(<Ride mile={2} onHomes={onHomes} />);
    await settle(7_000);
    expect(onHomes).toHaveBeenCalledTimes(1);
  });

  it("is not offered past a road that is shut", async () => {
    vi.mocked(askRoads).mockResolvedValue(shutAt(10));
    find.mockImplementation(async (ask) => (ask.kind === "home" ? way("home", 12) : null));
    render(<Ride mile={1} />);
    await settle(7_000);
    expect(screen.queryByTestId("road-row-home-take")).toBeNull();
  });

  it("comes up by itself when the ride is late, near its junction, and is told once", async () => {
    setHomeBy(RIDE, { at: new Date(NOW + 48 * 60_000).toISOString(), stopMinutes: 0, reserveMinutes: 10 });
    find.mockImplementation(async (ask) => (ask.kind === "home" ? way("home", 12) : null));
    const view = render(<Ride mile={1} />);
    await settle(7_000);
    expect(title()).toBeNull();
    view.rerender(<Ride mile={9} />);
    expect(title()).toMatch(/^12 min late for /);
    expect(screen.getByTestId("road-news-text")).toHaveTextContent(/^Ridge Rd in 3 mi · home /);
    expect(say).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("road-news-ride-on"));
    expect(title()).toBeNull();
    view.rerender(<Ride mile={9.5} remainingSeconds={3_600 + 16 * 60} />);
    expect(title()).toMatch(/^28 min late/);
  });

  it("counts the stops still to be made, and not those already made", async () => {
    setHomeBy(RIDE, { at: new Date(NOW + 70 * 60_000).toISOString(), stopMinutes: 20, reserveMinutes: 0 });
    find.mockImplementation(async (ask) => (ask.kind === "home" ? way("home", 3) : null));
    const view = render(<Ride mile={1} stoodMinutes={0} />);
    await settle(7_000);
    expect(title()).toMatch(/^10 min late/);
    view.rerender(<Ride mile={1} stoodMinutes={18} />);
    expect(title()).toBeNull();
  });

  it("says nothing on time", async () => {
    setHomeBy(RIDE, { at: new Date(NOW + 58 * 60_000).toISOString(), stopMinutes: 0, reserveMinutes: 10 });
    find.mockImplementation(async (ask) => (ask.kind === "home" ? way("home", 3) : null));
    render(<Ride mile={1} />);
    await settle(7_000);
    expect(title()).toBeNull();
    expect(say).not.toHaveBeenCalled();
  });
});

describe("a loop with no early way home", () => {
  const LOOP: readonly Coordinate[] = [...LINE, ...[...LINE].reverse()];
  it("says so once all of it was looked over, and a ride to somewhere else says nothing of home", async () => {
    render(<Ride mile={1} line={LOOP} />);
    await settle();
    expect(screen.getByTestId("road-row-home")).toHaveTextContent("looking for a shorter way back");
    await settle(7_000);
    expect(screen.getByTestId("road-row-home")).toHaveTextContent("No early way home");
    cleanup();
    render(<Ride mile={1} routeKey="route_b" />);
    await settle(7_000);
    expect(screen.queryByTestId("road-row-home")).toBeNull();
  });
});

describe("a stretch off pavement", () => {
  const runs: readonly SurfaceRunSpan[] = [{ from: 0, to: 5 * MILE, kind: "paved" }, { from: 5 * MILE, to: 8 * MILE, kind: "gravel" }, { from: 8 * MILE, to: 60 * MILE, kind: "paved" }];

  it("is looked around before the signal goes, and the way says what nobody measured", async () => {
    find.mockImplementation(async (ask) => (ask.kind === "around" ? way("around", 4, { surface: { unpavedMeters: 0, unknownMeters: 100 } }) : null));
    const view = render(<Ride mile={2} runs={runs} />);
    await settle();
    view.rerender(<Ride mile={2.5} runs={runs} noSignal />);
    const row = screen.getByTestId("road-row-unpaved");
    expect(row).toHaveTextContent("Unpaved for 3 mi in 2.5 mi");
    expect(row).toHaveTextContent("Mill Rd · +6 min · 350 ft unknown surface");
    expect(row).not.toHaveTextContent("all paved");
    fireEvent.click(screen.getByTestId("road-row-unpaved-take"));
    expect(take).toHaveBeenCalledWith(expect.objectContaining({ kind: "around" }));
  });

  it("is what the ride is for when there is much of it: a way around is only looked for when asked", async () => {
    find.mockImplementation(async (ask) => (ask.kind === "around" ? way("around", 4, { surface: { unpavedMeters: 0, unknownMeters: 0 } }) : null));
    render(<Ride mile={2} runs={[{ from: 0, to: 5 * MILE, kind: "paved" }, { from: 5 * MILE, to: 40 * MILE, kind: "gravel" }, { from: 40 * MILE, to: 60 * MILE, kind: "paved" }]} />);
    await settle(7_000);
    expect(find.mock.calls.every(([ask]) => ask.kind === "home")).toBe(true);
    fireEvent.click(screen.getByTestId("road-row-unpaved-take"));
    await settle();
    expect(screen.getByTestId("road-row-unpaved")).toHaveTextContent("all paved");
  });

  it("is never gone around by a turn past a road that is shut", async () => {
    vi.mocked(askRoads).mockResolvedValue(shutAt(3.5));
    find.mockImplementation(async (ask) => (ask.kind === "around" && ask.fromMeters === 5 * MILE ? way("around", 4) : null));
    render(<Ride mile={2} runs={runs} />);
    await settle();
    expect(screen.getByTestId("road-row-unpaved")).toHaveTextContent("The way around is past the closed road");
    expect(screen.queryByTestId("road-row-unpaved-take")).toBeNull();
  });
});

it("asks for nothing before the ride is on its line, or when none is followed", async () => {
  render(<Ride mile={0} onRoute={false} />);
  await settle(10_000);
  expect(askRoads).not.toHaveBeenCalled();
  expect(find).not.toHaveBeenCalled();
});
