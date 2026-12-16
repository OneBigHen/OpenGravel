"use client";

import { useEffect } from "react";

import { installNativeGeolocation } from "@/infrastructure/native/native-geolocation";
import { installTapHaptics } from "@/infrastructure/native/native-feel";
import { installStatusBarTheme } from "@/infrastructure/native/native-status-bar";

// At module load, before any page's effects ask where the rider is: inside the
// iOS app every page reads the app's own location grant (no per-site prompt).
if (typeof window !== "undefined") installNativeGeolocation();

/** Native polish for the iOS app; renders nothing and does nothing in a browser. */
export function NativeShell() {
  useEffect(() => installTapHaptics() ?? undefined, []);
  useEffect(() => installStatusBarTheme() ?? undefined, []);
  return null;
}
