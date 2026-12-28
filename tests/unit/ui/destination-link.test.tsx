import { act, cleanup, renderHook } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseDestinationLink, type DestinationLink } from "@/application/planner/destination-link";
import { useDestinationLink, useIncomingDestination } from "@/ui/next/useDestinationLink";

afterEach(cleanup);

describe("parseDestinationLink", () => {
  it("reads the place from the link", () => {
    expect(parseDestinationLink("?to=40.31000,-75.13000&name=Farmers%20Market"))
      .toEqual({ coordinate: { lat: 40.31, lon: -75.13 }, name: "Farmers Market" });
    expect(parseDestinationLink("?to=40.31,-75.13")?.name).toBe("Shared place");
  });
  it("cuts the name at 80 characters and keeps markup as plain text", () => {
    expect(parseDestinationLink(`?to=40,-75&name=${"a".repeat(200)}`)?.name).toHaveLength(80);
    expect(parseDestinationLink("?to=40,-75&name=%3Cimg%20src%3Dx%3E%E2%80%AE")?.name).toBe("<img src=x>");
  });
  it.each(["", "?to=", "?to=91,-75", "?to=40,-181", "?to=40", "?to=a,b", "?to=40,-75,3", "?to=1e1,5", "?name=x"])("ignores %j", (search) => {
    expect(parseDestinationLink(search)).toBeNull();
  });
});

describe("arriving by a link", () => {
  beforeEach(() => window.history.replaceState(null, "", "/?to=40.31,-75.13&name=Market&edit"));

  async function open({ hasPlan = false, riding = false, settled = true, reading = false } = {}) {
    const go = vi.fn(async (_link: DestinationLink) => undefined);
    const view = renderHook(() => {
      const [incoming, setIncoming] = useIncomingDestination();
      const [ridingNow] = useState(() => async () => riding);
      return { incoming, ...useDestinationLink({ incoming, setIncoming, settled, restoring: () => reading, hasPlan: () => hasPlan, riding: ridingNow, go }) };
    });
    await act(async () => undefined);
    return { view, go };
  }

  it("goes to the place when there is nothing to replace, and tidies the address", async () => {
    const { view, go } = await open();
    expect(go).toHaveBeenCalledExactlyOnceWith({ coordinate: { lat: 40.31, lon: -75.13 }, name: "Market" });
    expect(view.result.current.offer).toBeNull();
    expect(view.result.current.incoming).toBeNull();
    expect(window.location.search).toBe("?edit=");
  });

  it.each([["a plan", { hasPlan: true }], ["a ride open", { riding: true }]])("does not replace %s: it only offers", async (_label, state) => {
    const { view, go } = await open(state);
    expect(go).not.toHaveBeenCalled();
    expect(view.result.current.offer?.name).toBe("Market");
    await act(async () => view.result.current.accept());
    expect(go).toHaveBeenCalledOnce();
    expect(view.result.current.offer).toBeNull();
  });

  it("waits until the last ride has been read back", async () => {
    expect((await open({ settled: false })).go).not.toHaveBeenCalled();
    window.history.replaceState(null, "", "/?to=40.31,-75.13");
    // The first render of a page says settled while the store is still reading.
    expect((await open({ reading: true })).go).not.toHaveBeenCalled();
  });
});
