import { useEffect, useSyncExternalStore } from "react";

export const PHONE_QUERY = "(max-width: 760px)";
/**
 * The desktop plan tier. It matches the wide composition in `globals.css`, where
 * the planning rail and the ride inspector are sibling columns and the map keeps
 * only the Layers control; between 761 and 1180 px the surface is the tablet's
 * sheet, which is not this tier.
 */
export const DESKTOP_QUERY = "(min-width: 1181px)";

function matches(query: string): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;
}

/** True on a phone-width viewport; false where matchMedia does not exist. */
export function isPhoneViewport(): boolean {
  return matches(PHONE_QUERY);
}

/** True on the desktop plan tier (≥ 1181 px); false where matchMedia does not exist. */
export function isDesktopViewport(): boolean {
  return matches(DESKTOP_QUERY);
}

function subscribeTo(query: string) {
  return (changed: () => void): (() => void) => {
    if (typeof window.matchMedia !== "function") return () => undefined;
    const media = window.matchMedia(query);
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  };
}

// One stable subscriber per tier: a new function identity per render would make
// `useSyncExternalStore` tear down and re-add its listener every time.
const subscribePhone = subscribeTo(PHONE_QUERY);
const subscribeDesktop = subscribeTo(DESKTOP_QUERY);

export function usePhonePlanner(): boolean {
  return useSyncExternalStore(subscribePhone, isPhoneViewport, () => false);
}

export function useDesktopPlanner(): boolean {
  return useSyncExternalStore(subscribeDesktop, isDesktopViewport, () => false);
}

// Short landscape retains the existing rail, matching the composition in CSS.
const COMPACT_QUERY = "(max-width: 1180px) and (not ((orientation: landscape) and (max-height: 500px) and (min-width: 560px)))";
const subscribeCompact = subscribeTo(COMPACT_QUERY);
export function isCompactViewport(): boolean { return matches(COMPACT_QUERY); }
export function useCompactPlanner(): boolean {
  return useSyncExternalStore(subscribeCompact, isCompactViewport, () => false);
}

/**
 * Where the new home and a ride's page put their panel at the side of the map:
 * any screen with the width for it, and every phone turned on its side, where a
 * sheet from the bottom would leave no map. The same line is in `next.css`.
 */
const SIDE_PANEL_QUERY = "(min-width: 761px), (min-width: 560px) and (max-height: 500px)";
const subscribeSidePanel = subscribeTo(SIDE_PANEL_QUERY);
export function hasSidePanel(): boolean { return matches(SIDE_PANEL_QUERY); }
export function useSidePanel(): boolean {
  return useSyncExternalStore(subscribeSidePanel, hasSidePanel, () => true);
}

const MAP_FIRST_PHONE_QUERY = "(max-width: 760px) and (min-height: 501px)";
const subscribeMapFirst = subscribeTo(MAP_FIRST_PHONE_QUERY);
const isMapFirstPhone = (): boolean => matches(MAP_FIRST_PHONE_QUERY);

export function useMapFirstPhone(): boolean {
  return useSyncExternalStore(subscribeMapFirst, isMapFirstPhone, () => false);
}

/**
 * The server cannot know the width, so it renders the wide planner, and a phone
 * briefly painted the old chrome (chips, tray, tab bar) before the map-first
 * home replaced it. `map-first.css` keeps that chrome hidden until this marks
 * the page ready, and it marks it only once the render knows it is on a phone.
 */
export function useMarkLayoutReady(): void {
  const mapFirst = useMapFirstPhone();
  useEffect(() => {
    if (mapFirst || !isMapFirstPhone()) document.documentElement.dataset.ogLayoutReady = "";
  }, [mapFirst]);
}
