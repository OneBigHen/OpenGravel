"use client";

import { useCallback, useEffect, useState } from "react";

import type { LibraryServicePort } from "@/application/library/library-service";

import { readPassport, type PassportRead } from "./passport-data";

export type PassportState = { readonly status: "loading" } | PassportRead;

/**
 * The passport for this device: places from the endpoint, stamps from the
 * rider's own recordings. Reads once when `enabled`, again on `reload` or when
 * `ridesKey` (the recorded rides the page lists) changes, and never throws into
 * the page that asked.
 */
export function usePassport(
  library: Pick<LibraryServicePort, "listExploreRides">,
  enabled = true,
  ridesKey = "",
): { readonly state: PassportState; readonly reload: () => void } {
  const [state, setState] = useState<PassportState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void readPassport(library, { fresh: attempt > 0 }).then(
      (read) => { if (!cancelled) setState(read); },
      () => { if (!cancelled) setState({ status: "places-unavailable" }); },
    );
    return () => { cancelled = true; };
  }, [library, enabled, attempt, ridesKey]);
  const reload = useCallback(() => {
    setState({ status: "loading" });
    setAttempt((value) => value + 1);
  }, []);
  return { state, reload };
}
