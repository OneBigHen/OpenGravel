"use client";

/**
 * When the home was last on this phone's screen. A plain ride nobody started is
 * brought back the same day, and not the day after (owner, 2026-12-27: "sometimes
 * its too good" at remembering). A ride's own date cannot say this: an old ride
 * opened a minute ago is still wanted.
 */
import { useEffect, useState } from "react";

import { LAST_OPEN_STORAGE_KEY } from "@/application/persistence/local-data-keys";
import type { RideDocument } from "@/domain/ride/types";

/** Planned in the evening and ridden the next afternoon still comes back. */
export const LEFT_BEHIND_MS = 24 * 3_600_000;

export function awayFor(now = Date.now()): number {
  try {
    const at = Number(window.localStorage.getItem(LAST_OPEN_STORAGE_KEY));
    return Number.isFinite(at) && at > 0 ? Math.max(0, now - at) : 0;
  } catch {
    return 0;
  }
}

export function markOpen(now = Date.now()): void {
  try { window.localStorage.setItem(LAST_OPEN_STORAGE_KEY, String(now)); } catch { /* No storage: the ride comes back, as before. */ }
}

/**
 * A place to go or a loop, and nothing more put into it. A ride with a name, a
 * drawing, stops of its own or a later leaving time is work: it always comes back.
 */
export function isPlainRide({ title, intent }: RideDocument): boolean {
  return title === null && intent.sketch === null && intent.breadcrumb == null && intent.stops.length === 0 && intent.shaping.length === 0 && intent.departure.kind === "now";
}

/** Whether the home opened after more than a day off the screen. */
export function useLongAway(): boolean {
  const [long] = useState(() => typeof window !== "undefined" && awayFor() > LEFT_BEHIND_MS);
  useEffect(() => {
    const mark = (): void => markOpen();
    mark();
    window.document.addEventListener("visibilitychange", mark);
    window.addEventListener("pagehide", mark);
    return () => { mark(); window.document.removeEventListener("visibilitychange", mark); window.removeEventListener("pagehide", mark); };
  }, []);
  return long;
}
