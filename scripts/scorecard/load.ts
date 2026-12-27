import type { ProviderCandidate, RouteCandidateProvider } from '../../src/application/planner/route-provider';
import type { Row } from './types';

/** Nearest-rank percentile (p in 0..1). Null for nothing, never a made-up zero. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
}

export interface RouterLoadSummary {
  rides: number;
  callsP75: number | null;
  callsP95: number | null;
  callsMax: number | null;
  /** The plan's cap: no plan should make more than this many router calls. */
  ridesOverCallCap: number;
  /** First provider call of the full plan, in single file (the old "first route" number). */
  firstCallSecondsP75: number | null;
  firstCallSecondsMax: number | null;
  /** One real first-answer request, the way the app sends it: what a rider waits for. */
  firstAnswerSecondsP50: number | null;
  firstAnswerSecondsP75: number | null;
  firstAnswerSecondsP95: number | null;
  firstAnswerSecondsMax: number | null;
}
export const ROUTER_CALL_CAP = 6;

export function routerLoad(rows: readonly Pick<Row, 'routerUse'>[]): RouterLoadSummary {
  const used = rows.flatMap(row => row.routerUse ? [row.routerUse] : []);
  const calls = used.map(u => u.calls);
  const first = used.flatMap(u => u.firstCallSeconds === null ? [] : [u.firstCallSeconds]);
  const answer = used.flatMap(u => u.firstAnswerSeconds === null ? [] : [u.firstAnswerSeconds]);
  return {
    rides: used.length,
    callsP75: percentile(calls, 0.75), callsP95: percentile(calls, 0.95), callsMax: calls.length ? Math.max(...calls) : null,
    ridesOverCallCap: calls.filter(c => c > ROUTER_CALL_CAP).length,
    firstCallSecondsP75: percentile(first, 0.75), firstCallSecondsMax: first.length ? Math.max(...first) : null,
    firstAnswerSecondsP50: percentile(answer, 0.5), firstAnswerSecondsP75: percentile(answer, 0.75), firstAnswerSecondsP95: percentile(answer, 0.95),
    firstAnswerSecondsMax: answer.length ? Math.max(...answer) : null,
  };
}

export function loadLine(load: RouterLoadSummary): string {
  const fmt = (n: number | null, digits = 1) => n === null ? 'unknown' : n.toFixed(digits);
  return `Router calls per plan: 75th percentile ${fmt(load.callsP75, 0)}, 95th ${fmt(load.callsP95, 0)}, most ${fmt(load.callsMax, 0)}, ${load.ridesOverCallCap} of ${load.rides} over the cap of ${ROUTER_CALL_CAP}. `
    + `First-answer seconds (one real first-answer request): p50 ${fmt(load.firstAnswerSecondsP50)}, p75 ${fmt(load.firstAnswerSecondsP75)}, p95 ${fmt(load.firstAnswerSecondsP95)}, slowest ${fmt(load.firstAnswerSecondsMax)}. `
    + `First-call seconds (first call of the full plan, single file): 75th percentile ${fmt(load.firstCallSecondsP75)}, slowest ${fmt(load.firstCallSecondsMax)}.`;
}

/**
 * One request at a time to the router, every request counted. The count lives here,
 * outside src/, so the planner and provider are measured exactly as they ship.
 * A failed response body is handed to `onFailure` so it can be kept for inspection.
 */
export interface RouterMeter {
  readonly fetcher: typeof fetch;
  /** Requests started so far. */
  count(): number;
  /** Resolves once everything queued so far has finished. */
  idle(): Promise<void>;
}
export function createRouterMeter(base: typeof fetch = fetch, onFailure: (call: number, body: ArrayBuffer) => Promise<void> | void = () => undefined): RouterMeter {
  let tail: Promise<unknown> = Promise.resolve();
  let calls = 0;
  const fetcher: typeof fetch = (input, init) => {
    const next = tail.then(async () => {
      calls++;
      const call = calls;
      const response = await base(input, init);
      const body = await response.arrayBuffer();
      if (!response.ok) await onFailure(call, body);
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    });
    tail = next.catch(() => undefined);
    return next;
  };
  return { fetcher, count: () => calls, idle: async () => { await tail; } };
}

/**
 * Wraps a provider to remember what it answered, how many answers are still pending,
 * and when the first answer that carried a route came back (the earliest a rider could see any route).
 */
export interface InstrumentedProvider {
  readonly provider: RouteCandidateProvider;
  readonly seen: ProviderCandidate[];
  pending(): number;
  /** Starts the clock; call just before planning. */
  start(): void;
  /** Seconds until the first answer that carried a route (the old "first route" number, now firstCallSeconds in the report). */
  firstRouteSeconds(): number | null;
}
export function instrumentProvider(inner: RouteCandidateProvider, now: () => number = () => performance.now()): InstrumentedProvider {
  const seen: ProviderCandidate[] = [];
  let pending = 0;
  let startedAt = now();
  let firstAt: number | null = null;
  const provider: RouteCandidateProvider = {
    id: inner.id,
    capabilities: () => inner.capabilities(),
    // What the graph carries (its /info read) decides which engine rules a plan may send;
    // dropping it here measured a planner that never sends them, unlike production.
    ...(inner.graph === undefined ? {} : { graph: (signal: AbortSignal) => inner.graph!(signal) }),
    ...(inner.reaches === undefined ? {} : { reaches: inner.reaches }),
    async candidates(request, signal) {
      pending++;
      try {
        const result = await inner.candidates(request, signal);
        if (firstAt === null && result.candidates.length > 0) firstAt = now();
        seen.push(...result.candidates);
        return result;
      } finally { pending--; }
    },
  };
  return { provider, seen, pending: () => pending, start() { startedAt = now(); firstAt = null; }, firstRouteSeconds: () => firstAt === null ? null : (firstAt - startedAt) / 1000 };
}
