import type { ProviderRouteRequest, RouteCandidateProvider } from "@/application/planner/route-provider";

/**
 * Shared by every server plan, including first-route and full-route requests.
 * An A-to-B plan sends its whole wave (up to five single-route calls) at once,
 * so wave requests may use eight slots. Loop requests (those with a discovery
 * window) keep to three of them, each being up to three searches at once: their
 * corrections run against the clock, and a fourth loop beside them cost 4-hour
 * rides their best third choice (8 towns, 2026-12-24). Only other loops count
 * against the three: the single-route tours asked for beside the lanes used to
 * fill them, and the lanes waited seconds.
 */
export const MAX_ROUTING_SEARCHES = 8;
export const MAX_LOOP_SEARCHES = 3;
/**
 * A loop's quick first answer takes any free slot, and no other loop starts
 * while one runs: the rider is looking at an empty map until it is in. One loop
 * beside it cost a 4-hour ride's first answer 1.5 seconds (8 towns, 2026-12-24).
 */
type Kind = "single" | "loop" | "first-answer";
const active: Record<Kind, number> = { single: 0, loop: 0, "first-answer": 0 };
const waiting: Array<{ readonly kind: Kind; readonly start: () => void }> = [];

const kindOf = ({ discovery }: ProviderRouteRequest): Kind =>
  discovery === undefined ? "single" : discovery.firstAnswer === true ? "first-answer" : "loop";

function hasRoom(kind: Kind): boolean {
  if (active.single + active.loop + active["first-answer"] >= MAX_ROUTING_SEARCHES) return false;
  return kind !== "loop" || (active["first-answer"] === 0 && active.loop < MAX_LOOP_SEARCHES);
}

function drain(): void {
  for (let at = 0; at < waiting.length;) {
    const next = waiting[at]!;
    if (hasRoom(next.kind)) { waiting.splice(at, 1); next.start(); } else at += 1;
  }
}

function acquire(signal: AbortSignal, kind: Kind): Promise<() => void> {
  return new Promise((resolve, reject) => {
    const start = (): void => {
      signal.removeEventListener("abort", cancel);
      active[kind] += 1;
      resolve(() => {
        active[kind] -= 1;
        drain();
      });
    };
    const entry = { kind, start };
    const cancel = (): void => {
      const index = waiting.indexOf(entry);
      if (index >= 0) waiting.splice(index, 1);
      reject(signal.reason);
    };
    if (signal.aborted) { reject(signal.reason); return; }
    if (hasRoom(kind)) start();
    else {
      waiting.push(entry);
      signal.addEventListener("abort", cancel, { once: true });
    }
  });
}

/** Queue individual searches, rather than multiplying the HTTP concurrency cap. */
export function boundedRouteProvider(provider: RouteCandidateProvider): RouteCandidateProvider {
  return {
    id: provider.id,
    capabilities: () => provider.capabilities(),
    // Reading the graph's description is not a route search; it is not queued.
    ...(provider.graph === undefined ? {} : { graph: (signal: AbortSignal) => provider.graph!(signal) }),
    ...(provider.reaches === undefined ? {} : { reaches: provider.reaches }),
    async candidates(request, signal) {
      const release = await acquire(signal, kindOf(request));
      try {
        if (signal.aborted) throw signal.reason;
        return await provider.candidates(request, signal);
      } finally { release(); }
    },
  };
}
