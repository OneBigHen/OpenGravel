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

let shared: { key: string; port: PrizeIndexPort } | null = null;

export function prizeIndexFromEnv(env: Readonly<Record<string, string | undefined>>): PrizeIndexPort {
  const path = env["OGV_PRIZE_INDEX_PATH"]?.trim() || DEFAULT_PATH;
  if (shared?.key !== path) shared = { key: path, port: createPrizeIndex(path) };
  return shared.port;
}
