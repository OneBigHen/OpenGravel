import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/map-style/[look]/route";

const call = (look: string) => GET(new Request("http://localhost/api/map-style/" + look), { params: Promise.resolve({ look }) });

describe("/api/map-style/day|night", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("serves the repainted style with a cache header", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ version: 8, sources: {}, layers: [{ id: "background", type: "background", paint: {} }] })));
    const res = await call("night");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("max-age=3600");
    const body = await res.json() as { layers: { paint: Record<string, string> }[] };
    expect(body.layers[0]!.paint["background-color"]).toBe("#0b100e");
  });

  it("says 502 when OpenFreeMap is down, so the app keeps its saved copy", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 503 })));
    expect((await call("day")).status).toBe(502);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 200 })));
    expect((await call("day")).status).toBe(502);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    expect((await call("day")).status).toBe(502);
  });

  it("refuses unknown looks without fetching anything", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect((await call("satellite")).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });
});
