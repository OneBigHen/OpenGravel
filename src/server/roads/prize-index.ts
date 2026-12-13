/** Read-only prize index file adapter (see `@/application/roads/prize-index`). */

import { existsSync, readFileSync } from "node:fs";

import {
  parsePrizeIndex,
  prizeIndexFromCells,
  type PrizeIndexPort,
} from "@/application/roads/prize-index";

const DEFAULT_PATH = "/var/lib/opengravel/prize-index-v1.tsv";

function unavailable(path: string, reason: string): PrizeIndexPort {
  return {
    cellAt: () => undefined,
    availability: () => ({ available: false, path, cellCount: 0, reason }),
  };
}

/**
 * Loads the index once. A missing or unreadable file is an unavailable index,
 * never an error: the planner then lets the engine choose loop directions as
 * it did before the index existed.
 */
export function createPrizeIndex(path: string): PrizeIndexPort {
  if (!existsSync(path)) return unavailable(path, "missing");
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return unavailable(path, "unreadable");
  }
  const parsed = parsePrizeIndex(text);
  if (!parsed.ok) return unavailable(path, parsed.reason);
  return prizeIndexFromCells(parsed.cells, path);
}

/** How long an unavailable index is believed before the file is looked for again. */
const RECHECK_MS = 60_000;

let shared: { key: string; port: PrizeIndexPort; at: number } | null = null;

/**
 * The index at `OGV_PRIZE_INDEX_PATH`, read once. An index that was not there
 * (not copied yet, or caught mid-copy) is looked for again after a minute, so
 * a file installed after the server started is picked up without a restart.
 */
export function prizeIndexFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  now: () => number = Date.now,
): PrizeIndexPort {
  const path = env["OGV_PRIZE_INDEX_PATH"]?.trim() || DEFAULT_PATH;
  const stale = shared !== null && !shared.port.availability().available && now() - shared.at >= RECHECK_MS;
  if (shared?.key !== path || stale) shared = { key: path, port: createPrizeIndex(path), at: now() };
  return shared.port;
}
