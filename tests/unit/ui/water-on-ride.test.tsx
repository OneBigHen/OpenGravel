import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { WaterOnRide } from "@/ui/water/WaterOnRide";

const line = [{ lon: -77.5, lat: 41.5 }, { lon: -77.4, lat: 41.5 }];
const answers = (body: unknown, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => Response.json(body, { status })));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("tells the crossings and shows the first on the map", async () => {
  answers({ alongMeters: [2_000, 9_000], river: { name: "Pine Creek", level: "high", awayMeters: 3_000 }, riversRead: true });
  const onShowStretch = vi.fn();
  render(<WaterOnRide line={line} onShowStretch={onShowStretch} />);
  fireEvent.click(await screen.findByRole("button", { name: /2 water crossings on the map, at miles 1\.2 and 5\.6/ }));
  expect(onShowStretch).toHaveBeenCalledWith({ fromMeters: 1_600, toMeters: 2_400 });
  expect(screen.getByText(/Pine Creek, 1\.9 mi away, is high/)).toBeTruthy();
});

it.each([["none are mapped", { alongMeters: [], river: null, riversRead: false }, 200], ["the server fails", { error: {} }, 500], ["the answer is not one", { alongMeters: "3" }, 200]])("says nothing when %s", async (_, body, status) => {
  answers(body, status);
  const { container } = render(<WaterOnRide line={line} />);
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  await new Promise((done) => setTimeout(done, 20));
  expect(container.innerHTML).toBe("");
});
