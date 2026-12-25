import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WayAround } from "@/application/planner/ride-around";
import { forgetRoads } from "@/application/planner/road-gate";
import type { Coordinate, RideIntent } from "@/domain/ride/types";
import { RoadGate, aroundCost } from "@/ui/next/RoadGate";
import { useRoadGate, type GateAnswer } from "@/ui/next/useRoadGate";

const LINE: readonly Coordinate[] = [{ lon: -75.7, lat: 40.1 }, { lon: -75.6, lat: 40.1 }];
const OTHER: readonly Coordinate[] = [{ lon: -76.7, lat: 40.1 }, { lon: -76.6, lat: 40.1 }];
const answers = vi.fn<(answer: GateAnswer) => void>();
const UNKNOWN = { value: null, status: "unknown", confidence: null, provenance: [] };
const check = (codes: readonly string[]) => ({ closures: UNKNOWN, access: UNKNOWN, notices: codes.map((code, index) => ({ code, message: `Road ${index}`, mile: 5 })) });
const fetcher = vi.fn<typeof fetch>();
const reply = (body: unknown, status = 200) => fetcher.mockImplementation(async () => new Response(JSON.stringify(body), { status }));

function Start({ line = LINE }: { readonly line?: readonly Coordinate[] }) {
  const gate = useRoadGate(line, () => ({}) as RideIntent);
  return <><button onClick={() => void gate.ask().then(answers)}>Start</button>{gate.question === null ? null : <RoadGate question={gate.question} around={gate.around} />}</>;
}
const press = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole("button", { name, hidden: true })); }); };

beforeEach(() => { forgetRoads(); answers.mockReset(); fetcher.mockReset(); vi.stubGlobal("fetch", fetcher); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Start on a ready-made ride", () => {
  it("goes straight through when nothing is in the way, asking once", async () => {
    reply(check(["road-work-on-route"]));
    render(<Start />);
    await press("Start");
    await waitFor(() => expect(answers).toHaveBeenCalledWith(true));
    expect(screen.queryByTestId("road-gate")).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("goes through where this server checks no roads: the page already says so", async () => {
    reply(null);
    render(<Start />);
    await press("Start");
    await waitFor(() => expect(answers).toHaveBeenCalledWith(true));
  });

  it("stops at a closure or a ban until the rider has read it", async () => {
    reply(check(["road-closure-reported", "access-prohibited"]));
    render(<Start />);
    await press("Start");
    expect(await screen.findByTestId("road-gate")).toHaveTextContent("Mile 5: Road 0Mile 5: Road 1");
    expect(answers).not.toHaveBeenCalled();
    expect(await screen.findByTestId("road-gate-none")).toBeInTheDocument();
    await press("Not now");
    await waitFor(() => expect(answers).toHaveBeenLastCalledWith(false));
    // The rider's own "anyway" is remembered for this line, and only for it.
    await press("Start");
    await screen.findByTestId("road-gate");
    await press("Start anyway");
    await waitFor(() => expect(answers).toHaveBeenLastCalledWith(true));
    await press("Start");
    await waitFor(() => expect(answers).toHaveBeenCalledTimes(3));
    expect(screen.queryByTestId("road-gate")).toBeNull();
    cleanup();
    render(<Start line={OTHER} />);
    await press("Start");
    expect(await screen.findByTestId("road-gate")).toBeInTheDocument();
  });

  it("never rides on silence: a held or failed check asks the rider, and can be asked again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fetcher.mockImplementation(() => new Promise<Response>(() => undefined));
    render(<Start />);
    await press("Start");
    expect(answers).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    expect(screen.getByTestId("road-gate")).toHaveTextContent("Roads not checked");
    expect(answers).not.toHaveBeenCalled();
    cleanup();
    forgetRoads();
    reply({}, 500);
    render(<Start />);
    await press("Start");
    expect(await screen.findByTestId("road-gate")).toHaveTextContent("Roads not checked");
    reply(check([]));
    await press("Check again");
    await waitFor(() => expect(answers).toHaveBeenLastCalledWith(true));
  });
});

it("with no signal it says why nobody was asked, and does not send the rider to ask again first", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  fetcher.mockRejectedValue(new TypeError("Failed to fetch"));
  render(<Start />);
  await press("Start");
  const gate = await screen.findByTestId("road-gate");
  expect(gate).toHaveTextContent("Roads not checked");
  expect(gate).toHaveTextContent("No signal, so nobody could be asked about closures");
  expect(answers).not.toHaveBeenCalled();
  expect([...gate.querySelectorAll("button")].map(({ textContent }) => textContent)).toEqual(["Start anyway", "Check again", "Not now"]);
  await press("Start anyway");
  await waitFor(() => expect(answers).toHaveBeenLastCalledWith(true));
  vi.restoreAllMocks();
});

it("says what a way around costs", () => {
  const cost = (addedMeters: number, addedSeconds: number) => aroundCost({ addedMeters, addedSeconds } as WayAround);
  expect(cost(2_900, 200)).toBe("adds 1.8 mi, 3 min");
  expect(cost(-1_500, -100)).toBe("0.9 mi shorter");
  expect(cost(-150, -5)).toBe("about the same length");
});
