import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loopAskFor } from "@/application/planner/home-by";
import { AskPanel, type RideAsk } from "@/ui/next/AskPanel";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const ask: RideAsk = { minutes: 180, taste: "curvy", leaveAt: null, homeBy: null };
const open = (onAsk = vi.fn()) => {
  render(<AskPanel ask={ask} sunsetFor={() => null} onAsk={onAsk} onDraw={() => undefined} onFreeRide={undefined} onClose={() => undefined} />);
  return onAsk;
};
const say = (value: string): void => { fireEvent.change(screen.getByTestId("next-say"), { target: { value } }); };

describe("the ride question, in the rider's own words (#534)", () => {
  it("asks for the same ride as the same choices tapped", () => {
    const said = open();
    say("two hours, some gravel");
    expect(screen.getByRole("radio", { name: /2 h/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Some gravel/ })).toBeChecked();
    expect(screen.getByTestId("next-say-heard")).toHaveTextContent("2 h · Some gravel");
    fireEvent.click(screen.getByTestId("next-ask-go"));
    cleanup();
    const tapped = open();
    fireEvent.click(screen.getByRole("radio", { name: /2 h/ }));
    fireEvent.click(screen.getByRole("radio", { name: /Some gravel/ }));
    fireEvent.click(screen.getByTestId("next-ask-go"));
    expect(said.mock.calls[0]![0]).toEqual(tapped.mock.calls[0]![0]);
  });

  it("keeps the stop for later, and forgets what was taken back", () => {
    const onAsk = open();
    say("one hour, stop for coffee");
    expect(screen.getByTestId("next-say-heard")).toHaveTextContent("Coffee stop, you pick where");
    say("one hour");
    expect(screen.getByTestId("next-say-heard")).not.toHaveTextContent("Coffee");
    say("");
    expect(screen.queryByTestId("next-say-heard")).toBeNull();
    fireEvent.click(screen.getByTestId("next-ask-go"));
    expect(onAsk.mock.calls[0]![0]).toMatchObject(ask);
  });

  it("two hours, back by a time, is two hours and not all the time that is left", () => {
    const onAsk = open();
    say("two hours, some gravel, leave tomorrow at 9, back by 5 pm");
    expect(screen.getByTestId("next-say-heard")).toHaveTextContent("2 h · Back by 5 PM · Some gravel · Leave Tomorrow 9 AM");
    expect(screen.getByTestId("next-back-by-left")).toHaveTextContent("Up to 2 h 18 min of riding");
    fireEvent.click(screen.getByTestId("next-ask-go"));
    const { homeBy, leaveAt } = onAsk.mock.calls[0]![0] as RideAsk;
    expect(loopAskFor(homeBy!, Date.parse(leaveAt!))).toEqual({ minutes: 120, toleranceMinutes: 18 });
    // With less time left than that, the time to be back still wins.
    expect(loopAskFor(homeBy!, Date.parse(homeBy!.at) - 100 * 60_000)!.minutes).toBeLessThan(90);
  });

  it("changes the ride there is: shorter, less gravel, and back again", () => {
    render(<AskPanel ask={{ ...ask, taste: "dirt" }} changing sunsetFor={() => null} onAsk={vi.fn()} onDraw={() => undefined} onFreeRide={undefined} onClose={() => undefined} />);
    say("shorter, less gravel");
    expect(screen.getByRole("radio", { name: /2 h/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Some gravel/ })).toBeChecked();
    say("longer");
    expect(screen.getByRole("radio", { name: /5 h/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Most dirt/ })).toBeChecked();
  });

  it("a place to go is searched for by its name, with its roads and its stops", () => {
    const onAsk = open();
    say("take me to Hawk Mountain, the curvy way, lunch in Kempton, no tolls");
    expect(screen.getByTestId("next-say-heard")).toHaveTextContent("To Hawk Mountain, you pick which · Twisty pavement · Food stop in Kempton, you pick where · No toll roads");
    expect(screen.getByTestId("next-ask-go")).toHaveTextContent("Find Hawk Mountain");
    fireEvent.click(screen.getByTestId("next-ask-go"));
    expect(onAsk.mock.calls[0]![0]).toMatchObject({ to: { name: "Hawk Mountain", taste: "curvy" }, noTolls: true, stops: [{ words: "food in Kempton" }] });
  });

  it("said of the ride there is, only what was said changes", () => {
    const onAsk = vi.fn();
    render(<AskPanel ask={ask} changing trip="Jim Thorpe" sunsetFor={() => null} onAsk={onAsk} onDraw={() => undefined} onFreeRide={undefined} onClose={() => undefined} />);
    say("skip the coffee");
    expect(screen.getByTestId("next-say-heard")).toHaveTextContent(/^This ride · Without the coffee stop$/);
    expect(screen.getByTestId("next-ask-go")).toHaveTextContent("Change the ride");
    say("more gravel");
    expect(screen.getByTestId("next-say-heard")).toHaveTextContent(/^Still to Jim Thorpe · Most dirt$/);
    fireEvent.click(screen.getByTestId("next-ask-go"));
    expect(onAsk.mock.calls[0]![0]).toMatchObject({ sameTrip: "dirt" });
    say("two hours, more gravel");
    expect(screen.getByTestId("next-say-heard")).toHaveTextContent(/^2 h · Most dirt$/);
  });

  it("a choice tapped after the words wins", () => {
    const onAsk = open();
    say("two hours of dirt roads");
    fireEvent.click(screen.getByRole("radio", { name: /Some gravel/ }));
    fireEvent.click(screen.getByTestId("next-ask-go"));
    expect(onAsk.mock.calls[0]![0]).toMatchObject({ minutes: 120, taste: "mixed" });
  });

  const reading = (read?: (words: string) => Promise<string | null>) => {
    vi.useFakeTimers();
    const onAsk = vi.fn();
    render(<AskPanel ask={ask} words={read === undefined ? undefined : { read }} sunsetFor={() => null} onAsk={onAsk} onDraw={() => undefined} onFreeRide={undefined} onClose={() => undefined} />);
    return onAsk;
  };
  const pause = (ms = 900) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  it("words nobody understands are not shown as understood", async () => {
    reading();
    say("something for my dad");
    expect(screen.queryByTestId("next-say-heard")).toBeNull();
    await pause();
    expect(screen.getByTestId("next-say-heard")).toHaveTextContent("Didn't catch that");
    say("something for my dad, two hours");
    expect(screen.getByTestId("next-say-heard")).toHaveTextContent("2 h · Twisty pavement");
  });

  it("the phone's own model reads what the rules can't, once the typing stops, and nothing else", async () => {
    const read = vi.fn(async () => "60 minutes, mostly dirt");
    const onAsk = reading(read);
    say("two hours, some gravel");
    await pause(5_000);
    expect(read).not.toHaveBeenCalled();
    say("a quick muddy");
    await pause(500);
    say("a quick muddy blast");
    await pause();
    expect(read.mock.calls).toEqual([["a quick muddy blast"]]);
    expect(screen.getByTestId("next-say-heard")).toHaveTextContent("1 h · Most dirt");
    expect(screen.getByRole("radio", { name: /1 h/ })).toBeChecked();
    fireEvent.click(screen.getByTestId("next-ask-go"));
    expect(onAsk.mock.calls[0]![0]).toMatchObject({ minutes: 60, taste: "dirt" });
  });

  it("a choice tapped while the words are being read stays", async () => {
    let answer: (words: string | null) => void = () => undefined;
    const onAsk = reading(() => new Promise((done) => { answer = done; }));
    say("a quick muddy blast");
    await pause();
    expect(screen.getByTestId("next-say-heard")).toHaveTextContent("Working that out");
    fireEvent.click(screen.getByRole("radio", { name: /2 h/ }));
    await act(async () => { answer("60 minutes, mostly dirt"); });
    fireEvent.click(screen.getByTestId("next-ask-go"));
    expect(onAsk.mock.calls[0]![0]).toMatchObject({ minutes: 120, taste: "curvy" });
  });
});
