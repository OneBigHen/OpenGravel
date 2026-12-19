/**
 * The browser's one read of `/api/passport/places`. The answer is the same for
 * every rider and changes rarely, so it is kept for the page's lifetime; a
 * failure is remembered only briefly so a bad moment does not stick.
 */

import { isPassportCollectionId } from "./collections";
import type { PassportPlace } from "./types";

export type PassportPlacesAnswer =
  | { readonly status: "ok"; readonly places: readonly PassportPlace[] }
  | { readonly status: "unavailable" };

const FAILURE_MEMORY_MS = 30_000;

export function parsePassportPlaces(payload: unknown): PassportPlacesAnswer {
  if (typeof payload !== "object" || payload === null) return { status: "unavailable" };
  const body = payload as { status?: unknown; places?: unknown };
  if (body.status !== "ok" || !Array.isArray(body.places)) return { status: "unavailable" };
  const places: PassportPlace[] = [];
  for (const entry of body.places as unknown[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const place = entry as Record<string, unknown>;
    if (
      typeof place["id"] === "string" && typeof place["name"] === "string" && isPassportCollectionId(place["collection"]) &&
      typeof place["lon"] === "number" && typeof place["lat"] === "number" && Number.isFinite(place["lon"]) && Number.isFinite(place["lat"])
    ) {
      places.push({ id: place["id"], name: place["name"], collection: place["collection"], lon: place["lon"], lat: place["lat"] });
    }
  }
  return places.length === 0 ? { status: "unavailable" } : { status: "ok", places };
}

export function createPassportPlacesLoader(options: {
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
} = {}): (call?: { readonly fresh?: boolean }) => Promise<PassportPlacesAnswer> {
  let kept: Promise<PassportPlacesAnswer> | null = null;
  let failedAt: number | null = null;
  const now = options.now ?? Date.now;
  // `fresh` is the rider's own "Try again": a remembered failure never answers it.
  return (call = {}) => {
    const remembered = failedAt === null || (call.fresh !== true && now() - failedAt < FAILURE_MEMORY_MS);
    if (kept !== null && remembered) return kept;
    failedAt = null;
    const fetcher = options.fetch ?? fetch;
    kept = fetcher("/api/passport/places")
      .then(async (response) => (response.ok ? parsePassportPlaces(await response.json()) : ({ status: "unavailable" } as const)))
      .catch(() => ({ status: "unavailable" }) as const)
      .then((answer) => {
        if (answer.status === "unavailable") failedAt = now();
        return answer;
      });
    return kept;
  };
}

/** The shared loader the pages use. */
export const loadPassportPlaces = createPassportPlacesLoader();
