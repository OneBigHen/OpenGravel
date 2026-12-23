"use client";

import { useEffect } from "react";

import { getActivityMode, useActivityMode } from "@/ui/stores/activity-mode";
import { getUiLayout, useUiLayout } from "@/ui/stores/ui-layout";

/** Stands last in the page: once this device's own look is drawn, the mark `UI_LAYOUT_BOOT_SCRIPT` set before first paint comes off. */
export function UiLayoutReady() {
  const layout = useUiLayout();
  const activity = useActivityMode();
  // The first effect after hydration still holds the server's answer, not the device's.
  useEffect(() => { if (layout === getUiLayout() && activity === getActivityMode()) delete document.documentElement.dataset["ogClassicBoot"]; }, [layout, activity]);
  return null;
}
