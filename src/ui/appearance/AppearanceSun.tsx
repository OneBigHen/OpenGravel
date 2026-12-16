"use client";

/**
 * Keeps Auto on the sun at the rider's place, on every page (round 3,
 * restructure call 7).
 *
 * Nothing is asked for: the rider's place is read only when this device has
 * already granted location (as `useRiderOrigin` does), or comes from the ride.
 * Before a place is known Auto stays on the phone's own setting. A minute's
 * check turns the theme at sunrise and sunset; it acts only when the sun's
 * answer changes, so it never fights the ride, which follows its live fix.
 */

import { useEffect } from "react";

import { NATIVE_FIX_EVENT } from "@/application/native/native-location";
import {
  APPEARANCE_CHANGE_EVENT,
  applyAppearance,
  applyResolvedTheme,
  readAppearanceMode,
  readResolvedTheme,
  rememberRiderPlace,
  riderSunTheme,
  type ResolvedTheme,
} from "./appearance";

/** How often a native location fix may refresh the rider's place for the sun. */
const NATIVE_FIX_EVERY_MS = 10 * 60_000;

const CHECK_MS = 60_000;

export function AppearanceSun(): null {
  useEffect(() => {
    // A page React had to render in the browser (a bad share link's 404)
    // never runs the boot script, so the stored Day/Night is put back here.
    // The boot script leaves a mark, so a page it did set up is never second-guessed.
    if ((window as Window & { __ogThemeBooted?: number }).__ogThemeBooted !== 1) applyAppearance(readAppearanceMode());
    let last: ResolvedTheme | null = null;
    const check = (): void => {
      if (readAppearanceMode() !== "auto") {
        last = null;
        return;
      }
      const sun = riderSunTheme();
      if (sun === null || sun === last) return;
      last = sun;
      if (readResolvedTheme() !== sun) applyResolvedTheme(sun);
    };
    check();
    const timer = window.setInterval(check, CHECK_MS);
    window.addEventListener(APPEARANCE_CHANGE_EVENT, check);

    let cancelled = false;
    // Inside the iOS app the first fix can land after this check ran: take it then.
    // The app's watcher reports about once a second; the sun needs the place
    // once, then a refresh now and then.
    let lastNativeAt = Number.NEGATIVE_INFINITY;
    const onNativeFix = (event: Event): void => {
      const detail = (event as CustomEvent<{ lat?: unknown; lon?: unknown }>).detail;
      if (typeof detail?.lat !== "number" || typeof detail.lon !== "number") return;
      const at = Date.now();
      if (at - lastNativeAt < NATIVE_FIX_EVERY_MS) return;
      lastNativeAt = at;
      rememberRiderPlace({ lon: detail.lon, lat: detail.lat });
      last = null;
      check();
    };
    window.addEventListener(NATIVE_FIX_EVENT, onNativeFix);
    if (typeof navigator !== "undefined" && navigator.permissions?.query !== undefined && navigator.geolocation) {
      navigator.permissions
        .query({ name: "geolocation" as PermissionName })
        .then((status) => {
          if (cancelled || status.state !== "granted") return;
          navigator.geolocation.getCurrentPosition(
            (position) => {
              if (cancelled) return;
              rememberRiderPlace({ lon: position.coords.longitude, lat: position.coords.latitude });
              last = null;
              check();
            },
            () => undefined,
            { enableHighAccuracy: false, maximumAge: 3_600_000, timeout: 10_000 },
          );
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener(APPEARANCE_CHANGE_EVENT, check);
      window.removeEventListener(NATIVE_FIX_EVENT, onNativeFix);
    };
  }, []);
  return null;
}
