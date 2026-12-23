import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isMapTap, useRideSheet } from "@/ui/next/useRideSheet";

const onRest = (): void => undefined;

function Sheet({ onTap }: { readonly onTap: () => void }) {
  const { sheetRef, headRef, bodyRef, level, setLevel, onPointerDown, justDragged } = useRideSheet(onRest);
  return (
    <section ref={sheetRef} data-testid="sheet" data-level={level} onClickCapture={(event) => { if (justDragged()) event.stopPropagation(); }}>
      <div ref={headRef} onPointerDown={onPointerDown}><button onClick={onTap}>Save</button></div>
      <div ref={bodyRef} data-testid="body"><button onClick={onTap}>Rain possible</button></div>
      <button onClick={() => setLevel("mid")}>mid</button><button onClick={() => setLevel("full")}>full</button>
    </section>
  );
}

const at = (x: number, y: number) => ({ clientX: x, clientY: y });
/** A finger on `target` that visits these heights and lifts at the last one. Returns whether any move was refused to the browser. */
function finger(target: Element, ...ys: readonly number[]): boolean {
  fireEvent.touchStart(target, { touches: [at(100, ys[0]!)] });
  let refused = false;
  for (const y of ys.slice(1)) if (!fireEvent.touchMove(target, { touches: [at(100, y)], cancelable: true })) refused = true;
  fireEvent.touchEnd(target, { touches: [], changedTouches: [at(100, ys.at(-1)!)] });
  return refused;
}

describe("a finger on the ride's details", () => {
  afterEach(cleanup);

  function open(level: "mid" | "full") {
    const onTap = vi.fn();
    render(<Sheet onTap={onTap} />);
    fireEvent.click(screen.getByText(level));
    return { onTap, row: screen.getByText("Rain possible"), body: screen.getByTestId("body"), sheet: screen.getByTestId("sheet") };
  }

  it.each(["mid", "full"] as const)("a tap that slips a few pixels is still a tap (%s)", (level) => {
    const { onTap, row, sheet } = open(level);
    finger(row, 600, 601, 603);
    expect(onTap).toHaveBeenCalledTimes(1);
    expect(sheet).toHaveAttribute("data-level", level);
  });

  it("full: a swipe up is the browser's to scroll, and presses nothing", () => {
    const { onTap, row } = open("full");
    expect(finger(row, 600, 590, 500, 400)).toBe(false);
    expect(onTap).not.toHaveBeenCalled();
  });

  it("full and scrolled: even a swipe down scrolls", () => {
    const { row, body } = open("full");
    body.scrollTop = 120;
    expect(finger(row, 300, 310, 400)).toBe(false);
  });

  it("a real pull moves the sheet and presses nothing", () => {
    const { onTap, row } = open("full");
    expect(finger(row, 300, 310, 420, 600)).toBe(true);
    expect(onTap).not.toHaveBeenCalled();
  });

  it("half open: a swipe up moves the sheet instead of scrolling it", () => {
    const { onTap, row } = open("mid");
    expect(finger(row, 600, 590, 400)).toBe(true);
    expect(onTap).not.toHaveBeenCalled();
  });

  it("the details start from their top whenever the sheet is not full", () => {
    const { body } = open("full");
    body.scrollTop = 200;
    fireEvent.click(screen.getByText("mid"));
    expect(body.scrollTop).toBe(0);
  });
});

it("a tap on the map is a tap on open map or on anything drawn there, never a pan", () => {
  const coordinate = { lon: -75, lat: 40 };
  expect(isMapTap({ type: "map-click", coordinate })).toBe(true);
  expect(isMapTap({ type: "overlap-click", candidates: [], coordinate })).toBe(true);
  expect(isMapTap({ type: "camera-changed" })).toBe(false);
});
