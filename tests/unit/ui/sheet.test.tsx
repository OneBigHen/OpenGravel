import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sheet } from "@/ui/sheet/Sheet";

afterEach(cleanup);
const props = { label: "Place", detent: "half" as const, onToggle: vi.fn(), onStep: vi.fn() };
describe("Sheet", () => {
  it("exposes all three controlled detents and a 48px handle", () => {
    const view = render(<Sheet {...props}>Details</Sheet>);
    for (const detent of ["peek", "half", "full"] as const) {
      view.rerender(<Sheet {...props} detent={detent}>Details</Sheet>);
      expect(screen.getByRole("dialog")).toHaveAttribute("data-detent", detent);
      expect(screen.getByTestId("sheet-handle")).toHaveAttribute("aria-expanded", String(detent !== "peek"));
    }
    fireEvent.click(screen.getByTestId("sheet-handle"));
    expect(props.onToggle).toHaveBeenCalled();
  });
  it("steps with arrows and Escape, ignores Escape outside the sheet", () => {
    const onStep = vi.fn();
    render(<Sheet {...props} onStep={onStep}><button>Action</button></Sheet>);
    const handle = screen.getByTestId("sheet-handle");
    fireEvent.keyDown(handle, { key: "ArrowUp" });
    fireEvent.keyDown(handle, { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByRole("button", { name: "Action" }), { key: "Escape" });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onStep.mock.calls).toEqual([["up"], ["down"], ["down"]]);
  });
  it("focuses on entry, restores invoker and dismisses with Escape when supplied", () => {
    const invoker = document.createElement("button"); document.body.append(invoker); invoker.focus();
    const onDismiss = vi.fn();
    const view = render(<Sheet {...props} focusKey="place" onDismiss={onDismiss}><h2 tabIndex={-1} data-sheet-focus>Details</h2></Sheet>);
    expect(screen.getByRole("heading")).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("heading"), { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledOnce();
    view.unmount(); expect(invoker).toHaveFocus(); invoker.remove();
  });
  it("returns focus to the handle before collapsing hidden content", () => {
    const view = render(<Sheet {...props}><button>Action</button></Sheet>);
    screen.getByRole("button", { name: "Action" }).focus();
    view.rerender(<Sheet {...props} detent="peek"><button>Action</button></Sheet>);
    expect(screen.getByTestId("sheet-handle")).toHaveFocus();
  });
  it("swipes one detent, swallows the release click, and cancels cleanly", () => {
    const onStep = vi.fn(), onToggle = vi.fn();
    render(<Sheet {...props} onStep={onStep} onToggle={onToggle}>Details</Sheet>);
    const handle = screen.getByTestId("sheet-handle");
    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 300, pointerType: "touch" });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 220 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 220 });
    fireEvent.click(handle);
    expect(onStep).toHaveBeenCalledWith("up"); expect(onToggle).not.toHaveBeenCalled();
    fireEvent.pointerDown(handle, { pointerId: 2, clientY: 300, pointerType: "touch" });
    fireEvent.pointerCancel(handle, { pointerId: 2 });
    fireEvent.pointerUp(handle, { pointerId: 2, clientY: 400 });
    expect(onStep).toHaveBeenCalledOnce();
  });

  it("leaves Escape to a dialog opened from it, so one press is one step back", () => {
    const onStep = vi.fn();
    render(<Sheet {...props} onStep={onStep}><button>Action</button><section role="dialog" aria-modal="true" aria-label="Share"><button>Close</button></section></Sheet>);
    fireEvent.keyDown(screen.getByRole("button", { name: "Close" }), { key: "Escape" });
    expect(onStep).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("button", { name: "Action" }), { key: "Escape" });
    expect(onStep).toHaveBeenCalledWith("down");
  });

  describe("a finger on the details", () => {
    const at = (y: number) => ({ clientX: 100, clientY: y });
    const swipe = (target: Element, ...ys: readonly number[]): void => {
      fireEvent.touchStart(target, { touches: [at(ys[0]!)] });
      for (const y of ys.slice(1)) fireEvent.touchMove(target, { touches: [at(y)], cancelable: true });
      fireEvent.touchEnd(target, { touches: [], changedTouches: [at(ys.at(-1)!)] });
    };
    const open = (detent: "half" | "full") => {
      const onStep = vi.fn(), onTap = vi.fn();
      const view = render(<Sheet {...props} detent={detent} onStep={onStep}><button onClick={onTap}>Rain possible</button></Sheet>);
      return { onStep, onTap, view, row: screen.getByText("Rain possible"), body: screen.getByTestId("sheet-scroll") };
    };

    it("full: a pull down from the top brings the sheet down, and presses nothing", () => {
      const { onStep, onTap, row } = open("full");
      swipe(row, 300, 304, 340, 400);
      expect(onStep.mock.calls).toEqual([["down"]]);
      expect(onTap).not.toHaveBeenCalled();
    });

    it("full: scrolled details scroll back first, and a swipe up always scrolls", () => {
      const { onStep, row, body } = open("full");
      swipe(row, 400, 390, 300);
      body.scrollTop = 80;
      swipe(row, 300, 304, 400);
      expect(onStep).not.toHaveBeenCalled();
    });

    it("full: a grip that drags by itself keeps the finger", () => {
      const { onStep, row } = open("full");
      row.style.touchAction = "none";
      swipe(row, 300, 304, 400);
      expect(onStep).not.toHaveBeenCalled();
    });

    it("a tap that slips a few pixels is still a tap", () => {
      const full = open("full");
      swipe(full.row, 300, 302, 306);
      expect(full.onTap).toHaveBeenCalledOnce();
      expect(full.onStep).not.toHaveBeenCalled();
      cleanup();
      const half = open("half");
      fireEvent.pointerDown(half.row, { pointerId: 1, clientX: 100, clientY: 300, pointerType: "touch" });
      fireEvent.pointerMove(half.row, { pointerId: 1, clientX: 100, clientY: 309 });
      fireEvent.pointerUp(half.row, { pointerId: 1, clientX: 100, clientY: 309 });
      fireEvent.click(half.row);
      expect(half.onTap).toHaveBeenCalledOnce();
      expect(half.onStep).not.toHaveBeenCalled();
    });

    it("below full the details start from their top again", () => {
      const { view, body } = open("full");
      body.scrollTop = 240;
      view.rerender(<Sheet {...props} detent="half"><button>Rain possible</button></Sheet>);
      expect(body.scrollTop).toBe(0);
    });
  });
});
