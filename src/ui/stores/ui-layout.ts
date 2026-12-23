import { useSyncExternalStore } from "react";

import { UI_LAYOUT_STORAGE_KEY } from "@/application/persistence/local-data-keys";

/**
 * Which planner screen this device shows. `classic` is what everyone gets;
 * `next` is the redesign, turned on in Settings or by opening `/?ui=next`
 * (`/?ui=classic` turns it off). Both draw the same ride from the same stores,
 * so switching never loses a ride.
 */
export type UiLayout = "classic" | "next";

const listeners = new Set<() => void>();
let visitChoice: UiLayout | null = null;

function asked(): UiLayout | null {
  const value = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("ui");
  return value === "next" || value === "classic" ? value : null;
}

export function getUiLayout(): UiLayout {
  if (visitChoice !== null) return visitChoice;
  const link = asked();
  if (link !== null) {
    visitChoice = link;
    store(link);
    return link;
  }
  try {
    return globalThis.localStorage?.getItem(UI_LAYOUT_STORAGE_KEY) === "next" ? "next" : "classic";
  } catch {
    return "classic";
  }
}

function store(layout: UiLayout): void {
  try {
    if (layout === "next") globalThis.localStorage?.setItem(UI_LAYOUT_STORAGE_KEY, "next");
    else globalThis.localStorage?.removeItem(UI_LAYOUT_STORAGE_KEY);
  } catch {
    // Storage is optional: the choice lasts this visit.
  }
}

export function setUiLayout(layout: UiLayout): void {
  visitChoice = layout;
  store(layout);
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The server always draws `classic`, so hydration agrees. */
export function useUiLayout(): UiLayout {
  return useSyncExternalStore(subscribe, getUiLayout, () => "classic");
}

/** The right layout is drawn: take off the mark `UI_LAYOUT_BOOT_SCRIPT` set before first paint. */
export function clearUiLayoutBoot(): void {
  delete document.documentElement.dataset["ogNextBoot"];
}

/**
 * For today's look, which the server always draws first. The first effect runs before the
 * device's own choice is read, so it asks for that choice instead of trusting what was rendered.
 */
export function clearUiLayoutBootIfClassic(): void {
  if (getUiLayout() !== "next") clearUiLayoutBoot();
}
