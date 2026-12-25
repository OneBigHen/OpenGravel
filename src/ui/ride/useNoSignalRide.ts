"use client";

/**
 * The ride with no signal (R3-7). Tells the ride store when nothing gets
 * through, whatever the phone says about its network (`link-watch`), and finds
 * the kept ride that matches the line being followed, so the screen can say
 * "No signal, kept ride" only when it is true.
 */

import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand";

import { linkCheckPath, type RidePackRecord, type RidePackService } from "@/application/offline/ride-pack";
import type { Coordinate } from "@/domain/ride/types";
import { watchLink } from "@/ui/ride/link-watch";
import type { RideFocusStore } from "@/ui/stores/ride-focus-store";

/** An answer that takes longer than this is no use to a rider. */
const ANSWER_MS = 6_000;

export type RidePackLookup = Pick<RidePackService, "keptPackForLine"> & Partial<Pick<RidePackService, "keepWaysHome">>;

export interface NoSignalRide {
  readonly noSignal: boolean;
  /** The kept ride this line belongs to while there is no signal, checked tile by tile; `null` otherwise. */
  readonly kept: RidePackRecord | null;
  /** The same with signal too: what it holds helps when the signal is too weak for an answer. */
  readonly stored: RidePackRecord | null;
}

export function useNoSignalRide(
  store: StoreApi<RideFocusStore>,
  line: readonly Coordinate[],
  ridePacks: RidePackLookup | undefined,
): NoSignalRide {
  const latest = useRef(line);
  useEffect(() => { latest.current = line; }, [line]);
  useEffect(() => watchLink({
    // Any answer is a signal, whatever it says.
    ask: () => {
      const { lat, lon } = latest.current[0] ?? { lat: 0, lon: 0 };
      return fetch(linkCheckPath(lat, lon), { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(ANSWER_MS) });
    },
    saysOffline: () => navigator.onLine === false,
    onChange: (noSignal) => store.getState().setNoSignal(noSignal),
  }), [store]);
  const noSignal = useStore(store, (state) => state.noSignal);
  const [found, setFound] = useState<{ readonly line: readonly Coordinate[]; readonly pack: RidePackRecord | null } | null>(null);
  useEffect(() => {
    if (ridePacks === undefined || line.length < 2) return;
    let live = true;
    void ridePacks.keptPackForLine(line).then((pack) => { if (live) setFound({ line, pack }); }, () => { if (live) setFound({ line, pack: null }); });
    return () => { live = false; };
  }, [noSignal, ridePacks, line]);
  // Only the lookup made for this very line counts. The service compares the lines themselves: one with
  // its turns joined has more points and is the same ride, and one with as many points can be another.
  const stored = ridePacks !== undefined && line.length >= 2 && found?.line === line ? found.pack : null;
  return { noSignal, stored, kept: noSignal ? stored : null };
}
