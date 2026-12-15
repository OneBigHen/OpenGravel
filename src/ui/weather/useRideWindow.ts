"use client";

/**
 * The best time in the next three days to ride this route, from
 * `/api/weather/ride-window`. Keyed by the route alone (not the departure), so
 * picking "Leave then" re-reads nothing: the answer carries every scored hour
 * and the card compares the planned one locally. A failed or malformed answer
 * is `unavailable`, never a good time; a refused or failed ask is tried once
 * more after a short wait. With the clock passed in, an answer older than
 * {@link RIDE_WINDOW_CLIENT_TTL_MS} is asked again while the old one stays up.
 */

import { useEffect, useState } from "react";

import type { RideWindowAnswer } from "@/application/weather/ride-window";
import type { Coordinate } from "@/domain/ride/types";

const RIDE_WINDOW_PATH = "/api/weather/ride-window";
const CACHE_MAX = 12;
/** NWS refreshes hourly; a tab left open asks again after this. */
export const RIDE_WINDOW_CLIENT_TTL_MS = 30 * 60 * 1000;
/** The server's limit: a longer line is thinned, keeping both ends. */
const MAX_LINE_POINTS = 2048;
/** A busy server (429) or a provider hiccup (5xx) gets one more try after this. */
const RETRY_AFTER_MS = 2_500;

export interface RideWindowSubject {
  readonly line: readonly Coordinate[];
  readonly durationSeconds: number;
  readonly distanceMeters: number | null;
  readonly timeZone: string | null;
}

export type RideWindowState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly answer: RideWindowAnswer; readonly speedMph: number }
  | { readonly status: "unavailable" };

const IDLE: RideWindowState = { status: "idle" };
const LOADING: RideWindowState = { status: "loading" };
const UNAVAILABLE: RideWindowState = { status: "unavailable" };

const cache = new Map<string, { readonly state: RideWindowState; readonly at: number }>();
const requests = new Map<string, Promise<RideWindowState>>();

/** About a hundred metres of rounding over a dozen points, the duration to the minute, the distance, and the zone. */
export function rideWindowKey(subject: RideWindowSubject): string {
  const { line } = subject;
  const picks = Array.from({ length: 12 }, (_, index) => line[Math.round((index * (line.length - 1)) / 11)]!);
  return [
    ...picks.map((point) => `${point.lat.toFixed(3)},${point.lon.toFixed(3)}`),
    Math.round(subject.durationSeconds / 60),
    // The distance sets the riding speed the wind chill is felt at.
    subject.distanceMeters === null ? "" : Math.round(subject.distanceMeters / 100),
    subject.timeZone ?? "",
  ].join(";");
}

function thinned(line: readonly Coordinate[]): readonly Coordinate[] {
  if (line.length <= MAX_LINE_POINTS) return line;
  const step = (line.length - 1) / (MAX_LINE_POINTS - 1);
  return Array.from({ length: MAX_LINE_POINTS }, (_, index) => line[Math.round(index * step)]!);
}

function isAnswer(value: unknown): value is RideWindowAnswer {
  if (typeof value !== "object" || value === null) return false;
  const { status, candidates } = value as Record<string, unknown>;
  if (!Array.isArray(candidates)) return false;
  if (status === "none") return true;
  if (status !== "ok") return false;
  const best = (value as { best?: { fromMs?: unknown; toMs?: unknown; best?: { departureMs?: unknown } } }).best;
  return typeof best?.fromMs === "number" && typeof best.toMs === "number" && typeof best.best?.departureMs === "number";
}

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

async function request(key: string, subject: RideWindowSubject, retry = true): Promise<RideWindowState> {
  try {
    const response = await fetch(RIDE_WINDOW_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        line: thinned(subject.line).map(({ lon, lat }) => ({ lon, lat })),
        durationSeconds: subject.durationSeconds,
        ...(subject.distanceMeters === null ? {} : { distanceMeters: subject.distanceMeters }),
        ...(subject.timeZone === null ? {} : { timeZone: subject.timeZone }),
      }),
    });
    if (!response.ok) {
      if (!retry || (response.status !== 429 && response.status < 500)) return UNAVAILABLE;
      await pause(RETRY_AFTER_MS);
      return request(key, subject, false);
    }
    const body = (await response.json()) as { answer?: unknown; speedMph?: unknown } | null;
    if (body === null || !isAnswer(body.answer) || typeof body.speedMph !== "number") return UNAVAILABLE;
    const state: RideWindowState = { status: "ready", answer: body.answer, speedMph: body.speedMph };
    cache.set(key, { state, at: Date.now() });
    while (cache.size > CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return state;
  } catch {
    return UNAVAILABLE;
  }
}

/** The last answer for `key`, of any age: a stale one stays up while a fresh one is asked for. */
function cached(key: string | null): { readonly state: RideWindowState; readonly at: number } | undefined {
  return key === null ? undefined : cache.get(key);
}

/**
 * `nowMs` (the minute clock) lets a long-open card ask again once its answer is
 * older than {@link RIDE_WINDOW_CLIENT_TTL_MS}; the old answer stays up meanwhile.
 */
export function useRideWindow(subject: RideWindowSubject | null, nowMs: number | null = null): RideWindowState {
  const key = subject === null || subject.line.length < 2 ? null : rideWindowKey(subject);
  const minute = nowMs === null ? 0 : Math.floor(nowMs / 60_000);
  const [state, setState] = useState<{ readonly key: string | null; readonly value: RideWindowState }>({ key: null, value: IDLE });

  useEffect(() => {
    if (key === null || subject === null) return;
    // Checked here, not during render: once a minute is enough to notice a stale answer.
    const entry = cached(key);
    if (entry !== undefined && Date.now() - entry.at <= RIDE_WINDOW_CLIENT_TTL_MS) return;
    let live = true;
    let pending = requests.get(key);
    if (pending === undefined) {
      pending = request(key, subject).finally(() => requests.delete(key));
      requests.set(key, pending);
    }
    void pending.then((value) => { if (live) setState({ key, value }); });
    return () => { live = false; };
    // `subject` is captured by `key`; a new object for the same route is the same question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, minute]);

  if (key === null) return IDLE;
  const entry = cached(key);
  if (entry !== undefined) return entry.state;
  return state.key === key ? state.value : LOADING;
}
