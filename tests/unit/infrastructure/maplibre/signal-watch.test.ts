// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSignalWatch, LINK_CHECK_MS, OFFLINE_TILE_FAILURE_LIMIT, TILE_STALL_MS } from "@/infrastructure/map/maplibre/signal-watch";

const TICK = 2_500;

function phone(options: { readonly kept?: boolean } = {}) {
  const state = { own: false, link: true, hosted: true };
  const drawOwnMap = vi.fn(() => { if (options.kept !== false) state.own = true; });
  const drawHostedMap = vi.fn(async () => { if (state.hosted) state.own = false; return state.hosted; });
  const mendHostedMap = vi.fn();
  const linkAnswers = vi.fn(async () => state.link);
  const watch = createSignalWatch({ drawingOwnMap: () => state.own, drawOwnMap, drawHostedMap, linkAnswers, mendHostedMap });
  return { state, watch, drawOwnMap, drawHostedMap, linkAnswers, mendHostedMap };
}
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("which map to draw when the signal comes and goes", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("draws the phone's own map after tiles keep failing, not after one bad tile", async () => {
    const { watch, drawOwnMap } = phone();
    for (let failed = 1; failed < OFFLINE_TILE_FAILURE_LIMIT; failed += 1) watch.tileFailed();
    watch.tileArrived();
    watch.tileFailed();
    expect(drawOwnMap).not.toHaveBeenCalled();
    // The map settles between failures while riding: that is not a tile arriving.
    watch.settled(); watch.tileFailed(); watch.settled(); watch.tileFailed();
    expect(drawOwnMap).toHaveBeenCalledTimes(1);
    watch.dispose();
  });

  it("does not wait a minute for a tile that never comes on one bar", async () => {
    const { watch, drawOwnMap } = phone();
    watch.tileAsked();
    await wait(TILE_STALL_MS - TICK);
    expect(drawOwnMap).not.toHaveBeenCalled();
    await wait(2 * TICK);
    expect(drawOwnMap).toHaveBeenCalledTimes(1);
    watch.dispose();
  });

  it("leaves a slow map that still draws alone, and one nobody is looking at", async () => {
    const { watch, drawOwnMap } = phone();
    for (let tile = 0; tile < 6; tile += 1) { watch.tileAsked(); await wait(TILE_STALL_MS - TICK); watch.tileArrived(); }
    watch.tileAsked();
    watch.settled();
    await wait(TILE_STALL_MS * 3);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    watch.tileAsked();
    await wait(TILE_STALL_MS * 3);
    expect(drawOwnMap).not.toHaveBeenCalled();
    watch.dispose();
  });

  it("brings the full map back once the link answers twice in a row", async () => {
    const { state, watch, drawHostedMap, linkAnswers } = phone();
    state.link = false;
    state.own = true;
    await wait(6 * LINK_CHECK_MS);
    expect(linkAnswers.mock.calls.length).toBeGreaterThan(2);
    expect(drawHostedMap).not.toHaveBeenCalled();
    state.link = true;
    const asked = linkAnswers.mock.calls.length;
    while (linkAnswers.mock.calls.length === asked) await wait(TICK);
    expect(drawHostedMap).not.toHaveBeenCalled();
    await wait(LINK_CHECK_MS + TICK);
    expect(drawHostedMap).toHaveBeenCalledTimes(1);
    expect(state.own).toBe(false);
    watch.dispose();
  });

  it("asks nothing while the phone says it has no network, and keeps its own map when the full one cannot be had", async () => {
    const { state, watch, drawHostedMap, linkAnswers } = phone();
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    state.own = true;
    await wait(6 * LINK_CHECK_MS);
    expect(linkAnswers).not.toHaveBeenCalled();
    onLine.mockReturnValue(true);
    state.hosted = false;
    await wait(4 * LINK_CHECK_MS);
    expect(drawHostedMap).toHaveBeenCalled();
    expect(state.own).toBe(true);
    watch.dispose();
  });

  it("does not flicker between the two at the edge of coverage: each quick loss doubles the wait", async () => {
    const { state, watch, drawHostedMap } = phone();
    const waits: number[] = [];
    for (let loss = 0; loss < 4; loss += 1) {
      state.own = true;
      const from = Date.now();
      while (state.own) await wait(TICK);
      waits.push(Date.now() - from);
    }
    expect(drawHostedMap).toHaveBeenCalledTimes(4);
    for (let loss = 1; loss < waits.length; loss += 1) expect(waits[loss]!).toBeGreaterThan(waits[loss - 1]! * 1.5);
    watch.dispose();
  });

  it("asks again only for the tiles that failed, a little later, and gives up on one that is broken", async () => {
    const { watch, mendHostedMap } = phone({ kept: false });
    const tile = (x: number) => ({ source: "composite", z: 12, x, y: 7 });
    watch.tileFailed(tile(1));
    watch.tileFailed(tile(2));
    expect(mendHostedMap).not.toHaveBeenCalled();
    watch.tileArrived(tile(3));
    expect(mendHostedMap.mock.calls).toEqual([[[tile(1), tile(2)]]]);
    // One comes this time. The other fails for ever, among many that arrive.
    watch.tileArrived(tile(1));
    for (let round = 0; round < 40; round += 1) {
      watch.tileFailed(tile(2));
      watch.tileArrived(tile(4 + round));
      await wait(5_000);
    }
    expect(mendHostedMap.mock.calls.slice(1)).toEqual([[[tile(2)]]]);
    watch.dispose();
  });

  it("goes back to its own map when the full one is drawn again and not one tile of it comes", async () => {
    const { state, watch, drawOwnMap } = phone();
    state.own = true;
    while (state.own) await wait(TICK);
    await wait(TILE_STALL_MS + TICK);
    expect(drawOwnMap).toHaveBeenCalledTimes(1);
    expect(state.own).toBe(true);
    watch.dispose();
  });

  it("does not wait for three tiles when the whole source is gone", () => {
    const { watch, drawOwnMap } = phone();
    watch.sourceFailed();
    expect(drawOwnMap).toHaveBeenCalledTimes(1);
    watch.dispose();
  });
});
