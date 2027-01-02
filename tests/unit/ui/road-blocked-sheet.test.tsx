import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { RoadBlockedOverlay, type RoadBlockedState } from "@/ui/ride/RoadBlocked";

const state = (sheetOpen: boolean, cancel = vi.fn()): RoadBlockedState =>
  ({ canReport: true, sheetOpen, marked: null, open: vi.fn(), cancel, choose: vi.fn(), undo: vi.fn() });

describe("What stopped you?", () => {
  it("takes the focus when it opens, and Escape cancels it", () => {
    const cancel = vi.fn();
    const { rerender } = render(<RoadBlockedOverlay state={state(false, cancel)} />);
    expect(screen.queryByTestId("road-blocked-sheet")).toBeNull();
    rerender(<RoadBlockedOverlay state={state(true, cancel)} />);
    expect(screen.getByTestId("road-blocked-gate")).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(cancel).toHaveBeenCalledOnce();
  });
});
