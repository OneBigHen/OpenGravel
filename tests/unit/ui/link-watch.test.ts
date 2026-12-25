import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { watchLink } from "@/ui/ride/link-watch";

describe("whether anything gets through", () => {
  let online = true;
  let answers = true;
  let stop: () => void = () => undefined;
  const ask = vi.fn(async () => { if (!answers) throw new Error("no answer"); });
  const said: boolean[] = [];
  const start = (): void => { stop = watchLink({ ask, saysOffline: () => !online, onChange: (noSignal) => { if (said.at(-1) !== noSignal) said.push(noSignal); } }); };

  beforeEach(() => { vi.useFakeTimers(); online = true; answers = true; said.length = 0; ask.mockClear(); });
  afterEach(() => { stop(); vi.useRealTimers(); });

  it("finds a bar that carries nothing within a minute, and the way back", async () => {
    start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(said).toEqual([false]);
    answers = false;
    await vi.advanceTimersByTimeAsync(50_000);
    expect(said).toEqual([false, true]);
    answers = true;
    await vi.advanceTimersByTimeAsync(6_000);
    expect(said).toEqual([false, true, false]);
  });

  it("does not call one lost question no signal", async () => {
    ask.mockRejectedValueOnce(new Error("a bend in the road"));
    start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(said).toEqual([false]);
  });

  it("takes the phone's word at once when it says there is no network", async () => {
    start();
    online = false;
    window.dispatchEvent(new Event("offline"));
    expect(said).toEqual([false, true]);
    await vi.advanceTimersByTimeAsync(60_000);
    // Nothing is asked of a network that is not there.
    expect(ask).not.toHaveBeenCalled();
    online = true;
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(1);
    expect(said).toEqual([false, true, false]);
  });

  it("does not take back No signal because the bar came back, only because an answer did", async () => {
    answers = false;
    start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(said).toEqual([false, true]);
    for (let times = 0; times < 4; times += 1) {
      online = false;
      window.dispatchEvent(new Event("offline"));
      await vi.advanceTimersByTimeAsync(1_000);
      online = true;
      window.dispatchEvent(new Event("online"));
      await vi.advanceTimersByTimeAsync(9_000);
    }
    expect(said).toEqual([false, true]);
  });

  it("asks nothing while nobody looks, and at once when somebody does again", async () => {
    let shown: DocumentVisibilityState = "visible";
    const seen = vi.spyOn(document, "visibilityState", "get").mockImplementation(() => shown);
    const turnTo = (state: DocumentVisibilityState): void => { shown = state; document.dispatchEvent(new Event("visibilitychange")); };
    answers = false;
    start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(said).toEqual([false, true]);
    turnTo("hidden");
    const asked = ask.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(ask).toHaveBeenCalledTimes(asked);
    // The signal came back while the phone was in a pocket.
    answers = true;
    turnTo("visible");
    await vi.advanceTimersByTimeAsync(1);
    expect(said).toEqual([false, true, false]);
    seen.mockRestore();
  });

  it("asks seldom while it works, and never once stopped", async () => {
    start();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(ask.mock.calls.length).toBeLessThanOrEqual(11);
    stop();
    const asked = ask.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(ask).toHaveBeenCalledTimes(asked);
  });

  it("does not take an answer from before the phone lost its network", async () => {
    let answer: () => void = () => undefined;
    ask.mockImplementationOnce(() => new Promise<void>((resolve) => { answer = resolve; }));
    start();
    await vi.advanceTimersByTimeAsync(6_000);
    online = false;
    window.dispatchEvent(new Event("offline"));
    answer();
    await vi.advanceTimersByTimeAsync(1);
    expect(said.at(-1)).toBe(true);
  });
});
