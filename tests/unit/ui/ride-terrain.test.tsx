import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { roomyIphone, useRideTerrain } from "@/ui/ride/ride-terrain";

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe("3D hills on the ride map", () => {
  it("starts on only on an iPhone with room for them, either way up", () => {
    expect(roomyIphone(440, 956, 3)).toBe(true);
    expect(roomyIphone(956, 440, 3)).toBe(true);
    expect(roomyIphone(393, 852, 3)).toBe(false);
    expect(roomyIphone(440, 956, 2)).toBe(false);
  });

  it("remembers the rider's choice", () => {
    const first = renderHook(() => useRideTerrain());
    expect(first.result.current[0]).toBe(false);
    act(() => first.result.current[1]());
    expect(first.result.current[0]).toBe(true);
    first.unmount();
    expect(renderHook(() => useRideTerrain()).result.current[0]).toBe(true);
  });

  it("comes back flat after the page was closed under the rider, and stays so", () => {
    window.localStorage.setItem("ogv.ride-3d.v1", "on");
    window.localStorage.setItem("ogv.ride-3d.open", String(Date.now() - 30_000));
    const { result, unmount } = renderHook(() => useRideTerrain());
    expect(result.current[0]).toBe(false);
    unmount();
    expect(renderHook(() => useRideTerrain()).result.current[0]).toBe(false);
  });
});
