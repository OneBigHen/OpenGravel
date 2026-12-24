import { describe, expect, it } from "vitest";
import { boundedRouteProvider, MAX_LOOP_SEARCHES, MAX_ROUTING_SEARCHES } from "@/infrastructure/routing/concurrency";
import type { ProviderRouteRequest, RouteCandidateProvider } from "@/application/planner/route-provider";

const request: ProviderRouteRequest = {
  requestId: "queued", origin: { lon: -75, lat: 40 }, destination: { lon: -74.9, lat: 40.1 },
  stops: [], shaping: [], profile: "motorcycle_fastest", avoidPolygons: [],
  options: { includeAlternatives: false, avoidHighways: false, tollPolicy: "avoid", vehicle: "motorcycle" },
};
describe("boundedRouteProvider", () => {
  it("lets a whole A-to-B wave (five calls) run at once, eight searches server-wide", () => {
    expect(MAX_ROUTING_SEARCHES).toBe(8);
  });
  it("lets loops start beside single-route tours, and holds them back only for a quick first answer", async () => {
    const started: string[] = [];
    const finish = new Map<string, () => void>();
    const bounded = boundedRouteProvider({
      id: "queued", capabilities: () => ({ profiles: [], supportsAlternatives: true, supportsAvoidPolygons: true }),
      async candidates(value) {
        started.push(value.requestId);
        await new Promise<void>(resolve => finish.set(value.requestId, resolve));
        return { candidates: [] };
      },
    });
    const { signal } = new AbortController();
    const ask = (requestId: string, discovery?: ProviderRouteRequest["discovery"]) => bounded.candidates({ ...request, requestId, ...(discovery === undefined ? {} : { discovery }) }, signal);
    const hour = { targetMinutes: 60, toleranceMinutes: 9 };
    const running = [ask("quick", { ...hour, firstAnswer: true }), ask("tour0"), ask("tour1"), ...["loop0", "loop1", "loop2", "loop3"].map(id => ask(id, hour))];
    await Promise.resolve();
    expect(started).toEqual(["quick", "tour0", "tour1"]);
    finish.get("quick")!();
    await new Promise(resolve => setTimeout(resolve, 0));
    // The tours still run, and a full share of loops runs beside them.
    expect(started.slice(3)).toEqual(["loop0", "loop1", "loop2"]);
    finish.get("loop0")!();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(started.at(-1)).toBe("loop3");
    finish.forEach(done => done());
    await Promise.all(running);
  });
  it("keeps loop requests to their own share while a wave may use more", async () => {
    const started: string[] = [];
    const release: Array<() => void> = [];
    const provider: RouteCandidateProvider = {
      id: "queued", capabilities: () => ({ profiles: [], supportsAlternatives: true, supportsAvoidPolygons: true }),
      async candidates(value) {
        started.push(value.requestId);
        await new Promise<void>(resolve => release.push(resolve));
        return { candidates: [] };
      },
    };
    const signal = new AbortController().signal;
    const bounded = boundedRouteProvider(provider);
    const loop = { ...request, discovery: { targetMinutes: 60, toleranceMinutes: 9 } };
    const loops = Array.from({ length: MAX_LOOP_SEARCHES + 2 }, (_, index) => bounded.candidates({ ...loop, requestId: `loop${index}` }, signal));
    await Promise.resolve();
    expect(started).toHaveLength(MAX_LOOP_SEARCHES);
    const wave = bounded.candidates({ ...request, requestId: "wave" }, signal);
    await Promise.resolve();
    expect(started).toContain("wave");
    release.forEach(done => done());
    for (let round = 0; round < 8; round += 1) { await new Promise(resolve => setTimeout(resolve, 0)); release.forEach(done => done()); }
    await Promise.all([...loops, wave]);
  });
  it("removes cancelled queued work, releases rejected searches and drains in order", async () => {
    const started: string[] = [];
    const release: Array<() => void> = [];
    const provider: RouteCandidateProvider = {
      id: "queued", capabilities: () => ({ profiles: [], supportsAlternatives: true, supportsAvoidPolygons: true }),
      async candidates(value) {
        started.push(value.requestId);
        await new Promise<void>(resolve => release.push(resolve));
        if (value.requestId === "0") throw new Error("engine failed");
        return { candidates: [] };
      },
    };
    const controller = new AbortController();
    const bounded = boundedRouteProvider(provider);
    const running = Array.from({ length: MAX_ROUTING_SEARCHES }, (_, index) => bounded.candidates({ ...request, requestId: String(index) }, controller.signal).catch(error => error));
    await Promise.resolve();
    expect(started).toHaveLength(MAX_ROUTING_SEARCHES);
    const queuedAbort = new AbortController();
    const cancelled = bounded.candidates(request, queuedAbort.signal);
    const reason = new Error("superseded");
    queuedAbort.abort(reason);
    await expect(cancelled).rejects.toBe(reason);
    const next = boundedRouteProvider(provider).candidates({ ...request, requestId: "next" }, controller.signal);
    release[0]!();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(started).toEqual([...Array.from({ length: MAX_ROUTING_SEARCHES }, (_, index) => String(index)), "next"]);
    release.slice(1).forEach(done => done());
    await expect(next).resolves.toEqual({ candidates: [] });
    await Promise.all(running);
  });
});
