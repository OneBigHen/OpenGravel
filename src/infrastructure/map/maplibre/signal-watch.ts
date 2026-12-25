/**
 * Which map to draw when the browser cannot be taken at its word about the network.
 *
 * `navigator.onLine` is a claim about a link, not about the internet: a captive
 * portal, a dead roaming profile and an edge-of-coverage cell all report online
 * while nothing gets through. So the map itself is the witness. Tiles that keep
 * failing, or a tile that is asked for and never comes, mean the hosted map is
 * not drawing and the one on the phone should.
 *
 * And back again: the map on the phone reaches half a mile either side of a kept
 * ride and no further. Once our own server answers twice in a row the hosted map
 * returns, so a dead valley costs the rider that valley and not the rest of the day.
 */

/** Basemap tiles that fail with none arriving in between, before the link counts as gone. */
export const OFFLINE_TILE_FAILURE_LIMIT = 3;
/** One bar can hold a request open for a minute. A tile this late is not coming in time to ride by. */
export const TILE_STALL_MS = 12_000;
/** How often the link is tried while the phone's own map is on screen. */
export const LINK_CHECK_MS = 10_000;
/** At the edge of coverage the map must not change back and forth: each quick loss doubles the wait. */
const MAX_LINK_CHECK_MS = 160_000;
const QUICK_LOSS_MS = 120_000;
const GOOD_ANSWERS = 2;
const TICK_MS = 2_500;
/** A tile that failed is asked for again this many times, and no oftener than this: one that is truly broken stays broken. */
const MEND_TRIES = 2;
const MEND_EVERY_MS = 30_000;
const MAX_HOLES = 64;

/** One tile of the hosted map. */
export interface HostedTile {
  readonly source: string;
  readonly z: number;
  readonly x: number;
  readonly y: number;
}

export interface SignalWatchDeps {
  /** Whether the phone's own map is on screen now. */
  readonly drawingOwnMap: () => boolean;
  /** Draws the phone's own map, when it has one here. */
  readonly drawOwnMap: () => void;
  /** Draws the hosted map again; `false` when it could not be had. */
  readonly drawHostedMap: () => Promise<boolean>;
  /** Whether anything gets through at all. */
  readonly linkAnswers: () => Promise<boolean>;
  /** Tiles arrive again: asks once more for these, which failed and would stay holes. */
  readonly mendHostedMap: (tiles: readonly HostedTile[]) => void;
}

export interface SignalWatch {
  tileAsked(): void;
  tileArrived(tile?: HostedTile | null): void;
  tileFailed(tile?: HostedTile | null): void;
  /** A whole source of the hosted map could not be opened: none of its tiles will come. */
  sourceFailed(): void;
  /** Nothing is being waited for any more. */
  settled(): void;
  dispose(): void;
}

const keyOf = ({ source, z, x, y }: HostedTile): string => `${source}/${z}/${x}/${y}`;

export function createSignalWatch(deps: SignalWatchDeps): SignalWatch {
  let failures = 0;
  const holes = new Map<string, { readonly tile: HostedTile; tries: number }>();
  let mendedAt = -Infinity;
  let waitingSince: number | null = null;
  let good = 0;
  let asking = false;
  let wasOwnMap = false;
  let checkEveryMs = LINK_CHECK_MS;
  let nextCheckAt = 0;
  let returnedAt: number | null = null;
  let lastTickAt = Date.now();
  let disposed = false;

  async function check(): Promise<void> {
    asking = true;
    try {
      good = (await deps.linkAnswers().catch(() => false)) ? good + 1 : 0;
      if (disposed || good < GOOD_ANSWERS || !deps.drawingOwnMap()) return;
      good = 0;
      if (await deps.drawHostedMap()) {
        returnedAt = Date.now();
        // Losing it again before the next tick is still a loss.
        wasOwnMap = false;
        // Not one tile of it has come yet: silence from here counts.
        waitingSince = Date.now();
      }
    } finally {
      asking = false;
      nextCheckAt = Date.now() + checkEveryMs;
    }
  }

  const tick = (): void => {
    const now = Date.now();
    // A phone that was asleep or in a pocket waited for nothing.
    const slept = now - lastTickAt > TICK_MS * 4 || document.visibilityState === "hidden";
    lastTickAt = now;
    if (slept && waitingSince !== null) waitingSince = now;
    const ownMap = deps.drawingOwnMap();
    if (ownMap && !wasOwnMap) {
      checkEveryMs = returnedAt !== null && now - returnedAt < QUICK_LOSS_MS ? Math.min(checkEveryMs * 2, MAX_LINK_CHECK_MS) : LINK_CHECK_MS;
      nextCheckAt = now + checkEveryMs;
      good = 0;
      failures = 0;
      holes.clear();
      waitingSince = null;
    }
    wasOwnMap = ownMap;
    if (ownMap) {
      if (navigator.onLine === false) good = 0;
      else if (!asking && !slept && now >= nextCheckAt) void check();
      return;
    }
    if (waitingSince !== null && now - waitingSince >= TILE_STALL_MS) {
      waitingSince = now;
      deps.drawOwnMap();
    }
  };
  const clock = setInterval(tick, TICK_MS);

  return {
    tileAsked() { waitingSince ??= Date.now(); },
    tileArrived(tile = null) {
      failures = 0;
      waitingSince = null;
      if (tile !== null) holes.delete(keyOf(tile));
      const now = Date.now();
      if (holes.size === 0 || now - mendedAt < MEND_EVERY_MS) return;
      const again = [...holes.values()].filter((hole) => hole.tries < MEND_TRIES);
      if (again.length === 0) return;
      mendedAt = now;
      for (const hole of again) hole.tries += 1;
      deps.mendHostedMap(again.map((hole) => hole.tile));
    },
    tileFailed(tile = null) {
      waitingSince = null;
      failures += 1;
      if (deps.drawingOwnMap()) return;
      if (tile !== null && !holes.has(keyOf(tile))) {
        holes.set(keyOf(tile), { tile, tries: 0 });
        for (const oldest of [...holes.keys()].slice(0, -MAX_HOLES)) holes.delete(oldest);
      }
      if (failures >= OFFLINE_TILE_FAILURE_LIMIT) deps.drawOwnMap();
    },
    sourceFailed() {
      waitingSince = null;
      if (!deps.drawingOwnMap()) deps.drawOwnMap();
    },
    settled() { waitingSince = null; },
    dispose() {
      disposed = true;
      clearInterval(clock);
    },
  };
}
