"use client";

/**
 * "Ride out for…" in the search sheet: one tap opens the kinds, a second asks for
 * local places a good ride away (`application/places/food-runs.ts`). The list
 * that answers is the same results sheet Nearby uses, with Directions per row.
 */

import { useEffect, useId, useRef, useState } from "react";

import { FOOD_RUNS, type FoodRunId } from "@/application/places/food-runs";

export function FoodRuns({ onRun }: { readonly onRun: (id: FoodRunId) => void }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const panel = useRef<HTMLDivElement>(null);
  // Like Nearby: on a short phone the kinds open below the fold, so bring them up and focus the first.
  useEffect(() => {
    if (!open) return;
    panel.current?.scrollIntoView?.({ block: "nearest" });
    panel.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }, [open]);
  return <>
    <button className="og-nearby-trigger" type="button" aria-expanded={open} aria-controls={panelId} data-testid="food-run-toggle"
      onClick={() => setOpen((value) => !value)}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M7 3v8M4.5 3v5a2.5 2.5 0 0 0 5 0V3M7 11v10M17 21V3c-2.2 1.2-3.5 3.6-3.5 7v3H17"/>
      </svg>
      <span>Ride out for…</span>
    </button>
    <div className="og-search-chips" id={panelId} ref={panel} data-disclosed={String(open)} role="group" aria-label="Ride out for"
      onKeyDown={(event) => { if (event.key === "Escape") setOpen(false); }}>
      <p className="og-nearby-heading">Local, 8–40 mi away, open when you get there</p>
      {FOOD_RUNS.map((kind) => <button key={kind.id} type="button" data-testid={`food-run-${kind.id}`}
        onClick={() => { setOpen(false); onRun(kind.id); }}>{kind.label}</button>)}
    </div>
  </>;
}
