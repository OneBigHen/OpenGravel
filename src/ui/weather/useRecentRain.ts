"use client";

/**
 * Rain that already fell on the route's dirt, from `/api/weather/recent-rain`.
 * A failed or malformed answer is `unavailable`, never dry; the verdict itself
 * is `dirtAfterRain` (src/application/weather/dirt-after-rain.ts).
 */

import { useEffect, useState } from "react";

import type { DirtRainReading } from "@/application/weather/dirt-after-rain";
import type { Coordinate } from "@/domain/ride/types";

const RECENT_RAIN_PATH = "/api/weather/recent-rain";
const CACHE_MAX = 16;
/** Same as the server's cell cache: a tab left open overnight asks again. */
export const RECENT_RAIN_CLIENT_TTL_MS = 30 * 60 * 1000;

export type RecentRainState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly readings: readonly DirtRainReading[] }
  | { readonly status: "unavailable" };

const IDLE: RecentRainState = { status: "idle" };
const LOADING: RecentRainState = { status: "loading" };
const UNAVAILABLE: RecentRainState = { status: "unavailable" };

const cache = new Map<string, { readonly readings: readonly DirtRainReading[]; readonly at: number }>();

function fresh(key: string | null): readonly DirtRainReading[] | undefined {
  if (key === null) return undefined;
  const entry = cache.get(key);
  if (entry === undefined) return undefined;
  if (Date.now() - entry.at > RECENT_RAIN_CLIENT_TTL_MS) {
    cache.delete(key);
    return undefined;
  }
  return entry.readings;
}
const requests = new Map<string, Promise<RecentRainState>>();

/** Points rounded to about a kilometre, so a nudged route reuses the answer. */
export function recentRainKey(points: readonly Coordinate[]): string {
  return points.map((point) => `${point.lat.toFixed(2)},${point.lon.toFixed(2)}`).join(";");
}

function isReading(value: unknown): value is DirtRainReading {
  if (typeof value !== "object" || value === null) return false;
  const { inches48h, hoursSinceRain, frozenHours7d, soilNowC, hoursSinceFrozen } = value as Record<string, unknown>;
  const numberOrNull = (field: unknown) => field === null || (typeof field === "number" && Number.isFinite(field) && field >= 0);
  // The ground fields are optional (an older server omits them); a temperature may be below zero.
  const optional = (field: unknown, check: (field: unknown) => boolean) => field === undefined || check(field);
  const celsiusOrNull = (field: unknown) => field === null || (typeof field === "number" && Number.isFinite(field));
  return numberOrNull(inches48h) && numberOrNull(hoursSinceRain) && optional(frozenHours7d, numberOrNull) && optional(soilNowC, celsiusOrNull)
    && optional(hoursSinceFrozen, numberOrNull);
}

async function request(key: string, points: readonly Coordinate[]): Promise<RecentRainState> {
  try {
    const response = await fetch(RECENT_RAIN_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ points: points.map(({ lon, lat }) => ({ lon, lat })) }),
    });
    if (!response.ok) return UNAVAILABLE;
    const body: unknown = await response.json();
    const readings = (body as { readings?: unknown } | null)?.readings;
    if (!Array.isArray(readings) || readings.length !== points.length || !readings.every(isReading)) return UNAVAILABLE;
    cache.set(key, { readings, at: Date.now() });
    while (cache.size > CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return { status: "ready", readings };
  } catch {
    return UNAVAILABLE;
  }
}

export function useRecentRain(points: readonly Coordinate[]): RecentRainState {
  const key = points.length === 0 ? null : recentRainKey(points);
  const cached = fresh(key);
  const [state, setState] = useState<{ readonly key: string | null; readonly value: RecentRainState }>({ key: null, value: IDLE });

  useEffect(() => {
    if (key === null || fresh(key) !== undefined) return;
    let live = true;
    let pending = requests.get(key);
    if (pending === undefined) {
      pending = request(key, points).finally(() => requests.delete(key));
      requests.set(key, pending);
    }
    void pending.then((value) => { if (live) setState({ key, value }); });
    return () => { live = false; };
    // `points` is captured by `key`; a new array with the same cells is the same question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  if (key === null) return IDLE;
  if (cached !== undefined) return { status: "ready", readings: cached };
  return state.key === key ? state.value : LOADING;
}
