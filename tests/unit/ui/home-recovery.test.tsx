import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { LeavePicker } from "@/ui/next/LeavePicker";
import { ConditionsPill } from "@/ui/place/ConditionsPill";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("shows Now again after a past departure", () => {
  function Picker() {
    const [at, setAt] = useState<string | null>(null);
    return <LeavePicker name="test" legend="Leave" leaveAt={at} onChange={setAt} />;
  }
  render(<Picker />);
  fireEvent.click(screen.getByText("Later"));
  fireEvent.change(screen.getByLabelText("Leave at"), { target: { value: "2000-01-01T12:30" } });
  expect(screen.getByRole("radio", { name: "Now" })).toBeChecked();
  expect(screen.queryByLabelText("Leave at")).toBeNull();
});

it("keeps a forecast through failure and pauses refresh while hidden", async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const forecast = [{ endTime: "2099-01-01T00:00:00Z", temperatureF: 55, shortForecast: "Clear" }];
  const fetcher = vi.fn().mockResolvedValue({ ok: false }).mockResolvedValueOnce({
    ok: true, json: async () => ({ snapshot: { forecast, alerts: [] } }),
  });
  vi.stubGlobal("fetch", fetcher);
  render(<ConditionsPill at={{ lat: 40, lon: -75 }} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId("conditions")).toHaveTextContent("55");
  visibility.mockReturnValue("hidden");
  fireEvent(document, new Event("visibilitychange"));
  await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: /Last known/ })).toHaveTextContent("Last");
  visibility.mockReturnValue("visible");
  fireEvent(document, new Event("visibilitychange"));
  expect(fetcher).toHaveBeenCalledTimes(3);
});
