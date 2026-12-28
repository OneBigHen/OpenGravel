/** `/api/whats-here?lat&lon&part`: one part about one spot, remembered for as long as it stays true. */

import { isHerePart, type HereAnswer } from "@/application/whats-here/types";
import { HERE_SOURCES, type HereDeps } from "./parts";

const TIMEOUT_MS = 9_000;
const MAX_KEPT = 2_000;

export interface HereResult { readonly status: number; readonly body: HereAnswer | { readonly error: { readonly code: string; readonly message: string } }; readonly keepMs: number }

export function createWhatsHere(deps: HereDeps) {
  const kept = new Map<string, { readonly until: number; readonly answer: HereAnswer }>();
  const asking = new Map<string, Promise<HereAnswer>>();
  return async function whatsHere(url: URL): Promise<HereResult> {
    const wrong = (message: string): HereResult => ({ status: 400, body: { error: { code: "validation", message } }, keepMs: 0 });
    const part = url.searchParams.get("part");
    const [lat, lon] = ["lat", "lon"].map((name) => { const said = url.searchParams.get(name)?.trim() ?? ""; return said === "" ? Number.NaN : Number(said); }) as [number, number];
    if (!isHerePart(part)) return wrong("Unknown part.");
    // The sources are American; so is the riding.
    if (!(lat >= 17 && lat <= 72 && lon >= -180 && lon <= -64)) return wrong("Only spots in the United States.");
    const { ask, keepMs, places } = HERE_SOURCES[part];
    const at = { lat: Number(lat.toFixed(places)), lon: Number(lon.toFixed(places)) };
    const key = `${part}:${at.lat},${at.lon}`;
    const now = deps.now();
    const had = kept.get(key);
    if (had !== undefined && had.until > now) return { status: 200, body: had.answer, keepMs: had.until - now };
    // Two riders on one spot share the question, so it outlives either of them.
    let answering = asking.get(key);
    if (answering === undefined) {
      answering = ask(at, deps, AbortSignal.timeout(TIMEOUT_MS)).catch((): HereAnswer => ({ status: "unavailable" })).finally(() => asking.delete(key));
      asking.set(key, answering);
    }
    const answer = await answering;
    if (answer.status !== "ok") return { status: 200, body: answer, keepMs: 0 };
    kept.delete(key);
    kept.set(key, { until: now + keepMs, answer });
    if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
    return { status: 200, body: answer, keepMs };
  };
}
