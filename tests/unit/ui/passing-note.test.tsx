import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PASSING_MS, PassingNote } from "@/ui/next/PassingNote";

/** Owner, 2026-12-26: "i should be able to swipe or easily get rid of that and keep moving". */

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

function show(waiting = false) {
  const [onGone, onBack] = [vi.fn(), vi.fn()];
  const ui = (held: boolean) => <PassingNote data-testid="note" onGone={onGone} waiting={held}><button type="button" onClick={onBack}>Go back</button></PassingNote>;
  const { rerender } = render(ui(waiting));
  return { onGone, onBack, waitingFor: (held: boolean) => rerender(ui(held)) };
}
const drag = (x: number, y: number): void => {
  const back = screen.getByText("Go back");
  fireEvent.pointerDown(back, { clientX: 100, clientY: 100 });
  fireEvent.pointerMove(back, { clientX: 100 + x, clientY: 100 + y });
  fireEvent.pointerUp(back);
  fireEvent.click(back);
};

describe("the way back to the ride before", () => {
  it("goes by itself, but not while rides are still on their way", () => {
    const { onGone, waitingFor } = show(true);
    act(() => { vi.advanceTimersByTime(PASSING_MS * 3); });
    expect(onGone).not.toHaveBeenCalled();
    waitingFor(false);
    act(() => { vi.advanceTimersByTime(PASSING_MS); });
    expect(onGone).toHaveBeenCalledOnce();
  });

  it("goes with the X", () => {
    const { onGone } = show();
    fireEvent.click(screen.getByLabelText("Dismiss"));
    expect(onGone).toHaveBeenCalledOnce();
  });

  it.each([["left", -80, 0], ["right", 80, 5], ["up", 4, -60]])("goes with a swipe %s, which does not press it", (_way, x, y) => {
    const { onGone, onBack } = show();
    drag(x, y);
    expect(onGone).toHaveBeenCalledOnce();
    expect(onBack).not.toHaveBeenCalled();
  });

  it("stays for a short drag, and a shaky tap still presses it", () => {
    const { onGone, onBack } = show();
    drag(20, 0);
    expect([onGone.mock.calls.length, onBack.mock.calls.length]).toEqual([0, 0]);
    drag(3, 2);
    expect([onGone.mock.calls.length, onBack.mock.calls.length]).toEqual([0, 1]);
  });
});
