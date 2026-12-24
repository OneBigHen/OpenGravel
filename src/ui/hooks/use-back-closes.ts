"use client";

import { useEffect, useRef } from "react";

const MARK = "ogLayer";
const marked = (state: unknown): boolean => typeof state === "object" && state !== null && (state as Record<string, unknown>)[MARK] === true;

/**
 * The phone's Back closes what lies over the map, topmost first, before it
 * leaves the page. `layers` holds one closer per open layer, topmost first.
 *
 * One extra history entry stands in for all of them. A layer closed by its own
 * button leaves that entry for the next one instead of going back: a pending
 * `history.back()` could undo the page the same tap is opening. Back with
 * nothing open steps over the leftover entry, so it never costs a dead press.
 */
export function useBackCloses(layers: readonly (() => void)[]): void {
  const open = useRef(layers);
  useEffect(() => { open.current = layers; });
  const standing = useRef(false);
  const standUp = useRef<() => void>(() => undefined);
  const count = layers.length;

  useEffect(() => {
    standing.current = marked(window.history.state);
    const path = window.location.pathname;
    const onPop = (event: PopStateEvent): void => {
      const stood = standing.current;
      standing.current = marked(event.state);
      if (!stood || standing.current || window.location.pathname !== path) return;
      const top = open.current[0];
      if (top === undefined) { window.history.back(); return; }
      top();
      // More below it: they need an entry to stand on too.
      if (open.current.length > 1) stand();
    };
    const stand = (): void => {
      window.history.pushState({ [MARK]: true }, "");
      standing.current = true;
    };
    standUp.current = stand;
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => { if (count > 0 && !standing.current) standUp.current(); }, [count]);
}
