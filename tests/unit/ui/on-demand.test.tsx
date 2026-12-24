// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { lazy, Suspense, type ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { onDemand } from "@/ui/on-demand";

interface ClimbsProps { readonly feet: number }
const Climbs = ({ feet }: ClimbsProps) => <p>Climbs {feet} ft</p>;

/** What `next/dynamic` does with a loader in the browser. */
function show(load: () => Promise<ComponentType<ClimbsProps>>, missing: string | null) {
  const fetchPart = onDemand(load, missing);
  const Part = lazy(async () => ({ default: await fetchPart() }));
  return render(<Suspense fallback="Loading"><p>The ride</p><Part feet={420} /></Suspense>);
}

/** No signal until `signal.on`. */
function flaky() {
  const signal = { on: false };
  const load = vi.fn(async (): Promise<ComponentType<ClimbsProps>> => {
    if (!signal.on) throw new Error("Failed to load chunk");
    return Climbs;
  });
  return { signal, load };
}

afterEach(cleanup);

describe("onDemand", () => {
  it("shows the part when it arrives", async () => {
    show(async () => Climbs, "Climbs need a signal.");
    expect(await screen.findByText("Climbs 420 ft")).toBeTruthy();
  });

  it("keeps the page and says what is missing when the part cannot be fetched", async () => {
    show(flaky().load, "Climbs need a signal.");
    expect((await screen.findByRole("status")).textContent).toContain("Climbs need a signal.");
    expect(screen.getByText("The ride")).toBeTruthy();
  });

  it("fills in by itself when the signal is back", async () => {
    const { signal, load } = flaky();
    show(load, "Climbs need a signal.");
    await screen.findByRole("status");
    signal.on = true;
    act(() => { window.dispatchEvent(new Event("online")); });
    expect(await screen.findByText("Climbs 420 ft")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("asks again on a tap", async () => {
    const { signal, load } = flaky();
    show(load, "Climbs need a signal.");
    const again = await screen.findByRole("button", { name: "Try again" });
    signal.on = true;
    fireEvent.click(again);
    expect(await screen.findByText("Climbs 420 ft")).toBeTruthy();
  });

  it("stays silent for a part nobody misses", async () => {
    show(flaky().load, null);
    await screen.findByText("The ride");
    expect(screen.queryByRole("status")).toBeNull();
  });
});
