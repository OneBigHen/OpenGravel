import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { toLocalField } from "@/application/planner/leave-time";
import { LeavePicker } from "@/ui/next/LeavePicker";

afterEach(cleanup);

describe("the leave picker", () => {
  it("refuses a time already gone out loud, and plans nothing for it (#516)", () => {
    const onChange = vi.fn();
    render(<LeavePicker name="leave" legend="Leave" leaveAt={null} onChange={onChange} />);
    fireEvent.click(screen.getByRole("radio", { name: /Later/ }));
    onChange.mockClear();

    const fiveDaysAgo = toLocalField(new Date(Date.now() - 5 * 86_400_000).toISOString());
    fireEvent.change(screen.getByTestId("leave-time"), { target: { value: fiveDaysAgo } });
    expect(screen.getByTestId("leave-past")).toHaveTextContent("Pick a time after now.");
    expect(screen.getByTestId("leave-time")).toHaveAttribute("aria-invalid", "true");
    expect(onChange).not.toHaveBeenCalled();

    const tomorrow = toLocalField(new Date(Date.now() + 86_400_000).toISOString());
    fireEvent.change(screen.getByTestId("leave-time"), { target: { value: tomorrow } });
    expect(screen.queryByTestId("leave-past")).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
