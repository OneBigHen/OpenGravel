import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AskPanel, type RideAsk } from "@/ui/next/AskPanel";

afterEach(cleanup);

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

  it("a choice tapped after the words wins", () => {
    const onAsk = open();
    say("two hours of dirt roads");
    fireEvent.click(screen.getByRole("radio", { name: /Some gravel/ }));
    fireEvent.click(screen.getByTestId("next-ask-go"));
    expect(onAsk.mock.calls[0]![0]).toMatchObject({ minutes: 120, taste: "mixed" });
  });
});
