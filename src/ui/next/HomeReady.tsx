"use client";

import { useEffect } from "react";

import { getActivityMode, useActivityMode } from "@/ui/stores/activity-mode";

/** Stands last in the page: once this device's own home is drawn, the mark `HOME_BOOT_SCRIPT` set before first paint comes off. */
export function HomeReady() {
  const activity = useActivityMode();
  // The first effect after hydration still holds the server's answer, not the device's.
  useEffect(() => { if (activity === getActivityMode()) delete document.documentElement.dataset["ogHikeBoot"]; }, [activity]);
  return null;
}
