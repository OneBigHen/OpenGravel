import { useSyncExternalStore } from "react";

import { UI_LAYOUT_STORAGE_KEY } from "@/application/persistence/local-data-keys";

/**
 * Which look this device shows. `next` is what everyone gets; `classic`, the
 * look before it, is kept in Settings or by opening `/?ui=classic` (`/?ui=next`
 * turns it off). Both draw the same ride from the same stores, so switching
 * never loses a ride.
 */
export type UiLayout = "classic" | "next";

const listeners = new Set<() => void>();
let visitChoice: UiLayout | null = null;
/** The address whose `?ui=` was already followed, so a later choice in Settings is not undone by it. */
let followed: string | null = null;

function asked(): UiLayout | null {
  const value = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("ui");
  return value === "next" || value === "classic" ? value : null;
}

export function getUiLayout(): UiLayout {
  const link = asked();
  if (link !== null && followed !== window.location.href) {
    followed = window.location.href;
    visitChoice = link;
    store(link);
    return link;
  }
  return visitChoice ?? stored() ?? "next";
}

function stored(): UiLayout | null {
  try {
    const value = globalThis.localStorage?.getItem(UI_LAYOUT_STORAGE_KEY);
    return value === "next" || value === "classic" ? value : null;
  } catch {
    return null;
  }
}

/** A page brought back whole by Back, or open in another tab, may hold a choice changed since. */
function reread(): void {
  visitChoice = stored() ?? visitChoice;
  listeners.forEach((listener) => listener());
}

function store(layout: UiLayout): void {
  try {
    // Both answers are kept, so a rider's own choice outlives any change of the default.
    globalThis.localStorage?.setItem(UI_LAYOUT_STORAGE_KEY, layout);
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
  if (listeners.size === 0) for (const event of ["pageshow", "storage"]) window.addEventListener(event, reread);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) for (const event of ["pageshow", "storage"]) window.removeEventListener(event, reread);
  };
}

/** The server always draws `next`, so hydration agrees. */
export function useUiLayout(): UiLayout {
  return useSyncExternalStore(subscribe, getUiLayout, () => "next");
}
