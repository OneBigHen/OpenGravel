"use client";

import { useEffect } from "react";

/** Cache the production shell in browsers and supported native web views. */
export function OfflineShell({ assetBasePath = "" }: { readonly assetBasePath?: string }) {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    const buildId = process.env.NEXT_PUBLIC_OGV_SHELL_BUILD_ID;
    if (!buildId) return;
    void navigator.serviceWorker.register(`${assetBasePath}/sw.js?build=${encodeURIComponent(buildId)}`, {
      scope: `${assetBasePath}/`,
      updateViaCache: "none",
    }).catch(() => {
      // Unavailable storage, an interrupted install or an unsupported browser
      // leaves the page usable online; Settings continues to warn about restart.
    });
  }, [assetBasePath]);
  return null;
}
