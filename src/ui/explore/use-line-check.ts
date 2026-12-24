"use client";

import { useEffect, useState } from "react";

import type { LineCheck } from "@/application/route-intelligence/line-check";
import type { Coordinate } from "@/domain/ride/types";

/** Five decimals is about a metre: finer than any road record. */
const POINT_SCALE = 100_000;
const round = (value: number): number => Math.round(value * POINT_SCALE) / POINT_SCALE;

export type LineCheckState = LineCheck | "checking" | null;

/** Anything else (an older or half-written answer) reads as not checked. */
const isLineCheck = (value: unknown): value is LineCheck =>
  typeof value === "object" && value !== null && Array.isArray((value as Partial<LineCheck>).notices);

/**
 * Today's closures and access rules for a ready-made ride's own line. `null`
 * is "nobody could tell" and reads as not checked, never as clear.
 */
export function useLineCheck(id: string, line: readonly Coordinate[], enabled: boolean): LineCheckState {
  const [answer, setAnswer] = useState<{ readonly id: string; readonly check: LineCheck | null } | null>(null);
  const asks = enabled && line.length >= 2;
  useEffect(() => {
    if (!asks) return;
    const controller = new AbortController();
    void fetch("/api/ride-check", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ line: line.map((point) => [round(point.lon), round(point.lat)]) }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const check: unknown = response.ok ? await response.json() : null;
        return isLineCheck(check) ? check : null;
      })
      .catch(() => null)
      .then((check) => { if (!controller.signal.aborted) setAnswer({ id, check }); });
    return () => controller.abort();
  }, [asks, id, line]);
  if (!asks) return null;
  return answer?.id === id ? answer.check : "checking";
}
